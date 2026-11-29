import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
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
    }

    // 5. Guard: if CandidateRound already exists for these templates → refuse redefine
    const existingTemplates = await this.prisma.roundTemplate.findMany({
      where: { jobId, orgId },
      select: { id: true },
    });

    if (existingTemplates.length > 0) {
      const templateIds = existingTemplates.map((t) => t.id);
      const hasCandidateRounds = await this.prisma.candidateRound.count({
        where: { roundTemplateId: { in: templateIds } },
      });
      if (hasCandidateRounds > 0) {
        throw new BadRequestException(
          'Rounds cannot be redefined: a question bank or candidate rounds already exist',
        );
      }
    }

    // 6. Replace semantics: delete old, create new in transaction
    return this.prisma.$transaction(async (tx) => {
      await tx.roundTemplate.deleteMany({ where: { jobId, orgId } });

      return tx.roundTemplate.createMany({
        data: dto.rounds.map((r) => {
          const isAiOnly = AI_ONLY_ROUND_TYPES.includes(r.roundType)
            ? true
            : (r.isAiOnly ?? false);
          return {
            orgId,
            jobId,
            roundNumber: r.roundNumber,
            roundName: r.roundName,
            roundType: r.roundType,
            isAiOnly,
            interviewMode: r.interviewMode ?? 'single',
            approvalRule: r.approvalRule ?? 'ALL_MUST_APPROVE',
            isShortlistGate: r.isShortlistGate ?? false,
            fixedDate: r.fixedDate ? new Date(r.fixedDate) : null,
            config: r.config !== undefined ? (r.config as Prisma.InputJsonValue) : Prisma.JsonNull,
            assignedInterviewerIds: r.assignedInterviewerIds ?? [],
          };
        }),
      });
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
}
