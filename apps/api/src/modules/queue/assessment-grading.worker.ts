import { UnrecoverableError, Worker } from 'bullmq';
import { Logger } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { aiAnalysisConnection } from './ai-analysis.queue';
import { CodeExecutionService } from '../code-execution/code-execution.service';
import { RoundProgressionService } from '../rounds/round-progression.service';
import {
  asStdin,
  isTestCase,
  normalizeOutput,
  normalizeTestCase,
} from '../../common/helpers/test-case-utils';

const logger = new Logger('AssessmentGradingWorker');
const prisma = new PrismaClient();
const defaultCodeExecution = new CodeExecutionService();

export async function gradeAssessmentAttempt(
  db: PrismaClient,
  codeExecution: CodeExecutionService,
  roundProgression: RoundProgressionService,
  payload: { orgId?: string; attemptId?: string },
  opts?: { isFinalAttempt?: boolean },
) {
  const { orgId, attemptId } = payload ?? {};
  if (!orgId || !attemptId) {
    throw new UnrecoverableError('Missing orgId or attemptId in assessment-grading job');
  }

  const attempt = await db.assessmentAttempt.findFirst({
    where: { id: attemptId, orgId },
    include: {
      assessment: { include: { sections: true } },
      candidateRound: { include: { roundTemplate: true } },
      sections: {
        orderBy: { sequence: 'asc' },
        include: {
          answers: true,
          codingSubmissions: true,
        },
      },
      result: true,
    },
  });

  if (!attempt) {
    throw new UnrecoverableError(`AssessmentAttempt ${attemptId} not found in org ${orgId}`);
  }

  if (attempt.result) {
    return attempt.result; // Idempotent: already graded
  }

  const claim = await db.assessmentAttempt.updateMany({
    where: { id: attemptId, orgId, status: 'submitted' },
    data: { status: 'evaluating' },
  });
  if (claim.count === 0) {
    return null;
  }

  try {
    const sectionMetaById = new Map(
      attempt.assessment.sections.map((s) => [s.id, s]),
    );
    const sectionScores: Array<{
      sectionId: string;
      name: string;
      sectionType: string;
      score: number;
      maxScore: number;
      percent: number;
      passed: boolean;
    }> = [];
    const failureReasons: string[] = [];

    let totalScore = 0;
    let totalMaxScore = 0;

    for (const sa of attempt.sections) {
      const meta = sectionMetaById.get(sa.sectionId);
      const sectionName = meta?.name ?? `Section ${sa.sequence}`;
      const sectionType = meta?.sectionType ?? 'mcq';
      const scoring = (sa.scoring ?? {}) as Record<string, any>;
      const rawQuestions = Array.isArray(sa.questions) ? (sa.questions as any[]) : [];

      const maxSectionScore = rawQuestions.reduce(
        (sum, q) => sum + Number(q.marks ?? scoring.marksPerQuestion ?? 1),
        0,
      );

      let sectionScore = 0;

      if (sa.status === 'expired') {
        sectionScore = 0;
      } else if (sectionType === 'mcq') {
        const ansByQ = new Map(sa.answers.map((a) => [a.questionId, a]));
        const neg = Number(scoring.negativeMarks ?? 0);
        const unans = Number(scoring.unansweredMarks ?? 0);

        for (const q of rawQuestions) {
          const qMarks = Number(q.marks ?? scoring.marksPerQuestion ?? 1);
          const ans = ansByQ.get(q.questionId);
          if (!ans || ans.selectedOptionId === null || ans.selectedOptionId === undefined) {
            sectionScore += unans;
          } else if (ans.selectedOptionId === q.correctOptionId) {
            sectionScore += qMarks;
          } else {
            sectionScore -= neg;
          }
        }
      } else {
        // Coding section
        const subByQ = new Map(sa.codingSubmissions.map((s) => [s.questionId, s]));
        const codingScoring = scoring.codingScoring ?? 'partial';

        for (const q of rawQuestions) {
          const qMarks = Number(q.marks ?? scoring.marksPerQuestion ?? 20);
          const sub = subByQ.get(q.questionId);
          if (!sub || !sub.code.trim()) {
            if (sub) {
              await db.codingSubmission.updateMany({
                where: { id: sub.id, orgId },
                data: {
                  score: new Prisma.Decimal(0),
                  result: { passedCases: 0, totalCases: 0, cases: [] } as Prisma.InputJsonValue,
                },
              });
            }
            continue;
          }

          const allCases = [
            ...(q.example_test_cases ?? []),
            ...(q.hidden_test_cases ?? []),
          ]
            .map(normalizeTestCase)
            .filter(isTestCase);

          const caseResults: Array<{
            caseIndex: number;
            passed: boolean;
            outcome: string;
            errorMessage: string | null;
          }> = [];
          let passedCases = 0;

          for (let idx = 0; idx < allCases.length; idx++) {
            const tc = allCases[idx];
            const exec = await codeExecution.run(
              sub.language,
              '*',
              sub.code,
              asStdin(tc.input),
            );
            const isPass =
              exec.outcome === 'success' &&
              normalizeOutput(exec.stdout) === normalizeOutput(tc.expected);
            if (isPass) passedCases++;

            caseResults.push({
              caseIndex: idx,
              passed: isPass,
              outcome:
                exec.outcome === 'success'
                  ? isPass
                    ? 'passed'
                    : 'wrong_answer'
                  : exec.outcome,
              errorMessage: exec.errorMessage,
            });
          }

          const totalCases = allCases.length;
          let qScore = 0;
          if (totalCases > 0) {
            if (codingScoring === 'all_or_nothing') {
              qScore = passedCases === totalCases ? qMarks : 0;
            } else {
              qScore = Math.round(((qMarks * passedCases) / totalCases) * 100) / 100;
            }
          }

          sectionScore += qScore;
          await db.codingSubmission.updateMany({
            where: { id: sub.id, orgId },
            data: {
              score: new Prisma.Decimal(qScore),
              result: {
                passedCases,
                totalCases,
                cases: caseResults,
              } as Prisma.InputJsonValue,
            },
          });
        }
      }

      if (!scoring.allowNegativeScore && sectionScore < 0) {
        sectionScore = 0;
      }
      sectionScore = Math.round(sectionScore * 100) / 100;

      const secPercent =
        maxSectionScore > 0
          ? Math.round(((sectionScore / maxSectionScore) * 100) * 100) / 100
          : 100;
      const minPass = scoring.passPercent as number | null | undefined;
      const secPassed = minPass != null ? secPercent >= minPass : true;
      if (!secPassed) {
        failureReasons.push(`section_${sectionName}_below_minimum`);
      }

      totalScore += sectionScore;
      totalMaxScore += maxSectionScore;

      sectionScores.push({
        sectionId: sa.sectionId,
        name: sectionName,
        sectionType,
        score: sectionScore,
        maxScore: maxSectionScore,
        percent: secPercent,
        passed: secPassed,
      });
    }

    const overallPercent =
      totalMaxScore > 0
        ? Math.round(((totalScore / totalMaxScore) * 100) * 100) / 100
        : 100;
    if (overallPercent < attempt.assessment.overallPassPercent) {
      failureReasons.push('overall_below_minimum');
    }

    const passed = failureReasons.length === 0;
    const targetOutcome = passed ? 'passed' : 'failed';

    const savedResult = await db.$transaction(async (tx) => {
      const res = await tx.assessmentResult.create({
        data: {
          orgId,
          attemptId,
          sectionScores: sectionScores as unknown as Prisma.InputJsonValue,
          totalScore: new Prisma.Decimal(totalScore),
          maxScore: new Prisma.Decimal(totalMaxScore),
          percent: new Prisma.Decimal(overallPercent),
          passed,
          failureReasons,
        },
      });

      await tx.assessmentAttempt.updateMany({
        where: { id: attemptId, orgId },
        data: { status: 'evaluated' },
      });

      if (attempt.candidateRound.status === 'in_progress') {
        const transitioned = await roundProgression.transition(
          attempt.candidateRound,
          targetOutcome,
          { actor: 'system', reason: passed ? 'assessment_passed' : failureReasons.join(','), tx },
        );
        await roundProgression.applyOutcome(
          orgId,
          transitioned,
          attempt.candidateRound.roundTemplate,
          'system',
          tx,
        );
      }

      return res;
    });

    return savedResult;
  } catch (err) {
    if (opts?.isFinalAttempt) {
      await db.assessmentAttempt.updateMany({
        where: { id: attemptId, orgId },
        data: { status: 'evaluation_failed' },
      });
    } else {
      await db.assessmentAttempt.updateMany({
        where: { id: attemptId, orgId, status: 'evaluating' },
        data: { status: 'submitted' },
      });
    }
    throw err;
  }
}

export const assessmentGradingWorker = new Worker(
  'assessment-grading',
  async (job) => {
    const maxAttempts = job.opts.attempts ?? 3;
    const isFinalAttempt = job.attemptsMade + 1 >= maxAttempts;
    const roundProgression = new RoundProgressionService(prisma as any);
    try {
      await gradeAssessmentAttempt(
        prisma,
        defaultCodeExecution,
        roundProgression,
        job.data as any,
        { isFinalAttempt },
      );
    } catch (err) {
      logger.error(
        `Grading failed for attempt ${(job.data as any)?.attemptId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw err;
    }
  },
  {
    connection: aiAnalysisConnection,
    concurrency: Number(process.env.ASSESSMENT_GRADING_CONCURRENCY) || 3,
  },
);
