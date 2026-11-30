import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';

/** Panel approval rules */
const APPROVAL_RULES = {
  ALL_MUST_APPROVE: (passed: number, total: number) => passed === total,
  ANY_ONE_APPROVES: (passed: number, _total: number) => passed >= 1,
  MAJORITY: (passed: number, total: number) => passed > total / 2,
};

@Injectable()
export class RoundProgressionService {
  constructor(private prisma: PrismaService) {}

  // ─── Candidate: list own rounds for an application ───────────────────────

  async listMyRounds(candidateId: string, applicationId: string) {
    const application = await this.prisma.application.findFirst({
      where: { id: applicationId, candidateId },
    });
    if (!application) throw new NotFoundException('Application not found');

    const templates = await this.prisma.roundTemplate.findMany({
      where: { jobId: application.jobId },
      orderBy: { roundNumber: 'asc' },
    });

    const candidateRounds = await this.prisma.candidateRound.findMany({
      where: { applicationId },
    });

    const roundMap = new Map(candidateRounds.map((cr) => [cr.roundTemplateId, cr]));

    return templates.map((t) => {
      const cr = roundMap.get(t.id);
      return {
        roundNumber: t.roundNumber,
        roundName: t.roundName,
        roundType: t.roundType,
        isAiOnly: t.isAiOnly,
        isShortlistGate: t.isShortlistGate,
        status: cr?.status ?? 'locked',
        startedAt: cr?.startedAt ?? null,
        completedAt: cr?.completedAt ?? null,
      };
    });
  }

  // ─── Candidate: start a round ────────────────────────────────────────────

  async startRound(candidateId: string, roundTemplateId: string) {
    const candidateRound = await this.prisma.candidateRound.findFirst({
      where: { roundTemplateId, candidateId },
    });

    if (!candidateRound) throw new NotFoundException('Round not found for this candidate');
    if (candidateRound.status === 'locked') {
      throw new ForbiddenException('This round is locked — previous round must be completed first');
    }
    if (candidateRound.status === 'in_progress') {
      throw new BadRequestException('Round already started');
    }
    if (['passed', 'failed'].includes(candidateRound.status)) {
      throw new BadRequestException('Round already completed');
    }

    return this.prisma.candidateRound.update({
      where: { id: candidateRound.id },
      data: { status: 'in_progress', startedAt: new Date() },
    });
  }

  // ─── Staff: complete an AI-only round ────────────────────────────────────

  async completeAiRound(
    orgId: string,
    candidateRoundId: string,
    result: 'passed' | 'failed',
  ) {
    const candidateRound = await this.prisma.candidateRound.findFirst({
      where: { id: candidateRoundId, orgId },
      include: { roundTemplate: true },
    });

    if (!candidateRound) throw new NotFoundException('CandidateRound not found');
    if (!candidateRound.roundTemplate.isAiOnly) {
      throw new BadRequestException('Use evaluateHumanRound for non-AI rounds');
    }
    if (candidateRound.status !== 'in_progress') {
      throw new BadRequestException('Round is not in progress');
    }

    const updated = await this.prisma.candidateRound.update({
      where: { id: candidateRoundId },
      data: { status: result, completedAt: new Date() },
    });

    await this.checkShortlistGate(orgId, candidateRound.applicationId, candidateRound.roundTemplate);
    if (result === 'passed') {
      await this.unlockNextRound(orgId, candidateRound.applicationId, candidateRound.roundTemplate.roundNumber);
    }

    return updated;
  }

  // ─── Staff: evaluate a human round (panel approval logic) ────────────────

  async evaluateHumanRound(
    orgId: string,
    candidateRoundId: string,
    evaluations: Array<{ interviewerId: string; decision: 'pass' | 'fail' }>,
  ) {
    const candidateRound = await this.prisma.candidateRound.findFirst({
      where: { id: candidateRoundId, orgId },
      include: { roundTemplate: true },
    });

    if (!candidateRound) throw new NotFoundException('CandidateRound not found');
    if (candidateRound.roundTemplate.isAiOnly) {
      throw new BadRequestException('Use completeAiRound for AI-only rounds');
    }
    if (candidateRound.status !== 'in_progress') {
      throw new BadRequestException('Round is not in progress');
    }

    const rule = candidateRound.roundTemplate.approvalRule as keyof typeof APPROVAL_RULES;
    const passed = evaluations.filter((e) => e.decision === 'pass').length;
    const total = evaluations.length;

    const ruleFn = APPROVAL_RULES[rule] ?? APPROVAL_RULES.ALL_MUST_APPROVE;
    const roundPassed = ruleFn(passed, total);

    // Detect split decision: ANY_ONE_APPROVES rule but not unanimous
    const isSplitDecision =
      rule === 'ANY_ONE_APPROVES' && passed > 0 && passed < total;

    const finalStatus = isSplitDecision
      ? 'split_decision'
      : roundPassed
        ? 'passed'
        : 'failed';

    const updated = await this.prisma.candidateRound.update({
      where: { id: candidateRoundId },
      data: { status: finalStatus, completedAt: new Date() },
    });

    if (finalStatus === 'passed') {
      await this.checkShortlistGate(orgId, candidateRound.applicationId, candidateRound.roundTemplate);
      await this.unlockNextRound(orgId, candidateRound.applicationId, candidateRound.roundTemplate.roundNumber);
    } else if (finalStatus === 'failed') {
      await this.checkShortlistGate(orgId, candidateRound.applicationId, candidateRound.roundTemplate);
    }

    return updated;
  }

  // ─── Unlock the next round after current is passed ───────────────────────

  async unlockNextRound(orgId: string, applicationId: string, currentRoundNumber: number) {
    const application = await this.prisma.application.findUnique({
      where: { id: applicationId },
    });
    if (!application) return;

    const nextTemplate = await this.prisma.roundTemplate.findFirst({
      where: { jobId: application.jobId, orgId, roundNumber: currentRoundNumber + 1 },
    });
    if (!nextTemplate) return; // No more rounds

    const nextCandidateRound = await this.prisma.candidateRound.findFirst({
      where: { applicationId, roundTemplateId: nextTemplate.id },
    });

    if (nextCandidateRound && nextCandidateRound.status === 'locked') {
      await this.prisma.candidateRound.update({
        where: { id: nextCandidateRound.id },
        data: { status: 'unlocked' },
      });
    }
  }

  // ─── Check shortlist gate: if gate round failed → reject application ─────

  async checkShortlistGate(
    orgId: string,
    applicationId: string,
    template: { isShortlistGate: boolean; roundNumber: number },
  ) {
    if (!template.isShortlistGate) return;

    const candidateRound = await this.prisma.candidateRound.findFirst({
      where: { applicationId, roundTemplate: { roundNumber: template.roundNumber, orgId } },
    });

    if (candidateRound?.status === 'failed') {
      await this.prisma.application.update({
        where: { id: applicationId },
        data: { status: 'rejected' },
      });
    }
  }

  // ─── Staff: view all candidates' round progress for a job ─────────────────

  async listRoundProgressByJob(orgId: string, jobId: string) {
    const job = await this.prisma.job.findFirst({ where: { id: jobId, orgId } });
    if (!job) throw new NotFoundException('Job not found');

    const templates = await this.prisma.roundTemplate.findMany({
      where: { jobId, orgId },
      orderBy: { roundNumber: 'asc' },
    });

    const applications = await this.prisma.application.findMany({
      where: { jobId },
      include: {
        candidate: { select: { id: true, name: true, email: true } },
      },
    });

    const allCandidateRounds = await this.prisma.candidateRound.findMany({
      where: { orgId, roundTemplateId: { in: templates.map((t) => t.id) } },
    });

    return applications.map((app) => {
      const appRounds = allCandidateRounds.filter((cr) => cr.applicationId === app.id);
      return {
        applicationId: app.id,
        candidate: app.candidate,
        applicationStatus: app.status,
        rounds: templates.map((t) => {
          const cr = appRounds.find((r) => r.roundTemplateId === t.id);
          return {
            roundNumber: t.roundNumber,
            roundName: t.roundName,
            status: cr?.status ?? 'locked',
            startedAt: cr?.startedAt ?? null,
            completedAt: cr?.completedAt ?? null,
          };
        }),
      };
    });
  }
}
