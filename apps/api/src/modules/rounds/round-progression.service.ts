import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { Prisma, CandidateRound } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import {
  BLOCKED_APPLICATION_STATUSES,
  CANDIDATE_ROUND_TRANSITIONS,
} from './constants/round-types';

/** Panel approval rules */
const APPROVAL_RULES = {
  ALL_MUST_APPROVE: (passed: number, total: number) => passed === total,
  ANY_ONE_APPROVES: (passed: number, _total: number) => passed >= 1,
  MAJORITY: (passed: number, total: number) => passed > total / 2,
};

@Injectable()
export class RoundProgressionService {
  constructor(private prisma: PrismaService) {}

  // ─── Guard: application must be active ───────────────────────────────────

  async assertApplicationActive(
    orgId: string,
    applicationId: string,
    tx?: Prisma.TransactionClient,
  ) {
    const db = tx ?? this.prisma;
    const application = await db.application.findFirst({
      where: { id: applicationId, orgId },
    });
    if (!application) throw new NotFoundException('Application not found');

    if (
      (BLOCKED_APPLICATION_STATUSES as readonly string[]).includes(application.status)
    ) {
      throw new BadRequestException(
        `Application is not active (status: ${application.status})`,
      );
    }
    return application;
  }

  // ─── State machine: compare-and-set transition ───────────────────────────

  async transition(
    round: Pick<CandidateRound, 'id' | 'orgId' | 'status'>,
    to: string,
    opts?: {
      actor?: string;
      reason?: string;
      tx?: Prisma.TransactionClient;
    },
  ): Promise<CandidateRound> {
    const allowed = CANDIDATE_ROUND_TRANSITIONS[round.status] ?? [];
    if (!allowed.includes(to)) {
      throw new BadRequestException(
        `Invalid round transition from "${round.status}" to "${to}"`,
      );
    }

    const db = opts?.tx ?? this.prisma;
    const now = new Date();
    const isTerminal = ['passed', 'failed', 'skipped'].includes(to);

    const data: Prisma.CandidateRoundUpdateManyMutationInput = {
      status: to,
      statusReason: opts?.reason ?? null,
      updatedBy: opts?.actor ?? null,
      ...(to === 'in_progress' ? { startedAt: now } : {}),
      ...(isTerminal ? { completedAt: now } : {}),
      ...(to === 'unlocked' ? { completedAt: null } : {}),
    };

    const updated = await db.candidateRound.updateMany({
      where: {
        id: round.id,
        orgId: round.orgId,
        status: round.status,
      },
      data,
    });

    if (updated.count !== 1) {
      throw new ConflictException(
        `Concurrent modification detected on CandidateRound ${round.id}`,
      );
    }

    const fresh = await db.candidateRound.findFirst({
      where: { id: round.id, orgId: round.orgId },
    });
    if (!fresh) throw new NotFoundException('CandidateRound not found');
    return fresh;
  }

  // ─── Apply outcome after terminal evaluation ─────────────────────────────

  async applyOutcome(
    orgId: string,
    candidateRound: CandidateRound,
    template: {
      jobId: string;
      roundNumber: number;
      isShortlistGate: boolean;
      onFail: string;
    },
    actor?: string,
    tx?: Prisma.TransactionClient,
  ) {
    const db = tx ?? this.prisma;

    if (candidateRound.status === 'passed') {
      await this.checkShortlistGate(orgId, candidateRound.applicationId, template, db);
      await this.unlockNextRound(
        orgId,
        candidateRound.applicationId,
        template.roundNumber,
        actor,
        db,
      );
    } else if (candidateRound.status === 'failed') {
      if (template.onFail === 'continue') {
        await this.unlockNextRound(
          orgId,
          candidateRound.applicationId,
          template.roundNumber,
          actor,
          db,
        );
      } else if (template.onFail === 'hold') {
        await db.application.updateMany({
          where: { id: candidateRound.applicationId, orgId },
          data: { status: 'on_hold' },
        });
      } else {
        // Default: reject
        await db.application.updateMany({
          where: { id: candidateRound.applicationId, orgId },
          data: { status: 'rejected' },
        });
      }
    }
    // split_decision: no automatic action
  }

  // ─── Candidate: list own rounds for an application ───────────────────────

  async listMyRounds(orgId: string, candidateId: string, applicationId: string) {
    const application = await this.prisma.application.findFirst({
      where: { id: applicationId, candidateId, orgId },
    });
    if (!application) throw new NotFoundException('Application not found');

    const templates = await this.prisma.roundTemplate.findMany({
      where: { jobId: application.jobId, orgId },
      orderBy: { roundNumber: 'asc' },
    });

    const candidateRounds = await this.prisma.candidateRound.findMany({
      where: { applicationId, candidateId, orgId },
    });

    const roundMap = new Map(candidateRounds.map((cr) => [cr.roundTemplateId, cr]));

    return templates.map((t) => {
      const cr = roundMap.get(t.id);
      return {
        roundTemplateId: t.id,
        roundNumber: t.roundNumber,
        roundName: t.roundName,
        roundType: t.roundType,
        isAiOnly: t.isAiOnly,
        isShortlistGate: t.isShortlistGate,
        status: cr?.status ?? 'locked',
        availableFrom: cr?.availableFrom ?? t.fixedDate ?? null,
        dueAt: cr?.dueAt ?? null,
        startedAt: cr?.startedAt ?? null,
        completedAt: cr?.completedAt ?? null,
      };
    });
  }

  // ─── Candidate: start a round ────────────────────────────────────────────

  async startRound(orgId: string, candidateId: string, roundTemplateId: string) {
    const candidateRound = await this.prisma.candidateRound.findFirst({
      where: { roundTemplateId, candidateId, orgId },
      include: { roundTemplate: true },
    });

    if (!candidateRound) throw new NotFoundException('Round not found for this candidate');

    await this.assertApplicationActive(orgId, candidateRound.applicationId);

    if (candidateRound.status === 'locked') {
      throw new ForbiddenException('This round is locked — previous round must be completed first');
    }

    const effectiveStart =
      candidateRound.availableFrom ?? candidateRound.roundTemplate.fixedDate;
    if (effectiveStart && new Date() < effectiveStart) {
      throw new ForbiddenException('This round has not started yet');
    }

    if (candidateRound.status === 'in_progress') {
      throw new BadRequestException('Round already started');
    }
    if (['passed', 'failed', 'skipped'].includes(candidateRound.status)) {
      throw new BadRequestException('Round already completed');
    }

    return this.transition(candidateRound, 'in_progress', { actor: candidateId });
  }

  // ─── Staff: complete an AI-only round ────────────────────────────────────

  async completeAiRound(
    orgId: string,
    candidateRoundId: string,
    result: 'passed' | 'failed',
    actor?: string,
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

    return this.prisma.$transaction(async (tx) => {
      const updated = await this.transition(candidateRound, result, {
        actor: actor ?? 'staff',
        tx,
      });
      await this.applyOutcome(
        orgId,
        updated,
        candidateRound.roundTemplate,
        actor ?? 'staff',
        tx,
      );
      return updated;
    });
  }

  // ─── Staff: evaluate a human round (panel approval logic) ────────────────

  async evaluateHumanRound(
    orgId: string,
    candidateRoundId: string,
    evaluations: Array<{ interviewerId: string; decision: 'pass' | 'fail' }>,
    actor?: string,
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

    return this.prisma.$transaction(async (tx) => {
      const updated = await this.transition(candidateRound, finalStatus, {
        actor: actor ?? 'staff',
        tx,
      });
      await this.applyOutcome(
        orgId,
        updated,
        candidateRound.roundTemplate,
        actor ?? 'staff',
        tx,
      );
      return updated;
    });
  }

  // ─── Auto-evaluate human round from submitted interview feedbacks ─────────

  async tryAutoEvaluateFromInterview(
    orgId: string,
    interview: { id: string; interviewerIds: string[] },
    candidateId: string,
  ) {
    const candidateRound = await this.prisma.candidateRound.findFirst({
      where: { orgId, interviewId: interview.id, candidateId },
      include: { roundTemplate: true },
    });
    if (!candidateRound || candidateRound.status !== 'in_progress') return null;

    const total = interview.interviewerIds.length;
    if (total === 0) return null;

    const feedbacks = await this.prisma.feedback.findMany({
      where: {
        interviewId: interview.id,
        candidateId,
        interviewerId: { in: interview.interviewerIds },
      },
      select: { interviewerId: true, recommendation: true },
    });

    if (feedbacks.length < total) return null;

    const positives = feedbacks.filter(
      (f) => f.recommendation && ['strong_hire', 'hire'].includes(f.recommendation),
    ).length;
    const holds = feedbacks.filter((f) => f.recommendation === 'hold').length;
    const rule = candidateRound.roundTemplate.approvalRule;

    let finalStatus: 'passed' | 'failed' | 'split_decision';
    if (rule === 'ANY_ONE_APPROVES') {
      finalStatus = positives >= 1 ? 'passed' : 'failed';
    } else if (rule === 'MAJORITY') {
      finalStatus = positives > total / 2 ? 'passed' : 'failed';
    } else {
      // ALL_MUST_APPROVE
      if (positives === total) finalStatus = 'passed';
      else if (positives === 0 && holds === 0) finalStatus = 'failed';
      else finalStatus = 'split_decision';
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await this.transition(candidateRound, finalStatus, {
        actor: 'system',
        tx,
      });
      await this.applyOutcome(
        orgId,
        updated,
        candidateRound.roundTemplate,
        'system',
        tx,
      );
      return updated;
    });
  }

  // ─── Staff: resolve a split_decision human round ─────────────────────────

  async resolveSplitDecision(
    orgId: string,
    candidateRoundId: string,
    decision: 'passed' | 'failed',
    reason: string,
    actor: string,
  ) {
    const candidateRound = await this.prisma.candidateRound.findFirst({
      where: { id: candidateRoundId, orgId },
      include: { roundTemplate: true },
    });
    if (!candidateRound) throw new NotFoundException('CandidateRound not found');
    if (candidateRound.status !== 'split_decision') {
      throw new BadRequestException(
        `Cannot resolve round with status "${candidateRound.status}" — expected "split_decision"`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await this.transition(candidateRound, decision, {
        actor,
        reason: reason || 'split_resolved',
        tx,
      });
      await this.applyOutcome(orgId, updated, candidateRound.roundTemplate, actor, tx);
      return updated;
    });
  }

  // ─── Staff override: fast-track candidate to a later round ───────────────

  async jumpToRound(
    orgId: string,
    applicationId: string,
    dto: { targetRoundNumber: number; reason: string; promoteToShortlisted?: boolean },
    actor: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const application = await this.assertApplicationActive(orgId, applicationId, tx);

      const templates = await tx.roundTemplate.findMany({
        where: { jobId: application.jobId, orgId },
        orderBy: { roundNumber: 'asc' },
      });
      const targetTemplate = templates.find(
        (t) => t.roundNumber === dto.targetRoundNumber,
      );
      if (!targetTemplate) {
        throw new NotFoundException(
          `RoundTemplate with roundNumber ${dto.targetRoundNumber} not found for this job`,
        );
      }

      const candidateRounds = await tx.candidateRound.findMany({
        where: { applicationId, orgId },
      });
      const roundByTemplate = new Map(
        candidateRounds.map((cr) => [cr.roundTemplateId, cr]),
      );

      for (const t of templates) {
        if (t.roundNumber > dto.targetRoundNumber) continue;
        const cr = roundByTemplate.get(t.id);
        if (!cr) {
          throw new BadRequestException(
            `Missing CandidateRound for round ${t.roundNumber}`,
          );
        }
        if (cr.status === 'in_progress') {
          throw new BadRequestException(
            `Round ${t.roundNumber} is currently in_progress and cannot be overridden`,
          );
        }
        if (
          t.roundNumber === dto.targetRoundNumber &&
          ['passed', 'failed'].includes(cr.status)
        ) {
          throw new BadRequestException(
            `Target round ${t.roundNumber} is already "${cr.status}"`,
          );
        }
      }

      const skippedRoundNumbers: number[] = [];
      let skippedGate = false;

      for (const t of templates) {
        if (t.roundNumber >= dto.targetRoundNumber) continue;
        const cr = roundByTemplate.get(t.id)!;
        if (['locked', 'unlocked'].includes(cr.status)) {
          if (!t.allowSkip) {
            throw new BadRequestException(
              `Round ${t.roundNumber} (${t.roundName}) has allowSkip=false and cannot be waived`,
            );
          }
          await this.transition(cr, 'skipped', {
            actor,
            reason: 'waived_by_recruiter',
            tx,
          });
          skippedRoundNumbers.push(t.roundNumber);
          if (t.isShortlistGate) skippedGate = true;
        }
      }

      if (skippedGate && dto.promoteToShortlisted !== true) {
        throw new BadRequestException(
          'Skipped a shortlist-gate round — promoteToShortlisted: true is required',
        );
      }

      const targetCr = roundByTemplate.get(targetTemplate.id)!;
      const unlockedTarget =
        targetCr.status === 'locked'
          ? await this.transition(targetCr, 'unlocked', {
              actor,
              reason: 'recruiter_jump_to',
              tx,
            })
          : targetCr;

      if (skippedGate && dto.promoteToShortlisted) {
        await tx.application.updateMany({
          where: { id: applicationId, orgId },
          data: { status: 'shortlisted' },
        });
      }

      await tx.auditLog.create({
        data: {
          orgId,
          actorId: actor,
          action: 'candidate_round.overridden',
          resourceType: 'Application',
          resourceId: applicationId,
          metadata: {
            targetRoundNumber: dto.targetRoundNumber,
            skippedRoundNumbers,
            promoteToShortlisted: Boolean(dto.promoteToShortlisted),
            reason: dto.reason,
          },
        },
      });

      return {
        applicationId,
        targetRound: unlockedTarget,
        skippedRoundNumbers,
      };
    });
  }

  // ─── Staff override: reopen a passed or failed round ─────────────────────

  async reopenRound(
    orgId: string,
    applicationId: string,
    roundNumber: number,
    reason: string,
    actor: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const application = await tx.application.findFirst({
        where: { id: applicationId, orgId },
      });
      if (!application) throw new NotFoundException('Application not found');
      if (['hired', 'suspicious_duplicate'].includes(application.status)) {
        throw new BadRequestException(
          `Cannot reopen round for application in status "${application.status}"`,
        );
      }

      const candidateRounds = await tx.candidateRound.findMany({
        where: { applicationId, orgId },
        include: { roundTemplate: true },
      });

      const targetCr = candidateRounds.find(
        (cr) => cr.roundTemplate.roundNumber === roundNumber,
      );
      if (!targetCr) {
        throw new NotFoundException(
          `CandidateRound for roundNumber ${roundNumber} not found`,
        );
      }
      if (!['passed', 'failed'].includes(targetCr.status)) {
        throw new BadRequestException(
          `Only passed or failed rounds can be reopened (current status: "${targetCr.status}")`,
        );
      }

      const blockingLater = candidateRounds.find(
        (cr) =>
          cr.roundTemplate.roundNumber > roundNumber &&
          cr.status === 'in_progress',
      );
      if (blockingLater) {
        throw new BadRequestException(
          `Cannot reopen round ${roundNumber}: later round ${blockingLater.roundTemplate.roundNumber} is already in_progress`,
        );
      }

      const previousStatus = targetCr.status;
      const reopened = await this.transition(targetCr, 'unlocked', {
        actor,
        reason,
        tx,
      });

      if (targetCr.interviewId) {
        await tx.candidateRound.updateMany({
          where: { id: targetCr.id, orgId },
          data: { interviewId: null },
        });
      }

      // If previous failure had rejected/held the application, restore to applied
      if (
        previousStatus === 'failed' &&
        ['rejected', 'on_hold'].includes(application.status)
      ) {
        await tx.application.updateMany({
          where: { id: applicationId, orgId },
          data: { status: 'applied' },
        });
      }

      await tx.auditLog.create({
        data: {
          orgId,
          actorId: actor,
          action: 'candidate_round.reopened',
          resourceType: 'Application',
          resourceId: applicationId,
          metadata: { roundNumber, previousStatus, reason },
        },
      });

      return reopened;
    });
  }

  // ─── Unlock the next round after current is passed ───────────────────────

  async unlockNextRound(
    orgId: string,
    applicationId: string,
    currentRoundNumber: number,
    actor?: string,
    tx?: Prisma.TransactionClient,
  ) {
    const db = tx ?? this.prisma;
    const application = await db.application.findFirst({
      where: { id: applicationId, orgId },
    });
    if (!application) return;

    const nextTemplate = await db.roundTemplate.findFirst({
      where: { jobId: application.jobId, orgId, roundNumber: currentRoundNumber + 1 },
    });
    if (!nextTemplate) return;

    const nextCandidateRound = await db.candidateRound.findFirst({
      where: { applicationId, roundTemplateId: nextTemplate.id, orgId },
    });

    if (nextCandidateRound && nextCandidateRound.status === 'locked') {
      await this.transition(nextCandidateRound, 'unlocked', {
        actor: actor ?? 'system',
        tx: db,
      });
    }
  }

  // ─── Check shortlist gate: if gate round passed -> shortlisted ───────────

  async checkShortlistGate(
    orgId: string,
    applicationId: string,
    template: { isShortlistGate: boolean; roundNumber: number },
    tx?: Prisma.TransactionClient,
  ) {
    if (!template.isShortlistGate) return;
    const db = tx ?? this.prisma;

    const candidateRound = await db.candidateRound.findFirst({
      where: {
        applicationId,
        orgId,
        roundTemplate: { roundNumber: template.roundNumber, orgId },
      },
    });

    if (candidateRound?.status === 'passed') {
      await db.application.updateMany({
        where: { id: applicationId, orgId },
        data: { status: 'shortlisted' },
      });
    } else if (candidateRound?.status === 'failed') {
      await db.application.updateMany({
        where: { id: applicationId, orgId },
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
      where: { jobId, orgId },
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
            candidateRoundId: cr?.id ?? null,
            roundTemplateId: t.id,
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
