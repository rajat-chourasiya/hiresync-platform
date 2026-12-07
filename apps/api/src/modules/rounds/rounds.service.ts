import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, RoundTemplate } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { DefineRoundSequenceDto } from './dto/define-round-sequence.dto';
import { AI_ONLY_ROUND_TYPES } from './constants/round-types';

@Injectable()
export class RoundsService {
  constructor(private prisma: PrismaService) {}

  async defineSequence(orgId: string, jobId: string, dto: DefineRoundSequenceDto) {
    // 1. Job must exist in org
    const job = await this.prisma.job.findFirst({ where: { id: jobId, orgId } });
    if (!job) throw new NotFoundException('Job not found');

    // 2. roundNumber values must be unique within the sequence
    const numbers = dto.rounds.map((r) => r.roundNumber);
    if (new Set(numbers).size !== numbers.length) {
      throw new BadRequestException('roundNumber values must be unique within the sequence');
    }

    // 3. At least one isShortlistGate round
    const hasGate = dto.rounds.some((r) => r.isShortlistGate === true);
    if (!hasGate) {
      throw new BadRequestException('At least one round must be marked isShortlistGate: true');
    }

    // 4. Per-round validation
    for (const round of dto.rounds) {
      const isAiOnly = AI_ONLY_ROUND_TYPES.includes(round.roundType)
        ? true
        : (round.isAiOnly ?? false);

      if (round.roundNumber === 1 && isAiOnly && !round.fixedDate) {
        throw new BadRequestException(
          `Round 1 is AI-only (${round.roundType}) and requires a fixedDate`,
        );
      }

      if (
        !isAiOnly &&
        (!round.assignedInterviewerIds || round.assignedInterviewerIds.length === 0)
      ) {
        throw new BadRequestException(
          `Round ${round.roundNumber} (${round.roundType}) is not AI-only and requires at least one assignedInterviewerIds`,
        );
      }

      const candidateMode = isAiOnly ? 'single' : (round.candidateMode ?? 'single');

      if (isAiOnly && round.candidateMode === 'group') {
        throw new BadRequestException(
          `Round ${round.roundNumber} (${round.roundType}) is AI-only and must use candidateMode "single"`,
        );
      }

      if (round.roundType === 'group_discussion' && candidateMode !== 'group') {
        throw new BadRequestException(
          `Round ${round.roundNumber} (group_discussion) requires candidateMode "group"`,
        );
      }

      if (candidateMode === 'group') {
        if (round.minGroupSize === undefined || round.minGroupSize < 2) {
          throw new BadRequestException(
            `Round ${round.roundNumber} is group mode and requires minGroupSize >= 2`,
          );
        }
        if (round.maxGroupSize === undefined || round.maxGroupSize < round.minGroupSize) {
          throw new BadRequestException(
            `Round ${round.roundNumber} requires maxGroupSize >= minGroupSize`,
          );
        }
      } else {
        if (round.minGroupSize !== undefined || round.maxGroupSize !== undefined) {
          throw new BadRequestException(
            `Round ${round.roundNumber} is single mode and must not set minGroupSize or maxGroupSize`,
          );
        }
      }

      // Verify assigned interviewers belong to the same org
      if (!isAiOnly && round.assignedInterviewerIds?.length) {
        const orgUsers = await this.prisma.user.findMany({
          where: { orgId, id: { in: round.assignedInterviewerIds } },
          select: { id: true },
        });
        const validIds = new Set(orgUsers.map((u) => u.id));
        const invalidIds = round.assignedInterviewerIds.filter((id) => !validIds.has(id));
        if (invalidIds.length > 0) {
          throw new BadRequestException(
            `Round ${round.roundNumber}: invalid interviewer IDs for this organization`,
          );
        }
      }
    }

    // 5. Load existing templates & check if any CandidateRound exists
    const existingTemplates = await this.prisma.roundTemplate.findMany({
      where: { jobId, orgId },
      orderBy: { roundNumber: 'asc' },
    });

    const hasCandidateRounds =
      existingTemplates.length > 0 &&
      (await this.prisma.candidateRound.count({
        where: { orgId, roundTemplateId: { in: existingTemplates.map((t) => t.id) } },
      })) > 0;

    if (hasCandidateRounds) {
      const existingByNum = new Map(existingTemplates.map((t) => [t.roundNumber, t]));
      const incomingNums = new Set(numbers);
      const maxExisting = Math.max(...existingTemplates.map((t) => t.roundNumber));

      // Block deleting or renumbering existing rounds
      for (const existing of existingTemplates) {
        if (!incomingNums.has(existing.roundNumber)) {
          throw new BadRequestException(
            `Rounds cannot be deleted or renumbered once candidates exist (missing roundNumber ${existing.roundNumber})`,
          );
        }
      }

      // Block changing roundType or candidateMode on existing rounds; new rounds must be added at the end
      for (const round of dto.rounds) {
        const existing = existingByNum.get(round.roundNumber);
        const isAiOnly = AI_ONLY_ROUND_TYPES.includes(round.roundType)
          ? true
          : (round.isAiOnly ?? false);
        const candidateMode = isAiOnly ? 'single' : (round.candidateMode ?? 'single');

        if (existing) {
          if (existing.roundType !== round.roundType) {
            throw new BadRequestException(
              `Cannot change roundType of round ${round.roundNumber} once candidates exist`,
            );
          }
          if (existing.candidateMode !== candidateMode) {
            throw new BadRequestException(
              `Cannot change candidateMode of round ${round.roundNumber} once candidates exist`,
            );
          }
        } else if (round.roundNumber <= maxExisting) {
          throw new BadRequestException(
            `New rounds can only be added after existing round ${maxExisting}`,
          );
        }
      }
    }

    // 6. Safe upsert inside transaction (preserves RoundTemplate IDs) + backfill open applications
    const result = await this.prisma.$transaction(async (tx) => {
      if (!hasCandidateRounds) {
        // Delete any stale templates with roundNumbers no longer in the sequence
        await tx.roundTemplate.deleteMany({
          where: { jobId, orgId, roundNumber: { notIn: numbers } },
        });
      }

      const saved: RoundTemplate[] = [];
      for (const r of dto.rounds) {
        const isAiOnly = AI_ONLY_ROUND_TYPES.includes(r.roundType)
          ? true
          : (r.isAiOnly ?? false);
        const candidateMode = isAiOnly ? 'single' : (r.candidateMode ?? 'single');

        const payload = {
          roundName: r.roundName,
          roundType: r.roundType,
          isAiOnly,
          interviewMode: r.interviewMode ?? 'single',
          approvalRule: r.approvalRule ?? 'ALL_MUST_APPROVE',
          isShortlistGate: r.isShortlistGate ?? false,
          fixedDate: r.fixedDate ? new Date(r.fixedDate) : null,
          config: r.config !== undefined ? (r.config as Prisma.InputJsonValue) : Prisma.JsonNull,
          assignedInterviewerIds: r.assignedInterviewerIds ?? [],
          candidateMode,
          minGroupSize: candidateMode === 'group' ? (r.minGroupSize ?? null) : null,
          maxGroupSize: candidateMode === 'group' ? (r.maxGroupSize ?? null) : null,
          onFail: r.onFail ?? 'reject',
          allowSkip: r.allowSkip ?? true,
        };

        const upserted = await tx.roundTemplate.upsert({
          where: { jobId_roundNumber: { jobId, roundNumber: r.roundNumber } },
          update: payload,
          create: {
            orgId,
            jobId,
            roundNumber: r.roundNumber,
            ...payload,
          },
        });
        saved.push(upserted);
      }

      // Backfill CandidateRound rows for all open applications of this job
      const openApps = await tx.application.findMany({
        where: { orgId, jobId, status: { notIn: ['rejected', 'hired'] } },
        select: { id: true, orgId: true, jobId: true, candidateId: true, status: true },
      });
      for (const app of openApps) {
        await this.ensureCandidateRounds(app, tx);
      }

      return saved.sort((a, b) => a.roundNumber - b.roundNumber);
    });

    return { count: result.length, rounds: result };
  }

  /**
   * Idempotently ensures every RoundTemplate of the application's job has a
   * CandidateRound row. Suspicious duplicates get all rounds locked until released.
   */
  async ensureCandidateRounds(
    application: {
      id: string;
      orgId: string;
      jobId: string;
      candidateId: string;
      status: string;
    },
    tx?: Prisma.TransactionClient,
  ) {
    const db = tx ?? this.prisma;
    const templates = await db.roundTemplate.findMany({
      where: { jobId: application.jobId, orgId: application.orgId },
      orderBy: { roundNumber: 'asc' },
    });
    if (templates.length === 0) return;

    const isSuspicious = application.status === 'suspicious_duplicate';

    await db.candidateRound.createMany({
      data: templates.map((t) => ({
        orgId: application.orgId,
        roundTemplateId: t.id,
        applicationId: application.id,
        candidateId: application.candidateId,
        status: !isSuspicious && t.roundNumber === 1 ? 'unlocked' : 'locked',
        availableFrom: t.fixedDate ?? null,
      })),
      skipDuplicates: true,
    });
  }

  async listByJob(orgId: string, jobId: string) {
    const job = await this.prisma.job.findFirst({ where: { id: jobId, orgId } });
    if (!job) throw new NotFoundException('Job not found');

    return this.prisma.roundTemplate.findMany({
      where: { jobId, orgId },
      orderBy: { roundNumber: 'asc' },
    });
  }

  async getRoundPool(orgId: string, jobId: string, roundTemplateId: string) {
    const template = await this.prisma.roundTemplate.findFirst({
      where: { id: roundTemplateId, jobId, orgId },
    });
    if (!template) throw new NotFoundException('RoundTemplate not found');

    const pool = await this.prisma.candidateRound.findMany({
      where: {
        orgId,
        roundTemplateId,
        status: 'unlocked',
        interviewId: null,
      },
      include: {
        application: {
          select: {
            id: true,
            status: true,
            createdAt: true,
            aiResumeAnalysis: {
              select: { tier: true, matchScore: true },
            },
          },
        },
        candidateProfile: {
          select: { id: true, name: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    return pool.map((cr) => ({
      candidateRoundId: cr.id,
      applicationId: cr.applicationId,
      candidateId: cr.candidateId,
      name: cr.candidateProfile.name,
      tier: cr.application.aiResumeAnalysis?.tier ?? null,
      matchScore: cr.application.aiResumeAnalysis?.matchScore
        ? Number(cr.application.aiResumeAnalysis.matchScore)
        : null,
      appliedAt: cr.application.createdAt,
    }));
  }
}
