import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { RoundProgressionService } from '../rounds/round-progression.service';
import { seededShuffle } from '../../common/helpers/seeded-shuffle';
import { UpsertAssessmentDto } from './dto/upsert-assessment.dto';

export const SUPPORTED_ASSESSMENT_LANGUAGES = [
  'python',
  'javascript',
  'java',
  'cpp',
  'typescript',
] as const;

@Injectable()
export class AssessmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly roundProgressionService: RoundProgressionService,
  ) {}

  // ─── Staff: configure / replace Assessment structure ─────────────────────

  async upsertAssessment(
    orgId: string,
    jobId: string,
    roundTemplateId: string,
    dto: UpsertAssessmentDto,
  ) {
    const template = await this.prisma.roundTemplate.findFirst({
      where: { id: roundTemplateId, jobId, orgId },
    });
    if (!template) throw new NotFoundException('RoundTemplate not found');
    if (!template.isAiOnly) {
      throw new BadRequestException('Assessments can only be configured on AI-only rounds');
    }

    const sequences = dto.sections.map((s) => s.sequence);
    if (new Set(sequences).size !== sequences.length) {
      throw new BadRequestException('Section sequences must be unique');
    }

    for (const s of dto.sections) {
      if (s.sectionType === 'coding' && s.allowedLanguages?.length) {
        const unsupported = s.allowedLanguages.filter(
          (l) => !(SUPPORTED_ASSESSMENT_LANGUAGES as readonly string[]).includes(l),
        );
        if (unsupported.length > 0) {
          throw new BadRequestException(
            `Unsupported coding languages: ${unsupported.join(', ')}`,
          );
        }
      }
    }

    const existing = await this.prisma.assessment.findFirst({
      where: { roundTemplateId, orgId },
    });
    if (existing) {
      const attemptCount = await this.prisma.assessmentAttempt.count({
        where: { assessmentId: existing.id, orgId },
      });
      if (attemptCount > 0) {
        throw new ConflictException(
          'Assessment structure cannot be edited once candidate attempts exist',
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const assessment = await tx.assessment.upsert({
        where: { roundTemplateId },
        update: {
          title: dto.title,
          overallPassPercent: dto.overallPassPercent ?? 60,
          randomizeQuestions: dto.randomizeQuestions ?? false,
          randomizeOptions: dto.randomizeOptions ?? false,
          showResultToCandidate: dto.showResultToCandidate ?? false,
          sectionStartGraceSeconds: dto.sectionStartGraceSeconds ?? 600,
        },
        create: {
          orgId,
          jobId,
          roundTemplateId,
          title: dto.title,
          overallPassPercent: dto.overallPassPercent ?? 60,
          randomizeQuestions: dto.randomizeQuestions ?? false,
          randomizeOptions: dto.randomizeOptions ?? false,
          showResultToCandidate: dto.showResultToCandidate ?? false,
          sectionStartGraceSeconds: dto.sectionStartGraceSeconds ?? 600,
        },
      });

      await tx.assessmentSection.deleteMany({
        where: { assessmentId: assessment.id, orgId },
      });

      for (const s of dto.sections) {
        await tx.assessmentSection.create({
          data: {
            orgId,
            assessmentId: assessment.id,
            sequence: s.sequence,
            name: s.name,
            sectionType: s.sectionType,
            category: s.category ?? null,
            difficulty: s.difficulty ?? null,
            durationSeconds: s.durationMinutes * 60,
            questionCount: s.questionCount,
            marksPerQuestion: new Prisma.Decimal(s.marksPerQuestion),
            negativeMarks: new Prisma.Decimal(s.negativeMarks ?? 0),
            unansweredMarks: new Prisma.Decimal(s.unansweredMarks ?? 0),
            allowNegativeScore: s.allowNegativeScore ?? false,
            passPercent: s.passPercent ?? null,
            allowedLanguages: s.allowedLanguages ?? [],
            codingScoring: s.codingScoring ?? 'partial',
          },
        });
      }

      return tx.assessment.findFirst({
        where: { id: assessment.id, orgId },
        include: { sections: { orderBy: { sequence: 'asc' } } },
      });
    });
  }

  async getAssessment(orgId: string, jobId: string, roundTemplateId: string) {
    const assessment = await this.prisma.assessment.findFirst({
      where: { roundTemplateId, jobId, orgId },
      include: { sections: { orderBy: { sequence: 'asc' } } },
    });
    if (!assessment) throw new NotFoundException('Assessment not found');
    return assessment;
  }

  private async loadPoolForSection(
    orgId: string,
    roundTemplateId: string,
    templateRoundType: string,
    section: {
      id: string;
      sectionType: string;
      category: string | null;
      difficulty: string | null;
    },
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const allApproved = await db.roundQuestion.findMany({
      where: { orgId, roundTemplateId, status: 'approved' },
      orderBy: { createdAt: 'asc' },
    });

    return allApproved.filter((q) => {
      if (q.assessmentSectionId) {
        return q.assessmentSectionId === section.id;
      }
      const expectedType =
        section.sectionType === 'coding' ? 'coding' : templateRoundType;
      if (q.roundType !== expectedType) return false;
      if (section.category && q.section && q.section !== section.category) {
        return false;
      }
      if (section.difficulty && q.difficulty && q.difficulty !== section.difficulty) {
        return false;
      }
      return true;
    });
  }

  async getReadiness(orgId: string, jobId: string, roundTemplateId: string) {
    const template = await this.prisma.roundTemplate.findFirst({
      where: { id: roundTemplateId, jobId, orgId },
    });
    if (!template) throw new NotFoundException('RoundTemplate not found');

    const assessment = await this.prisma.assessment.findFirst({
      where: { roundTemplateId, jobId, orgId },
      include: { sections: { orderBy: { sequence: 'asc' } } },
    });
    if (!assessment) throw new NotFoundException('Assessment not found');

    const sections = await Promise.all(
      assessment.sections.map(async (section) => {
        const pool = await this.loadPoolForSection(
          orgId,
          roundTemplateId,
          template.roundType,
          section,
        );
        return {
          sectionId: section.id,
          sequence: section.sequence,
          name: section.name,
          sectionType: section.sectionType,
          needed: section.questionCount,
          approved: pool.length,
          ready: pool.length >= section.questionCount,
        };
      }),
    );

    return {
      assessmentId: assessment.id,
      ready: sections.every((s) => s.ready),
      sections,
    };
  }

  // ─── Candidate: start or resume an AssessmentAttempt (idempotent) ────────

  async startAttempt(orgId: string, candidateId: string, roundTemplateId: string) {
    const candidateRound = await this.prisma.candidateRound.findFirst({
      where: { roundTemplateId, candidateId, orgId },
      include: { roundTemplate: true },
    });
    if (!candidateRound) throw new NotFoundException('Round not found for this candidate');

    await this.roundProgressionService.assertApplicationActive(
      orgId,
      candidateRound.applicationId,
    );

    if (candidateRound.status === 'locked') {
      throw new ForbiddenException('This round is locked');
    }

    const now = new Date();
    const effectiveStart =
      candidateRound.availableFrom ?? candidateRound.roundTemplate.fixedDate;
    if (effectiveStart && now < effectiveStart) {
      throw new ForbiddenException('This assessment window has not opened yet');
    }
    if (candidateRound.dueAt && now > candidateRound.dueAt) {
      throw new ForbiddenException('This assessment window has closed');
    }

    const assessment = await this.prisma.assessment.findFirst({
      where: { roundTemplateId, orgId },
      include: { sections: { orderBy: { sequence: 'asc' } } },
    });
    if (!assessment) throw new NotFoundException('Assessment not configured for this round');

    const existingAttempts = await this.prisma.assessmentAttempt.findMany({
      where: { candidateRoundId: candidateRound.id, orgId },
      include: { sections: { orderBy: { sequence: 'asc' } } },
      orderBy: { attemptNumber: 'desc' },
    });

    const latest = existingAttempts[0];
    if (latest && latest.status === 'in_progress') {
      return this.formatAttemptState(latest, assessment, now);
    }
    if (latest && candidateRound.status !== 'unlocked') {
      throw new ConflictException('Assessment already attempted');
    }

    const readiness = await this.getReadiness(
      orgId,
      candidateRound.roundTemplate.jobId,
      roundTemplateId,
    );
    if (!readiness.ready) {
      throw new ConflictException(
        'Assessment is not ready — insufficient approved questions in bank',
      );
    }

    // Collect previously seen question IDs for retakes
    const seenIds = new Set<string>();
    for (const prev of existingAttempts) {
      for (const sec of prev.sections) {
        const qs = Array.isArray(sec.questions) ? (sec.questions as any[]) : [];
        for (const q of qs) {
          if (q?.questionId) seenIds.add(String(q.questionId));
        }
      }
    }

    const attemptNumber = (latest?.attemptNumber ?? 0) + 1;
    const attemptId = crypto.randomUUID();

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        if (candidateRound.status === 'unlocked') {
          await this.roundProgressionService.transition(
            candidateRound,
            'in_progress',
            { actor: candidateId, tx },
          );
        }

        await tx.assessmentAttempt.create({
          data: {
            id: attemptId,
            orgId,
            assessmentId: assessment.id,
            candidateRoundId: candidateRound.id,
            candidateId,
            attemptNumber,
            status: 'in_progress',
          },
        });

        for (const section of assessment.sections) {
          const pool = await this.loadPoolForSection(
            orgId,
            roundTemplateId,
            candidateRound.roundTemplate.roundType,
            section,
            tx,
          );
          if (pool.length < section.questionCount) {
            throw new ConflictException(
              `Section "${section.name}" lacks enough approved questions`,
            );
          }

          const unseen = pool.filter((q) => !seenIds.has(q.id));
          const seen = pool.filter((q) => seenIds.has(q.id));
          const orderedUnseen = assessment.randomizeQuestions
            ? seededShuffle(unseen, `${attemptId}:${section.id}:unseen`)
            : unseen;
          const orderedSeen = assessment.randomizeQuestions
            ? seededShuffle(seen, `${attemptId}:${section.id}:seen`)
            : seen;
          const chosen = [...orderedUnseen, ...orderedSeen].slice(
            0,
            section.questionCount,
          );

          const frozenQuestions = chosen.map((q) => {
            const rawData = (q.data ?? {}) as Record<string, any>;
            if (section.sectionType === 'mcq' && Array.isArray(rawData.options)) {
              const indexedOptions = rawData.options.map((text: string, idx: number) => ({
                optionId: String(idx),
                text,
              }));
              const orderedOptions = assessment.randomizeOptions
                ? seededShuffle(indexedOptions, `${attemptId}:${q.id}`)
                : indexedOptions;
              return {
                questionId: q.id,
                type: 'mcq',
                question: rawData.question,
                options: orderedOptions,
                correctOptionId: String(rawData.correct_option_index),
                marks: q.marks ? Number(q.marks) : Number(section.marksPerQuestion),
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
              marks: q.marks ? Number(q.marks) : Number(section.marksPerQuestion),
            };
          });

          const frozenScoring = {
            marksPerQuestion: Number(section.marksPerQuestion),
            negativeMarks: Number(section.negativeMarks),
            unansweredMarks: Number(section.unansweredMarks),
            allowNegativeScore: section.allowNegativeScore,
            passPercent: section.passPercent,
            allowedLanguages: section.allowedLanguages,
            codingScoring: section.codingScoring,
          };

          await tx.sectionAttempt.create({
            data: {
              orgId,
              attemptId,
              sectionId: section.id,
              sequence: section.sequence,
              status: 'not_started',
              durationSeconds: section.durationSeconds,
              questions: frozenQuestions as unknown as Prisma.InputJsonValue,
              scoring: frozenScoring as unknown as Prisma.InputJsonValue,
            },
          });
        }

        return tx.assessmentAttempt.findFirst({
          where: { id: attemptId, orgId },
          include: { sections: { orderBy: { sequence: 'asc' } } },
        });
      });

      return this.formatAttemptState(created!, assessment, new Date());
    } catch (err: any) {
      if (err?.code === 'P2002') {
        const raced = await this.prisma.assessmentAttempt.findFirst({
          where: { candidateRoundId: candidateRound.id, attemptNumber, orgId },
          include: { sections: { orderBy: { sequence: 'asc' } } },
        });
        if (raced) return this.formatAttemptState(raced, assessment, new Date());
      }
      throw err;
    }
  }

  async getAttemptState(orgId: string, candidateId: string, attemptId: string) {
    const attempt = await this.prisma.assessmentAttempt.findFirst({
      where: { id: attemptId, candidateId, orgId },
      include: {
        assessment: true,
        sections: { orderBy: { sequence: 'asc' } },
        result: true,
      },
    });
    if (!attempt) throw new NotFoundException('AssessmentAttempt not found');

    return this.formatAttemptState(attempt, attempt.assessment, new Date());
  }

  private formatAttemptState(
    attempt: {
      id: string;
      assessmentId: string;
      candidateRoundId: string;
      attemptNumber: number;
      status: string;
      startedAt: Date;
      submittedAt: Date | null;
      sections: Array<{
        id: string;
        sectionId: string;
        sequence: number;
        status: string;
        durationSeconds: number;
        startedAt: Date | null;
        endsAt: Date | null;
        submittedAt: Date | null;
      }>;
      result?: any;
    },
    assessment: { title: string; showResultToCandidate: boolean },
    serverNow: Date,
  ) {
    const active = attempt.sections.find((s) => s.status === 'in_progress') ?? null;
    const remainingSeconds =
      active?.endsAt
        ? Math.max(0, Math.floor((active.endsAt.getTime() - serverNow.getTime()) / 1000))
        : null;

    return {
      attemptId: attempt.id,
      assessmentId: attempt.assessmentId,
      title: assessment.title,
      attemptNumber: attempt.attemptNumber,
      status: attempt.status,
      serverNow,
      activeSectionId: active?.sectionId ?? null,
      remainingSeconds,
      sections: attempt.sections.map((s) => ({
        sectionAttemptId: s.id,
        sectionId: s.sectionId,
        sequence: s.sequence,
        status: s.status,
        durationSeconds: s.durationSeconds,
        startedAt: s.startedAt,
        endsAt: s.endsAt,
        submittedAt: s.submittedAt,
        remainingSeconds:
          s.status === 'in_progress' && s.endsAt
            ? Math.max(0, Math.floor((s.endsAt.getTime() - serverNow.getTime()) / 1000))
            : null,
      })),
      ...(assessment.showResultToCandidate && attempt.result
        ? { result: attempt.result }
        : {}),
    };
  }

  async getStaffCandidateAssessment(orgId: string, candidateRoundId: string) {
    const cr = await this.prisma.candidateRound.findFirst({
      where: { id: candidateRoundId, orgId },
    });
    if (!cr) throw new NotFoundException('CandidateRound not found');

    return this.prisma.assessmentAttempt.findMany({
      where: { candidateRoundId, orgId },
      include: {
        sections: {
          orderBy: { sequence: 'asc' },
          include: {
            answers: true,
            codingSubmissions: true,
          },
        },
        result: true,
      },
      orderBy: { attemptNumber: 'asc' },
    });
  }
}
