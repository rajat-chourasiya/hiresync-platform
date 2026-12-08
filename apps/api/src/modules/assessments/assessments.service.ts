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
import { SaveMcqAnswerDto } from './dto/save-mcq-answer.dto';
import {
  enqueueAssessmentGrading,
  enqueueSectionTimeout,
} from '../queue/assessment.queue';

export const SAVE_GRACE_MS = 5000;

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
              status: section.sequence === 1 ? 'in_progress' : 'not_started',
              durationSeconds: section.durationSeconds,
              ...(section.sequence === 1
                ? {
                    startedAt: now,
                    endsAt: new Date(now.getTime() + section.durationSeconds * 1000),
                  }
                : {}),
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

      const sec1 = created?.sections.find((s) => s.sequence === 1);
      if (sec1 && sec1.status === 'in_progress') {
        await enqueueSectionTimeout(
          { orgId, sectionAttemptId: sec1.id },
          sec1.durationSeconds * 1000 + SAVE_GRACE_MS,
        );
      }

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

  // ─── Phase 6: Sequential sections, timers, MCQ autosave & submit ─────────

  private async loadOwnedAttemptAndSection(
    orgId: string,
    candidateId: string,
    attemptId: string,
    sectionId: string,
  ) {
    const attempt = await this.prisma.assessmentAttempt.findFirst({
      where: { id: attemptId, candidateId, orgId },
      include: {
        assessment: true,
        sections: { orderBy: { sequence: 'asc' } },
      },
    });
    if (!attempt) throw new NotFoundException('AssessmentAttempt not found');

    const sectionAttempt = attempt.sections.find(
      (s) => s.sectionId === sectionId || s.id === sectionId,
    );
    if (!sectionAttempt) throw new NotFoundException('SectionAttempt not found');

    return { attempt, sectionAttempt };
  }

  async finalizeSection(
    orgId: string,
    sectionAttemptId: string,
    targetStatus: 'submitted' | 'auto_submitted',
  ) {
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.sectionAttempt.findFirst({
        where: { id: sectionAttemptId, orgId },
      });
      if (!existing) throw new NotFoundException('SectionAttempt not found');

      if (['submitted', 'auto_submitted', 'expired'].includes(existing.status)) {
        return { sectionAttempt: existing, attemptCompleted: false, attemptId: existing.attemptId };
      }

      const cas = await tx.sectionAttempt.updateMany({
        where: { id: sectionAttemptId, orgId, status: 'in_progress' },
        data: { status: targetStatus, submittedAt: now },
      });
      if (cas.count === 0) {
        const fresh = await tx.sectionAttempt.findFirst({ where: { id: sectionAttemptId, orgId } });
        return { sectionAttempt: fresh!, attemptCompleted: false, attemptId: existing.attemptId, nextSection: null as any };
      }

      // Finalize any autosaved coding drafts in this section
      await tx.codingSubmission.updateMany({
        where: { sectionAttemptId, orgId, isFinal: false },
        data: { isFinal: true, finalizedAt: now },
      });

      const allSections = await tx.sectionAttempt.findMany({
        where: { attemptId: existing.attemptId, orgId },
        orderBy: { sequence: 'asc' },
      });

      // TCS NQT auto-advance: if timer expired (auto_submitted), system immediately starts next section
      let nextSection: { id: string; durationSeconds: number } | null = null;
      if (targetStatus === 'auto_submitted') {
        const nextCandidate = allSections.find(
          (s) => s.sequence === existing.sequence + 1 && s.status === 'not_started',
        );
        if (nextCandidate) {
          const nextStart = existing.endsAt ?? now;
          const nextEnds = new Date(nextStart.getTime() + nextCandidate.durationSeconds * 1000);
          const nextCas = await tx.sectionAttempt.updateMany({
            where: { id: nextCandidate.id, orgId, status: 'not_started' },
            data: { status: 'in_progress', startedAt: nextStart, endsAt: nextEnds },
          });
          if (nextCas.count === 1) {
            nextSection = { id: nextCandidate.id, durationSeconds: nextCandidate.durationSeconds };
          }
        }
      }

      const refreshedSections = await tx.sectionAttempt.findMany({
        where: { attemptId: existing.attemptId, orgId },
      });
      const allDone = refreshedSections.every((s) =>
        ['submitted', 'auto_submitted', 'expired'].includes(s.status),
      );

      let attemptCompleted = false;
      if (allDone) {
        const attCas = await tx.assessmentAttempt.updateMany({
          where: { id: existing.attemptId, orgId, status: 'in_progress' },
          data: { status: 'submitted', submittedAt: now },
        });
        attemptCompleted = attCas.count === 1;
      }

      const fresh = await tx.sectionAttempt.findFirst({
        where: { id: sectionAttemptId, orgId },
      });
      return { sectionAttempt: fresh!, attemptCompleted, attemptId: existing.attemptId, nextSection };
    });

    if (result.nextSection) {
      await enqueueSectionTimeout(
        { orgId, sectionAttemptId: result.nextSection.id },
        result.nextSection.durationSeconds * 1000 + SAVE_GRACE_MS,
      );
    }

    if (result.attemptCompleted) {
      await enqueueAssessmentGrading({ orgId, attemptId: result.attemptId });
    }

    return result.sectionAttempt;
  }

  private async lazyExpireIfDue(orgId: string, sectionAttempt: any) {
    if (
      sectionAttempt.status === 'in_progress' &&
      sectionAttempt.endsAt &&
      Date.now() > new Date(sectionAttempt.endsAt).getTime() + SAVE_GRACE_MS
    ) {
      return this.finalizeSection(orgId, sectionAttempt.id, 'auto_submitted');
    }
    return sectionAttempt;
  }

  async startSection(
    orgId: string,
    candidateId: string,
    attemptId: string,
    sectionId: string,
  ) {
    const { attempt, sectionAttempt: initialTarget } =
      await this.loadOwnedAttemptAndSection(orgId, candidateId, attemptId, sectionId);

    const target = await this.lazyExpireIfDue(orgId, initialTarget);
    const now = new Date();

    // Idempotent if already started or finished
    if (target.status === 'in_progress') {
      return {
        sectionAttemptId: target.id,
        sectionId: target.sectionId,
        sequence: target.sequence,
        status: target.status,
        startedAt: target.startedAt,
        endsAt: target.endsAt,
        serverNow: now,
        remainingSeconds: target.endsAt
          ? Math.max(0, Math.floor((new Date(target.endsAt).getTime() - now.getTime()) / 1000))
          : 0,
      };
    }
    if (['submitted', 'auto_submitted', 'expired'].includes(target.status)) {
      return {
        sectionAttemptId: target.id,
        sectionId: target.sectionId,
        sequence: target.sequence,
        status: target.status,
        startedAt: target.startedAt,
        endsAt: target.endsAt,
        submittedAt: target.submittedAt,
        serverNow: now,
        remainingSeconds: 0,
      };
    }

    // Sequential gate + TCS NQT strict wait until previous section's endsAt
    if (target.sequence > 1) {
      const prevRaw = attempt.sections.find((s) => s.sequence === target.sequence - 1);
      if (!prevRaw) throw new BadRequestException('Previous section missing');
      const prev = await this.lazyExpireIfDue(orgId, prevRaw);

      if (!['submitted', 'auto_submitted', 'expired'].includes(prev.status)) {
        throw new BadRequestException(
          'Previous section must be finished before starting this section',
        );
      }

      if (prev.endsAt && now.getTime() < new Date(prev.endsAt).getTime()) {
        throw new ForbiddenException(
          'Next section unlocks only after the previous section timer ends',
        );
      }

      const prevEndedAt = prev.endsAt ?? prev.submittedAt;
      const graceMs = (attempt.assessment.sectionStartGraceSeconds ?? 600) * 1000;
      if (prevEndedAt && now.getTime() > new Date(prevEndedAt).getTime() + graceMs) {
        await this.prisma.sectionAttempt.updateMany({
          where: { id: target.id, orgId, status: 'not_started' },
          data: { status: 'expired', submittedAt: now },
        });
        throw new ConflictException('Section start grace period has expired');
      }
    }

    const endsAt = new Date(now.getTime() + target.durationSeconds * 1000);
    const cas = await this.prisma.sectionAttempt.updateMany({
      where: { id: target.id, orgId, status: 'not_started' },
      data: { status: 'in_progress', startedAt: now, endsAt },
    });

    const fresh = await this.prisma.sectionAttempt.findFirst({
      where: { id: target.id, orgId },
    });
    if (!fresh) throw new NotFoundException('SectionAttempt not found');

    if (cas.count === 1) {
      await enqueueSectionTimeout(
        { orgId, sectionAttemptId: fresh.id },
        target.durationSeconds * 1000 + SAVE_GRACE_MS,
      );
    }

    return {
      sectionAttemptId: fresh.id,
      sectionId: fresh.sectionId,
      sequence: fresh.sequence,
      status: fresh.status,
      startedAt: fresh.startedAt,
      endsAt: fresh.endsAt,
      serverNow: now,
      remainingSeconds: fresh.endsAt
        ? Math.max(0, Math.floor((new Date(fresh.endsAt).getTime() - now.getTime()) / 1000))
        : 0,
    };
  }

  async getSectionQuestions(
    orgId: string,
    candidateId: string,
    attemptId: string,
    sectionId: string,
  ) {
    const { sectionAttempt: raw } = await this.loadOwnedAttemptAndSection(
      orgId,
      candidateId,
      attemptId,
      sectionId,
    );
    const sectionAttempt = await this.lazyExpireIfDue(orgId, raw);

    if (sectionAttempt.status === 'not_started') {
      throw new BadRequestException('Section has not been started yet');
    }
    if (sectionAttempt.status !== 'in_progress') {
      throw new ConflictException('Section is already finished');
    }

    const [answers, submissions] = await Promise.all([
      this.prisma.candidateAnswer.findMany({
        where: { sectionAttemptId: sectionAttempt.id, orgId },
      }),
      this.prisma.codingSubmission.findMany({
        where: { sectionAttemptId: sectionAttempt.id, orgId },
      }),
    ]);

    const answerMap = new Map<string, any>(answers.map((a) => [a.questionId, a]));
    const subMap = new Map<string, any>(submissions.map((s) => [s.questionId, s]));
    const scoring = (sectionAttempt.scoring ?? {}) as Record<string, any>;
    const rawQuestions = Array.isArray(sectionAttempt.questions)
      ? (sectionAttempt.questions as any[])
      : [];

    const now = new Date();
    const sanitized = rawQuestions.map((q) => {
      if (q.type === 'mcq') {
        const saved = answerMap.get(q.questionId);
        return {
          questionId: q.questionId,
          type: 'mcq',
          question: q.question,
          options: q.options,
          marks: q.marks,
          savedAnswer: saved
            ? {
                selectedOptionId: saved.selectedOptionId,
                markedForReview: saved.markedForReview,
                clientSeq: saved.clientSeq,
              }
            : null,
        };
      }

      const savedSub = subMap.get(q.questionId);
      return {
        questionId: q.questionId,
        type: 'coding',
        title: q.title,
        description: q.description,
        input_format: q.input_format,
        output_format: q.output_format,
        constraints: q.constraints,
        example_test_cases: q.example_test_cases ?? [],
        marks: q.marks,
        allowedLanguages: scoring.allowedLanguages ?? [],
        savedCode: savedSub
          ? {
              language: savedSub.language,
              code: savedSub.code,
              clientSeq: savedSub.clientSeq,
            }
          : null,
      };
    });

    return {
      sectionAttemptId: sectionAttempt.id,
      sectionId: sectionAttempt.sectionId,
      sequence: sectionAttempt.sequence,
      status: sectionAttempt.status,
      startedAt: sectionAttempt.startedAt,
      endsAt: sectionAttempt.endsAt,
      serverNow: now,
      remainingSeconds: sectionAttempt.endsAt
        ? Math.max(0, Math.floor((new Date(sectionAttempt.endsAt).getTime() - now.getTime()) / 1000))
        : 0,
      questions: sanitized,
    };
  }

  async saveMcqAnswer(
    orgId: string,
    candidateId: string,
    attemptId: string,
    sectionId: string,
    questionId: string,
    dto: SaveMcqAnswerDto,
  ) {
    const { sectionAttempt: raw } = await this.loadOwnedAttemptAndSection(
      orgId,
      candidateId,
      attemptId,
      sectionId,
    );
    const sectionAttempt = await this.lazyExpireIfDue(orgId, raw);

    if (sectionAttempt.status !== 'in_progress') {
      throw new ConflictException('Section time is over or section is already submitted');
    }

    const rawQuestions = Array.isArray(sectionAttempt.questions)
      ? (sectionAttempt.questions as any[])
      : [];
    const question = rawQuestions.find((q) => q.questionId === questionId);
    if (!question || question.type !== 'mcq') {
      throw new NotFoundException('MCQ question not found in this section');
    }

    if (dto.selectedOptionId !== undefined && dto.selectedOptionId !== null) {
      const validOpt = (question.options ?? []).some(
        (o: any) => o.optionId === dto.selectedOptionId,
      );
      if (!validOpt) {
        throw new BadRequestException('Invalid selectedOptionId for this question');
      }
    }

    const existing = await this.prisma.candidateAnswer.findFirst({
      where: { sectionAttemptId: sectionAttempt.id, questionId, orgId },
    });

    if (existing && existing.clientSeq >= dto.clientSeq) {
      return { saved: false, stale: true, answer: existing };
    }

    const now = new Date();
    if (!existing) {
      try {
        const created = await this.prisma.candidateAnswer.create({
          data: {
            orgId,
            sectionAttemptId: sectionAttempt.id,
            questionId,
            selectedOptionId: dto.selectedOptionId ?? null,
            markedForReview: dto.markedForReview ?? false,
            clientSeq: dto.clientSeq,
            answeredAt: dto.selectedOptionId ? now : null,
          },
        });
        return { saved: true, stale: false, answer: created };
      } catch (err: any) {
        if (err?.code !== 'P2002') throw err;
      }
    }

    const updated = await this.prisma.candidateAnswer.updateMany({
      where: {
        sectionAttemptId: sectionAttempt.id,
        questionId,
        orgId,
        clientSeq: { lt: dto.clientSeq },
      },
      data: {
        ...(dto.selectedOptionId !== undefined
          ? {
              selectedOptionId: dto.selectedOptionId,
              answeredAt: dto.selectedOptionId ? now : null,
            }
          : {}),
        ...(dto.markedForReview !== undefined
          ? { markedForReview: dto.markedForReview }
          : {}),
        clientSeq: dto.clientSeq,
      },
    });

    const fresh = await this.prisma.candidateAnswer.findFirst({
      where: { sectionAttemptId: sectionAttempt.id, questionId, orgId },
    });
    return { saved: updated.count === 1, stale: updated.count === 0, answer: fresh };
  }

  async submitSection(
    orgId: string,
    candidateId: string,
    attemptId: string,
    sectionId: string,
  ) {
    const { sectionAttempt: raw } = await this.loadOwnedAttemptAndSection(
      orgId,
      candidateId,
      attemptId,
      sectionId,
    );

    if (raw.status === 'not_started') {
      throw new BadRequestException('Section has not been started yet');
    }
    if (['submitted', 'auto_submitted', 'expired'].includes(raw.status)) {
      return raw;
    }

    const isLate =
      raw.endsAt && Date.now() > new Date(raw.endsAt).getTime() + SAVE_GRACE_MS;
    return this.finalizeSection(
      orgId,
      raw.id,
      isLate ? 'auto_submitted' : 'submitted',
    );
  }
}
