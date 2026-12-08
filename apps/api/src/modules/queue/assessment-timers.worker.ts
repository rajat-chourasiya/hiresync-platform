import { Queue, UnrecoverableError, Worker } from 'bullmq';
import { Logger } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import * as crypto from 'crypto';
import { aiAnalysisConnection } from './ai-analysis.queue';
import { enqueueAssessmentGrading, enqueueSectionTimeout } from './assessment.queue';
import { seededShuffle } from '../../common/helpers/seeded-shuffle';

const logger = new Logger('AssessmentTimersWorker');
const prisma = new PrismaClient();
const SAVE_GRACE_MS = 5000;

async function autoSubmitSection(
  db: PrismaClient,
  orgId: string,
  sectionAttemptId: string,
  now = new Date(),
) {
  const existing = await db.sectionAttempt.findFirst({
    where: { id: sectionAttemptId, orgId },
  });
  if (!existing) return false;

  const cas = await db.sectionAttempt.updateMany({
    where: { id: sectionAttemptId, orgId, status: 'in_progress' },
    data: { status: 'auto_submitted', submittedAt: now },
  });
  if (cas.count === 0) return false;

  await db.codingSubmission.updateMany({
    where: { sectionAttemptId, orgId, isFinal: false },
    data: { isFinal: true, finalizedAt: now },
  });

  const siblings = await db.sectionAttempt.findMany({
    where: { attemptId: existing.attemptId, orgId },
    orderBy: { sequence: 'asc' },
  });

  // TCS NQT auto-advance: start next section when this section's timer ends
  const nextCandidate = siblings.find(
    (s) => s.sequence === existing.sequence + 1 && s.status === 'not_started',
  );
  if (nextCandidate) {
    const nextStart = existing.endsAt ?? now;
    const nextEnds = new Date(nextStart.getTime() + nextCandidate.durationSeconds * 1000);
    const nextCas = await db.sectionAttempt.updateMany({
      where: { id: nextCandidate.id, orgId, status: 'not_started' },
      data: { status: 'in_progress', startedAt: nextStart, endsAt: nextEnds },
    });
    if (nextCas.count === 1) {
      await enqueueSectionTimeout(
        { orgId, sectionAttemptId: nextCandidate.id },
        Math.max(0, nextEnds.getTime() - now.getTime()) + SAVE_GRACE_MS,
      );
      return true;
    }
  }

  const refreshed = await db.sectionAttempt.findMany({
    where: { attemptId: existing.attemptId, orgId },
    select: { status: true },
  });
  const allDone = refreshed.every((s) =>
    ['submitted', 'auto_submitted', 'expired'].includes(s.status),
  );
  if (allDone) {
    const attCas = await db.assessmentAttempt.updateMany({
      where: { id: existing.attemptId, orgId, status: 'in_progress' },
      data: { status: 'submitted', submittedAt: now },
    });
    if (attCas.count === 1) {
      await enqueueAssessmentGrading({ orgId, attemptId: existing.attemptId });
    }
  }
  return true;
}

export async function processSectionTimeout(
  db: PrismaClient,
  payload: { orgId?: string; sectionAttemptId?: string },
  now = new Date(),
) {
  if (!payload?.orgId || !payload?.sectionAttemptId) {
    throw new UnrecoverableError('Missing orgId or sectionAttemptId in section-timeout job');
  }

  const sa = await db.sectionAttempt.findFirst({
    where: { id: payload.sectionAttemptId, orgId: payload.orgId },
  });
  if (!sa) {
    throw new UnrecoverableError(
      `SectionAttempt ${payload.sectionAttemptId} not found in org ${payload.orgId}`,
    );
  }

  if (sa.status !== 'in_progress' || !sa.endsAt) return { autoSubmitted: false };
  if (now.getTime() < sa.endsAt.getTime()) return { autoSubmitted: false };

  const did = await autoSubmitSection(db, payload.orgId, sa.id, now);
  return { autoSubmitted: did };
}

export async function runAssessmentMaintenanceSweep(db: PrismaClient, now = new Date()) {
  const cutoff = new Date(now.getTime() - SAVE_GRACE_MS);

  // 1. Overdue in_progress sections -> auto_submitted
  const overdueSections = await db.sectionAttempt.findMany({
    where: { status: 'in_progress', endsAt: { lt: cutoff } },
    select: { id: true, orgId: true },
  });
  for (const sa of overdueSections) {
    await autoSubmitSection(db, sa.orgId, sa.id, now);
  }

  // 2. Unstarted sections past start grace -> expired
  const pendingSections = await db.sectionAttempt.findMany({
    where: { status: 'not_started', sequence: { gt: 1 } },
    include: {
      attempt: {
        include: {
          assessment: { select: { sectionStartGraceSeconds: true } },
          sections: { select: { id: true, sequence: true, status: true, submittedAt: true, endsAt: true } },
        },
      },
    },
  });

  for (const sa of pendingSections) {
    const prev = sa.attempt.sections.find((s) => s.sequence === sa.sequence - 1);
    if (!prev || !['submitted', 'auto_submitted', 'expired'].includes(prev.status)) continue;

    // TCS NQT: if candidate submitted early and prev.endsAt has now been reached, auto-start next section
    if (prev.status === 'submitted' && prev.endsAt && now.getTime() >= prev.endsAt.getTime()) {
      const nextStart = prev.endsAt;
      const nextEnds = new Date(nextStart.getTime() + sa.durationSeconds * 1000);
      const cas = await db.sectionAttempt.updateMany({
        where: { id: sa.id, orgId: sa.orgId, status: 'not_started' },
        data: { status: 'in_progress', startedAt: nextStart, endsAt: nextEnds },
      });
      if (cas.count === 1) {
        await enqueueSectionTimeout(
          { orgId: sa.orgId, sectionAttemptId: sa.id },
          Math.max(0, nextEnds.getTime() - now.getTime()) + SAVE_GRACE_MS,
        );
      }
      continue;
    }

    const prevEnded = prev.endsAt ?? prev.submittedAt;
    if (!prevEnded) continue;
    const graceMs = (sa.attempt.assessment.sectionStartGraceSeconds ?? 600) * 1000;
    if (now.getTime() > prevEnded.getTime() + graceMs) {
      const cas = await db.sectionAttempt.updateMany({
        where: { id: sa.id, orgId: sa.orgId, status: 'not_started' },
        data: { status: 'expired', submittedAt: now },
      });
      if (cas.count === 1) {
        const siblings = await db.sectionAttempt.findMany({
          where: { attemptId: sa.attemptId, orgId: sa.orgId },
          select: { status: true },
        });
        if (siblings.every((s) => ['submitted', 'auto_submitted', 'expired'].includes(s.status))) {
          const attCas = await db.assessmentAttempt.updateMany({
            where: { id: sa.attemptId, orgId: sa.orgId, status: 'in_progress' },
            data: { status: 'submitted', submittedAt: now },
          });
          if (attCas.count === 1) {
            await enqueueAssessmentGrading({ orgId: sa.orgId, attemptId: sa.attemptId });
          }
        }
      }
    }
  }

  // 2b. Scheduled AI auto-start: unlocked CandidateRounds whose availableFrom/fixedDate <= now
  const dueToStart = await db.candidateRound.findMany({
    where: {
      status: 'unlocked',
      OR: [
        { availableFrom: { lte: now } },
        { availableFrom: null, roundTemplate: { fixedDate: { lte: now } } },
      ],
    },
    include: {
      application: { select: { status: true } },
      roundTemplate: {
        include: {
          assessment: { include: { sections: { orderBy: { sequence: 'asc' } } } },
        },
      },
    },
  });

  for (const cr of dueToStart) {
    if (!cr.roundTemplate.isAiOnly || !cr.roundTemplate.assessment) continue;
    if (['rejected', 'hired', 'on_hold', 'suspicious_duplicate'].includes(cr.application.status)) {
      continue;
    }
    if (cr.dueAt && now > cr.dueAt) continue;

    const assessment = cr.roundTemplate.assessment;
    if (assessment.sections.length === 0) continue;

    const existingAtt = await db.assessmentAttempt.findFirst({
      where: { candidateRoundId: cr.id, orgId: cr.orgId },
    });
    if (existingAtt) continue;

    const allApproved = await db.roundQuestion.findMany({
      where: { orgId: cr.orgId, roundTemplateId: cr.roundTemplateId, status: 'approved' },
      orderBy: { createdAt: 'asc' },
    });

    const sectionPools = assessment.sections.map((sec) => {
      const pool = allApproved.filter((q) => {
        if (q.assessmentSectionId) return q.assessmentSectionId === sec.id;
        const expectedType = sec.sectionType === 'coding' ? 'coding' : cr.roundTemplate.roundType;
        return q.roundType === expectedType;
      });
      return { sec, pool };
    });

    if (sectionPools.some((sp) => sp.pool.length < sp.sec.questionCount)) continue;

    const startTime = cr.availableFrom ?? cr.roundTemplate.fixedDate ?? now;
    const attemptId = crypto.randomUUID();
    const casRound = await db.candidateRound.updateMany({
      where: { id: cr.id, orgId: cr.orgId, status: 'unlocked' },
      data: { status: 'in_progress', startedAt: startTime, updatedBy: 'system' },
    });
    if (casRound.count !== 1) continue;

    await db.assessmentAttempt.create({
      data: {
        id: attemptId,
        orgId: cr.orgId,
        assessmentId: assessment.id,
        candidateRoundId: cr.id,
        candidateId: cr.candidateId,
        attemptNumber: 1,
        status: 'in_progress',
        startedAt: startTime,
      },
    });

    for (const { sec, pool } of sectionPools) {
      const ordered = assessment.randomizeQuestions
        ? seededShuffle(pool, `${attemptId}:${sec.id}`)
        : pool;
      const chosen = ordered.slice(0, sec.questionCount);
      const frozenQuestions = chosen.map((q) => {
        const rawData = (q.data ?? {}) as Record<string, any>;
        if (sec.sectionType === 'mcq' && Array.isArray(rawData.options)) {
          const opts = rawData.options.map((text: string, idx: number) => ({
            optionId: String(idx),
            text,
          }));
          return {
            questionId: q.id,
            type: 'mcq',
            question: rawData.question,
            options: assessment.randomizeOptions ? seededShuffle(opts, `${attemptId}:${q.id}`) : opts,
            correctOptionId: String(rawData.correct_option_index),
            marks: q.marks ? Number(q.marks) : Number(sec.marksPerQuestion),
          };
        }
        return {
          questionId: q.id,
          type: 'coding',
          title: rawData.title,
          description: rawData.description,
          input_format: rawData.input_format,
          output_format: rawData.output_format,
          constraints: rawData.constraints,
          example_test_cases: rawData.example_test_cases ?? [],
          hidden_test_cases: rawData.hidden_test_cases ?? [],
          marks: q.marks ? Number(q.marks) : Number(sec.marksPerQuestion),
        };
      });
      const frozenScoring = {
        marksPerQuestion: Number(sec.marksPerQuestion),
        negativeMarks: Number(sec.negativeMarks),
        unansweredMarks: Number(sec.unansweredMarks),
        allowNegativeScore: sec.allowNegativeScore,
        passPercent: sec.passPercent,
        allowedLanguages: sec.allowedLanguages,
        codingScoring: sec.codingScoring,
      };
      const isFirst = sec.sequence === 1;
      const endsAt = isFirst ? new Date(startTime.getTime() + sec.durationSeconds * 1000) : null;
      const createdSa = await db.sectionAttempt.create({
        data: {
          orgId: cr.orgId,
          attemptId,
          sectionId: sec.id,
          sequence: sec.sequence,
          status: isFirst ? 'in_progress' : 'not_started',
          durationSeconds: sec.durationSeconds,
          startedAt: isFirst ? startTime : null,
          endsAt,
          questions: frozenQuestions as unknown as Prisma.InputJsonValue,
          scoring: frozenScoring as unknown as Prisma.InputJsonValue,
        },
      });
      if (isFirst && endsAt) {
        await enqueueSectionTimeout(
          { orgId: cr.orgId, sectionAttemptId: createdSa.id },
          Math.max(0, endsAt.getTime() - now.getTime()) + SAVE_GRACE_MS,
        );
      }
    }
  }

  // 3. CandidateRounds past dueAt -> failed + apply onFail
  const overdueRounds = await db.candidateRound.findMany({
    where: {
      status: { in: ['unlocked', 'in_progress'] },
      dueAt: { lt: now },
    },
    include: { roundTemplate: true },
  });

  for (const cr of overdueRounds) {
    if (!cr.roundTemplate.isAiOnly) continue;
    const cas = await db.candidateRound.updateMany({
      where: { id: cr.id, orgId: cr.orgId, status: cr.status },
      data: {
        status: 'failed',
        statusReason: 'assessment_expired',
        updatedBy: 'system',
        completedAt: now,
      },
    });
    if (cas.count !== 1) continue;

    if (cr.roundTemplate.onFail === 'continue') {
      const app = await db.application.findFirst({
        where: { id: cr.applicationId, orgId: cr.orgId },
      });
      if (app) {
        const nextT = await db.roundTemplate.findFirst({
          where: {
            jobId: app.jobId,
            orgId: cr.orgId,
            roundNumber: cr.roundTemplate.roundNumber + 1,
          },
        });
        if (nextT) {
          await db.candidateRound.updateMany({
            where: {
              applicationId: cr.applicationId,
              roundTemplateId: nextT.id,
              orgId: cr.orgId,
              status: 'locked',
            },
            data: { status: 'unlocked', updatedBy: 'system' },
          });
        }
      }
    } else if (cr.roundTemplate.onFail === 'hold') {
      await db.application.updateMany({
        where: { id: cr.applicationId, orgId: cr.orgId },
        data: { status: 'on_hold' },
      });
    } else {
      await db.application.updateMany({
        where: { id: cr.applicationId, orgId: cr.orgId },
        data: { status: 'rejected' },
      });
    }
  }
}

export const sectionTimeoutWorker = new Worker(
  'section-timeout',
  async (job) => processSectionTimeout(prisma, job.data as any),
  { connection: aiAnalysisConnection, concurrency: 5 },
);

export const assessmentMaintenanceQueue = new Queue('assessment-maintenance', {
  connection: aiAnalysisConnection,
});

export const assessmentMaintenanceWorker = new Worker(
  'assessment-maintenance',
  async () => {
    await runAssessmentMaintenanceSweep(prisma);
  },
  { connection: aiAnalysisConnection, concurrency: 1 },
);

assessmentMaintenanceQueue
  .upsertJobScheduler(
    'maintenance-sweep',
    { every: 60_000 },
    {
      name: 'maintenance-sweep',
      data: {},
      opts: { removeOnComplete: true, removeOnFail: 20 },
    },
  )
  .catch((err: Error) => {
    logger.error(`Could not schedule assessment maintenance sweep: ${err.message}`);
  });
