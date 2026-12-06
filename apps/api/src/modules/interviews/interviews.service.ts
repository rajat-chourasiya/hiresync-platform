import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  UnauthorizedException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { ScheduleInterviewDto, VALID_TOOLS } from './dto/schedule-interview.dto';
import * as crypto from 'crypto';
import { EmailService } from '../email/email.service';
import { RescheduleInterviewDto } from './dto/reschedule-interview.dto';
import { CancelInterviewDto } from './dto/cancel-interview.dto';
import { deriveInterviewStatus, expectedFeedbackCount, InterviewLike, syncInterviewLifecycle } from '../../common/helpers/interview-status';
import { BLOCKED_APPLICATION_STATUSES } from '../rounds/constants/round-types';

@Injectable()
export class InterviewsService {
  private readonly logger = new Logger(InterviewsService.name);

  constructor(private prisma: PrismaService, private emailService: EmailService) {}

async schedule(orgId: string, dto: ScheduleInterviewDto) {
  if (!dto.applicationIds || dto.applicationIds.length === 0) {
    throw new BadRequestException('applicationIds must not be empty');
  }

  const applications = await this.prisma.application.findMany({
    where: { id: { in: dto.applicationIds }, orgId },
    include: { candidate: true },
  });
  if (applications.length !== dto.applicationIds.length) {
    throw new NotFoundException('One or more applications not found');
  }

  const jobId = applications[0].jobId;
  if (applications.some((a) => a.jobId !== jobId)) {
    throw new BadRequestException('All applications must belong to the same job');
  }

  const job = await this.prisma.job.findFirst({ where: { id: jobId, orgId } });
  if (!job) throw new NotFoundException('Job not found');

  const roundCount = await this.prisma.roundTemplate.count({
    where: { jobId: job.id, orgId },
  });
  const hasRounds = roundCount > 0;

  let template: Awaited<ReturnType<typeof this.prisma.roundTemplate.findFirst>> = null;
  let interviewType = dto.interviewType ?? 'single_candidate';
  let interviewerIds = dto.interviewerIds ?? [];

  if (hasRounds) {
    if (!dto.roundTemplateId) {
      throw new BadRequestException('roundTemplateId is required for jobs with defined rounds');
    }

    template = await this.prisma.roundTemplate.findFirst({
      where: { id: dto.roundTemplateId, orgId },
    });
    if (!template) throw new NotFoundException('RoundTemplate not found');
    if (template.jobId !== job.id) {
      throw new BadRequestException('Applications do not belong to the round template job');
    }
    if (template.isAiOnly) {
      throw new BadRequestException('AI-only rounds cannot be scheduled as live interviews');
    }

    const derivedType =
      template.candidateMode === 'group' ? 'group_discussion' : 'single_candidate';
    if (dto.interviewType && dto.interviewType !== derivedType) {
      throw new BadRequestException(
        `interviewType "${dto.interviewType}" disagrees with template candidateMode "${template.candidateMode}"`,
      );
    }
    interviewType = derivedType;

    if (template.candidateMode === 'single' && applications.length !== 1) {
      throw new BadRequestException('single_candidate interviews must have exactly one candidate');
    }
    if (template.candidateMode === 'group') {
      const min = template.minGroupSize ?? 2;
      const max = template.maxGroupSize ?? Number.MAX_SAFE_INTEGER;
      if (applications.length < min || applications.length > max) {
        throw new BadRequestException(
          `Group round requires between ${min} and ${max} candidates (received ${applications.length})`,
        );
      }
    }

    // Per-application & CandidateRound eligibility checks
    const candidateRounds = await this.prisma.candidateRound.findMany({
      where: {
        orgId,
        roundTemplateId: template.id,
        applicationId: { in: dto.applicationIds },
      },
    });
    const roundByApp = new Map(candidateRounds.map((cr) => [cr.applicationId, cr]));
    const failures: string[] = [];

    for (const app of applications) {
      if ((BLOCKED_APPLICATION_STATUSES as readonly string[]).includes(app.status)) {
        failures.push(`${app.candidate.name} (${app.id}): application is ${app.status}`);
        continue;
      }
      const cr = roundByApp.get(app.id);
      if (!cr) {
        failures.push(`${app.candidate.name} (${app.id}): no CandidateRound for this round`);
      } else if (cr.status !== 'unlocked') {
        failures.push(`${app.candidate.name} (${app.id}): round status is "${cr.status}", expected "unlocked"`);
      } else if (cr.interviewId) {
        failures.push(`${app.candidate.name} (${app.id}): round is already linked to an interview`);
      }
    }

    if (failures.length > 0) {
      throw new BadRequestException(`Cannot schedule interview: ${failures.join('; ')}`);
    }

    if (interviewerIds.length === 0) {
      interviewerIds = template.assignedInterviewerIds ?? [];
    }
  } else {
    // Legacy job without rounds
    if (!dto.interviewType) {
      throw new BadRequestException('interviewType is required');
    }
    if (interviewType === 'single_candidate' && dto.applicationIds.length !== 1) {
      throw new BadRequestException('single_candidate interviews must have exactly one candidate');
    }
    if (interviewType === 'group_discussion' && dto.applicationIds.length < 2) {
      throw new BadRequestException('group_discussion requires at least 2 candidates');
    }

    const notShortlisted = applications.filter((a) => a.status !== 'shortlisted');
    if (notShortlisted.length > 0) {
      throw new BadRequestException(
        `Cannot schedule interview: candidates must be shortlisted first (found status: ${notShortlisted.map((a) => a.status).join(', ')})`,
      );
    }
  }

  if (interviewerIds.length === 0) {
    throw new BadRequestException('At least one interviewerId is required');
  }

  const templateTools = Array.isArray((template?.config as any)?.tools)
    ? ((template?.config as any).tools as string[])
    : undefined;
  const tools = dto.enabledTools?.length
    ? dto.enabledTools
    : templateTools?.length
      ? templateTools
      : ['chat', 'video'];
  const invalidTools = tools.filter((t) => !VALID_TOOLS.includes(t));
  if (invalidTools.length > 0) {
    throw new BadRequestException(`Invalid tools: ${invalidTools.join(', ')}`);
  }

  const start = new Date(dto.scheduledStart);
  const end = new Date(dto.scheduledEnd);
  if (start <= new Date()) throw new BadRequestException('Interview cannot be scheduled in the past');
  if (end <= start) throw new BadRequestException('scheduledEnd must be after scheduledStart');

  const orgInterviewers = await this.prisma.user.findMany({
    where: { id: { in: interviewerIds }, orgId },
  });
  if (orgInterviewers.length !== interviewerIds.length) {
    throw new BadRequestException('One or more interviewers do not belong to this organization');
  }

  const candidateIds = applications.map((a) => a.candidateId);

  const interviewerConflicts = await this.prisma.interview.findMany({
    where: {
      orgId,
      interviewerIds: { hasSome: interviewerIds },
      status: { notIn: ['cancelled'] },
      scheduledStart: { lt: end },
      scheduledEnd: { gt: start },
    },
  });
  if (interviewerConflicts.length > 0) {
    throw new ConflictException('One or more interviewers have a scheduling conflict');
  }

  const candidateConflicts = await this.prisma.interview.findMany({
    where: {
      orgId,
      candidateIds: { hasSome: candidateIds },
      status: { notIn: ['cancelled'] },
      scheduledStart: { lt: end },
      scheduledEnd: { gt: start },
    },
  });
  if (candidateConflicts.length > 0) {
    throw new ConflictException('One or more candidates already have an overlapping interview');
  }

  const roomId = crypto.randomBytes(8).toString('hex');

  const interview = await this.prisma.$transaction(async (tx) => {
    const created = await tx.interview.create({
      data: {
        orgId,
        jobId: job.id,
        roundTemplateId: template?.id ?? null,
        interviewType,
        roundType: template?.roundType ?? dto.roundType ?? 'technical_interview',
        candidateIds,
        interviewerIds,
        enabledTools: tools,
        scheduledStart: start,
        scheduledEnd: end,
        roomId,
        status: 'scheduled',
      },
    });

    if (template) {
      const updated = await tx.candidateRound.updateMany({
        where: {
          orgId,
          roundTemplateId: template.id,
          applicationId: { in: dto.applicationIds },
          status: 'unlocked',
          interviewId: null,
        },
        data: {
          status: 'in_progress',
          interviewId: created.id,
          startedAt: new Date(),
          updatedBy: 'system',
        },
      });
      if (updated.count !== dto.applicationIds.length) {
        throw new ConflictException(
          'One or more candidate rounds were already scheduled or modified concurrently',
        );
      }
    } else {
      await tx.application.updateMany({
        where: { id: { in: dto.applicationIds }, orgId },
        data: { status: 'interview_scheduled' },
      });
    }

    return created;
  });

  // Best-effort notifications after commit
  try {
    const uniqueApplications = Array.from(new Map(applications.map((a) => [a.candidateId, a])).values());
    for (const application of uniqueApplications) {
      const magicLink = await this.generateCandidateMagicLink(interview.id, application.candidateId);
      await this.emailService.sendCandidateInterviewInvite(
        application.candidate.email,
        application.candidate.name,
        job.title,
        start,
        magicLink,
        application.candidate.timezone,
      );
    }

    for (const interviewer of orgInterviewers) {
      const magicLink = await this.generateInterviewerMagicLink(interview.id, interviewer.id);
      const questionsLink = await this.generateQuestionsReviewLink(
        interview.id,
        interviewer.id,
        uniqueApplications[0].candidateId,
      );
      const candidateNames = uniqueApplications.map((a) => a.candidate.name).join(', ');
      await this.emailService.sendInterviewerAssignment(
        interviewer.email,
        interviewer.name ?? interviewer.email,
        job.title,
        candidateNames,
        start,
        magicLink,
        questionsLink,
        interviewer.timezone,
      );
    }
  } catch (err) {
    this.logger.warn(
      `Post-schedule notification failed for interview ${interview.id}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return interview;
}


  async updateTools(orgId: string, interviewId: string, tools: string[]) {
  const invalidTools = tools.filter((t) => !VALID_TOOLS.includes(t));
  if (invalidTools.length > 0) throw new BadRequestException(`Invalid tools: ${invalidTools.join(', ')}`);

  const interview = await this.prisma.interview.findFirst({ where: { id: interviewId, orgId } });
  if (!interview) throw new NotFoundException('Interview not found');

  await this.prisma.interview.updateMany({
    where: { id: interviewId, orgId },
    data: { enabledTools: tools },
  });
  return this.prisma.interview.findFirst({ where: { id: interviewId, orgId } });
}


async findAll(orgId: string, userId: string, role: string) {
  const where = role === 'interviewer'
    ? { orgId, interviewerIds: { has: userId } }
    : { orgId };
  const interviews = await this.prisma.interview.findMany({ where, orderBy: { scheduledStart: 'asc' } });
  return this.withLiveStatus(interviews);
}

async findOneWithStatus(orgId: string, id: string) {
  const interview = await this.prisma.interview.findFirst({ where: { id, orgId } });
  if (!interview) return null;
  const [withStatus] = await this.withLiveStatus([interview]);
  return withStatus;
}


private async withLiveStatus<T extends InterviewLike & { id: string }>(
  interviews: T[],
) {
  if (interviews.length === 0) return [];

  const counts = await this.prisma.feedback.groupBy({
    by: ['interviewId'],
    where: {
      interviewId: { in: interviews.map((i) => i.id) },
    },
    _count: { _all: true },
  });

  const countMap = new Map(
    counts.map((c) => [c.interviewId, c._count._all]),
  );

  const result: Array<
    T & {
      status: string;
      feedbackProgress: {
        submitted: number;
        expected: number;
      };
    }
  > = [];

  for (const i of interviews) {
    const submitted = countMap.get(i.id) ?? 0;
    let status = i.status;

    if (i.status !== 'cancelled' && i.status !== 'completed') {
      const next = deriveInterviewStatus(i, submitted);

      if (next !== i.status) {
        await syncInterviewLifecycle(this.prisma, i.id);
        status = next;
      }
    }

    result.push({
      ...i,
      status,
      feedbackProgress: {
        submitted,
        expected: expectedFeedbackCount(i),
      },
    });
  }

  return result;
}



async syncAllStatuses(orgId: string) {
  const interviews = await this.prisma.interview.findMany({ where: { orgId }, select: { id: true } });
  let updated = 0;
  for (const { id } of interviews) {
    const r = await syncInterviewLifecycle(this.prisma, id);
    if (r?.changed) updated++;
  }
  return { checked: interviews.length, updated };
}

  async findOne(orgId: string, id: string) {
    return this.prisma.interview.findFirst({ where: { id, orgId } });
  }

  // interview join magic link generation

  async findOneUnscoped(id: string) {
  return this.prisma.interview.findUnique({ where: { id } });
}

  private hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

private signToken(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

async generateCandidateMagicLink(interviewId: string, candidateId: string) {
  const secret = process.env.INTERVIEW_TOKEN_SECRET as string;
  const expiresAt = new Date(Date.now() + Number(process.env.INTERVIEW_TOKEN_EXPIRY_HOURS) * 60 * 60 * 1000);

  const payload = `${interviewId}:${candidateId}:${expiresAt.getTime()}`;
  const rawToken = this.signToken(payload, secret);
  const tokenHash = this.hashToken(rawToken);

  await this.prisma.interviewAccessToken.create({
    data: { interviewId, candidateId, tokenHash, expiresAt },
  });

  return `${process.env.APP_URL}/interview/join/candidate?token=${rawToken}&interviewId=${interviewId}&candidateId=${candidateId}&expires=${expiresAt.getTime()}`;
}

async verifyCandidateMagicLink(interviewId: string, candidateId: string, rawToken: string, expiresParam: string) {
  const secret = process.env.INTERVIEW_TOKEN_SECRET as string;
  const expiresAt = Number(expiresParam);

  const expectedPayload = `${interviewId}:${candidateId}:${expiresAt}`;
  const expectedToken = this.signToken(expectedPayload, secret);

  if (expectedToken !== rawToken) {
    throw new UnauthorizedException('Invalid interview link');
  }
  if (Date.now() > expiresAt) {
    throw new UnauthorizedException('Interview link has expired');
  }

  const tokenHash = this.hashToken(rawToken);
  const accessToken = await this.prisma.interviewAccessToken.findUnique({ where: { tokenHash } });

  if (!accessToken || accessToken.revokedAt) {
    throw new UnauthorizedException('Interview link is invalid or has been revoked');
  }

  return { interviewId, candidateId };
}

async generateInterviewerMagicLink(interviewId: string, interviewerId: string) {
  const secret = process.env.INTERVIEW_TOKEN_SECRET as string;
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24hr, candidate se kam

  const payload = `staff:${interviewId}:${interviewerId}:${expiresAt.getTime()}`;
  const rawToken = this.signToken(payload, secret);

  return `${process.env.APP_URL}/interview/join/staff?token=${rawToken}&interviewId=${interviewId}&interviewerId=${interviewerId}&expires=${expiresAt.getTime()}`;
}

async verifyInterviewerMagicLink(interviewId: string, interviewerId: string, rawToken: string, expiresParam: string) {
  const secret = process.env.INTERVIEW_TOKEN_SECRET as string;
  const expiresAt = Number(expiresParam);

  const expectedPayload = `staff:${interviewId}:${interviewerId}:${expiresAt}`;
  const expectedToken = this.signToken(expectedPayload, secret);

  if (expectedToken !== rawToken) {
    throw new UnauthorizedException('Invalid interview link');
  }
  if (Date.now() > expiresAt) {
    throw new UnauthorizedException('Interview link has expired');
  }

  const interview = await this.prisma.interview.findUnique({ where: { id: interviewId } });
  if (!interview || !interview.interviewerIds.includes(interviewerId)) {
    throw new UnauthorizedException('Interviewer is not assigned to this interview');
  }

  return { interviewId, interviewerId };
}

async generateQuestionsReviewLink(interviewId: string, interviewerId: string, candidateId: string) {
  const secret = process.env.INTERVIEW_TOKEN_SECRET as string;
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const payload = `staff:${interviewId}:${interviewerId}:${expiresAt.getTime()}`;
  const rawToken = this.signToken(payload, secret);

  return `${process.env.APP_URL}/interview/questions/review?token=${rawToken}&interviewId=${interviewId}&interviewerId=${interviewerId}&candidateId=${candidateId}&expires=${expiresAt.getTime()}`;
}

async reschedule(orgId: string, interviewId: string, dto: RescheduleInterviewDto) {
  const interview = await this.prisma.interview.findFirst({ where: { id: interviewId, orgId } });
  if (!interview) throw new NotFoundException('Interview not found');
  if (interview.status === 'completed' || interview.status === 'cancelled') {
    throw new BadRequestException(`Cannot reschedule an interview with status "${interview.status}"`);
  }

  const newStart = new Date(dto.newScheduledStart);
  const newEnd = new Date(dto.newScheduledEnd);
  if (newEnd <= newStart) throw new BadRequestException('newScheduledEnd must be after newScheduledStart');

 
  const conflicts = await this.prisma.interview.findMany({
    where: {
      orgId,
      id: { not: interviewId },
      interviewerIds: { hasSome: interview.interviewerIds },
      status: { notIn: ['cancelled'] },
      scheduledStart: { lt: newEnd },
      scheduledEnd: { gt: newStart },
    },
  });
  if (conflicts.length > 0) throw new ConflictException('One or more interviewers have a conflict at the new time');


  await this.prisma.interviewAccessToken.updateMany({
    where: { interviewId, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  await this.prisma.interview.updateMany({
    where: { id: interviewId, orgId },
    data: { scheduledStart: newStart, scheduledEnd: newEnd, status: 'scheduled' },
  });
  const updated = await this.prisma.interview.findFirst({ where: { id: interviewId, orgId } });

  await syncInterviewLifecycle(this.prisma, interviewId);

  const job = await this.prisma.job.findFirst({ where: { id: interview.jobId, orgId } });
  const candidates = await this.prisma.candidateProfile.findMany({ where: { id: { in: interview.candidateIds }, orgId } });
  const interviewers = await this.prisma.user.findMany({ where: { id: { in: interview.interviewerIds }, orgId } });

  for (const candidate of candidates) {
  const magicLink = await this.generateCandidateMagicLink(interviewId, candidate.id);
  await this.emailService.sendCandidateReschedule(candidate.email, candidate.name, job?.title ?? '', newStart, magicLink, candidate.timezone);
}
for (const interviewer of interviewers) {
  const magicLink = await this.generateInterviewerMagicLink(interviewId, interviewer.id);
  const questionsLink = await this.generateQuestionsReviewLink(interviewId, interviewer.id, interview.candidateIds[0]);
  const candidateNames = candidates.map((c) => c.name).join(', ');
  await this.emailService.sendInterviewerReschedule(
    interviewer.email, interviewer.name ?? interviewer.email, job?.title ?? '', candidateNames, newStart, magicLink, questionsLink, interviewer.timezone,
  );
  }

  return updated;
}

async cancel(orgId: string, interviewId: string, dto: CancelInterviewDto) {
  const interview = await this.prisma.interview.findFirst({ where: { id: interviewId, orgId } });
  if (!interview) throw new NotFoundException('Interview not found');
  if (interview.status === 'completed' || interview.status === 'cancelled') {
    throw new BadRequestException(`Interview is already "${interview.status}"`);
  }

  await this.prisma.interviewAccessToken.updateMany({
    where: { interviewId, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  await this.prisma.interview.updateMany({
    where: { id: interviewId, orgId },
    data: { status: 'cancelled' },
  });

  if (interview.roundTemplateId) {
    await this.prisma.candidateRound.updateMany({
      where: {
        orgId,
        interviewId,
        status: 'in_progress',
      },
      data: {
        status: 'unlocked',
        interviewId: null,
        statusReason: dto.reason ?? 'interview_cancelled',
      },
    });
  }

  const updated = await this.prisma.interview.findFirst({ where: { id: interviewId, orgId } });

  await syncInterviewLifecycle(this.prisma, interviewId);

  const job = await this.prisma.job.findFirst({ where: { id: interview.jobId, orgId } });
  const candidates = await this.prisma.candidateProfile.findMany({ where: { id: { in: interview.candidateIds }, orgId } });
  const interviewers = await this.prisma.user.findMany({ where: { id: { in: interview.interviewerIds }, orgId } });

  for (const candidate of candidates) {
    await this.emailService.sendInterviewCancellation(candidate.email, candidate.name, job?.title ?? '', dto.reason);
  }
  for (const interviewer of interviewers) {
    await this.emailService.sendInterviewCancellation(interviewer.email, interviewer.name ?? interviewer.email, job?.title ?? '', dto.reason);
  }

  return updated;
}
  
}