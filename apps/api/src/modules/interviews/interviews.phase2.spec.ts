import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { EmailService } from '../email/email.service';
import { InterviewsService } from './interviews.service';
import { RoundProgressionService } from '../rounds/round-progression.service';
import { syncInterviewLifecycle } from '../../common/helpers/interview-status';

function createMockPrisma() {
  const tx: any = {
    interview: { create: jest.fn() },
    candidateRound: { updateMany: jest.fn(), findFirst: jest.fn() },
    application: { updateMany: jest.fn(), findFirst: jest.fn() },
    roundTemplate: { findFirst: jest.fn() },
  };
  return {
    ...tx,
    application: { findMany: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() },
    job: { findFirst: jest.fn() },
    roundTemplate: { count: jest.fn(), findFirst: jest.fn() },
    candidateRound: { findMany: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() },
    user: { findMany: jest.fn() },
    interview: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
    interviewAccessToken: { create: jest.fn(), updateMany: jest.fn() },
    feedback: { count: jest.fn(), findMany: jest.fn() },
    $transaction: jest.fn(async (cb: (client: any) => Promise<any>) => cb(tx)),
    _tx: tx,
  };
}

describe('Phase 2: Single-Candidate Human Interview', () => {
  let prisma: ReturnType<typeof createMockPrisma>;
  let emailService: any;
  let interviewsService: InterviewsService;
  let progressionService: RoundProgressionService;

  const futureStart = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const futureEnd = new Date(Date.now() + 25 * 60 * 60 * 1000).toISOString();

  beforeEach(() => {
    process.env.INTERVIEW_TOKEN_SECRET = 'test-token-secret';
    process.env.INTERVIEW_TOKEN_EXPIRY_HOURS = '24';
    process.env.APP_URL = 'http://localhost:3000';

    prisma = createMockPrisma();
    emailService = {
      sendCandidateInterviewInvite: jest.fn().mockResolvedValue(undefined),
      sendInterviewerAssignment: jest.fn().mockResolvedValue(undefined),
      sendInterviewCancellation: jest.fn().mockResolvedValue(undefined),
    };
    interviewsService = new InterviewsService(
      prisma as unknown as PrismaService,
      emailService as unknown as EmailService,
    );
    progressionService = new RoundProgressionService(prisma as unknown as PrismaService);
  });

  it('requires roundTemplateId when job has defined rounds', async () => {
    prisma.application.findMany.mockResolvedValue([
      { id: 'app-1', orgId: 'org-a', jobId: 'job-1', candidateId: 'cand-1', status: 'applied', candidate: { name: 'Asha' } },
    ]);
    prisma.job.findFirst.mockResolvedValue({ id: 'job-1', orgId: 'org-a', title: 'BE' });
    prisma.roundTemplate.count.mockResolvedValue(2);

    await expect(
      interviewsService.schedule('org-a', {
        applicationIds: ['app-1'],
        interviewType: 'single_candidate',
        interviewerIds: ['int-1'],
        scheduledStart: futureStart,
        scheduledEnd: futureEnd,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects scheduling an AI-only round template', async () => {
    prisma.application.findMany.mockResolvedValue([
      { id: 'app-1', orgId: 'org-a', jobId: 'job-1', candidateId: 'cand-1', status: 'applied', candidate: { name: 'Asha' } },
    ]);
    prisma.job.findFirst.mockResolvedValue({ id: 'job-1', orgId: 'org-a', title: 'BE' });
    prisma.roundTemplate.count.mockResolvedValue(1);
    prisma.roundTemplate.findFirst.mockResolvedValue({
      id: 'rt-1',
      orgId: 'org-a',
      jobId: 'job-1',
      isAiOnly: true,
      candidateMode: 'single',
    });

    await expect(
      interviewsService.schedule('org-a', {
        applicationIds: ['app-1'],
        roundTemplateId: 'rt-1',
        scheduledStart: futureStart,
        scheduledEnd: futureEnd,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects candidate scheduling when CandidateRound is locked', async () => {
    prisma.application.findMany.mockResolvedValue([
      { id: 'app-1', orgId: 'org-a', jobId: 'job-1', candidateId: 'cand-1', status: 'applied', candidate: { name: 'Asha' } },
    ]);
    prisma.job.findFirst.mockResolvedValue({ id: 'job-1', orgId: 'org-a', title: 'BE' });
    prisma.roundTemplate.count.mockResolvedValue(2);
    prisma.roundTemplate.findFirst.mockResolvedValue({
      id: 'rt-2',
      orgId: 'org-a',
      jobId: 'job-1',
      isAiOnly: false,
      candidateMode: 'single',
      roundType: 'technical_interview',
      assignedInterviewerIds: ['int-1'],
    });
    prisma.candidateRound.findMany.mockResolvedValue([
      { id: 'cr-2', applicationId: 'app-1', status: 'locked', interviewId: null },
    ]);

    await expect(
      interviewsService.schedule('org-a', {
        applicationIds: ['app-1'],
        roundTemplateId: 'rt-2',
        scheduledStart: futureStart,
        scheduledEnd: futureEnd,
      }),
    ).rejects.toThrow(/expected "unlocked"/);
  });

  it('rejects candidate time overlap with 409 ConflictException', async () => {
    prisma.application.findMany.mockResolvedValue([
      { id: 'app-1', orgId: 'org-a', jobId: 'job-1', candidateId: 'cand-1', status: 'applied', candidate: { name: 'Asha' } },
    ]);
    prisma.job.findFirst.mockResolvedValue({ id: 'job-1', orgId: 'org-a', title: 'BE' });
    prisma.roundTemplate.count.mockResolvedValue(1);
    prisma.roundTemplate.findFirst.mockResolvedValue({
      id: 'rt-1',
      orgId: 'org-a',
      jobId: 'job-1',
      isAiOnly: false,
      candidateMode: 'single',
      roundType: 'technical_interview',
      assignedInterviewerIds: ['int-1'],
    });
    prisma.candidateRound.findMany.mockResolvedValue([
      { id: 'cr-1', applicationId: 'app-1', status: 'unlocked', interviewId: null },
    ]);
    prisma.user.findMany.mockResolvedValue([
      { id: 'int-1', orgId: 'org-a', email: 'i@org.com', name: 'Int', timezone: 'Asia/Kolkata' },
    ]);
    prisma.interview.findMany
      .mockResolvedValueOnce([]) // interviewer conflicts
      .mockResolvedValueOnce([{ id: 'existing-int' }]); // candidate conflicts

    await expect(
      interviewsService.schedule('org-a', {
        applicationIds: ['app-1'],
        roundTemplateId: 'rt-1',
        scheduledStart: futureStart,
        scheduledEnd: futureEnd,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('schedules round-linked interview in transaction, links CandidateRound, and leaves Application.status untouched', async () => {
    prisma.application.findMany.mockResolvedValue([
      {
        id: 'app-1',
        orgId: 'org-a',
        jobId: 'job-1',
        candidateId: 'cand-1',
        status: 'applied',
        candidate: { id: 'cand-1', name: 'Asha', email: 'a@test.com', timezone: 'Asia/Kolkata' },
      },
    ]);
    prisma.job.findFirst.mockResolvedValue({ id: 'job-1', orgId: 'org-a', title: 'BE' });
    prisma.roundTemplate.count.mockResolvedValue(1);
    prisma.roundTemplate.findFirst.mockResolvedValue({
      id: 'rt-1',
      orgId: 'org-a',
      jobId: 'job-1',
      isAiOnly: false,
      candidateMode: 'single',
      roundType: 'technical_interview',
      assignedInterviewerIds: ['int-1'],
    });
    prisma.candidateRound.findMany.mockResolvedValue([
      { id: 'cr-1', applicationId: 'app-1', status: 'unlocked', interviewId: null },
    ]);
    prisma.user.findMany.mockResolvedValue([
      { id: 'int-1', orgId: 'org-a', email: 'i@org.com', name: 'Int', timezone: 'Asia/Kolkata' },
    ]);
    prisma.interview.findMany.mockResolvedValue([]);
    prisma._tx.interview.create.mockResolvedValue({
      id: 'int-new',
      orgId: 'org-a',
      roundTemplateId: 'rt-1',
      interviewType: 'single_candidate',
    });
    prisma._tx.candidateRound.updateMany.mockResolvedValue({ count: 1 });

    const created = await interviewsService.schedule('org-a', {
      applicationIds: ['app-1'],
      roundTemplateId: 'rt-1',
      scheduledStart: futureStart,
      scheduledEnd: futureEnd,
    });

    expect(created.id).toBe('int-new');
    expect(prisma._tx.candidateRound.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          orgId: 'org-a',
          roundTemplateId: 'rt-1',
          status: 'unlocked',
          interviewId: null,
        }),
        data: expect.objectContaining({
          status: 'in_progress',
          interviewId: 'int-new',
        }),
      }),
    );
    expect(prisma._tx.application.updateMany).not.toHaveBeenCalled();
  });

  it('cancel() unlocks linked CandidateRound and clears interviewId', async () => {
    prisma.interview.findFirst
      .mockResolvedValueOnce({
        id: 'int-1',
        orgId: 'org-a',
        jobId: 'job-1',
        roundTemplateId: 'rt-1',
        status: 'scheduled',
        candidateIds: [],
        interviewerIds: [],
      })
      .mockResolvedValueOnce({ id: 'int-1', status: 'cancelled' });
    prisma.interview.findUnique.mockResolvedValue({
      id: 'int-1',
      orgId: 'org-a',
      jobId: 'job-1',
      roundTemplateId: 'rt-1',
      status: 'cancelled',
      candidateIds: [],
      interviewerIds: [],
      scheduledStart: new Date(),
      scheduledEnd: new Date(),
    });
    prisma.feedback.count.mockResolvedValue(0);
    prisma.job.findFirst.mockResolvedValue({ title: 'BE' });
    prisma.candidateProfile = { findMany: jest.fn().mockResolvedValue([]) };
    prisma.user.findMany.mockResolvedValue([]);

    await interviewsService.cancel('org-a', 'int-1', { reason: 'panel unavailable' });

    expect(prisma.candidateRound.updateMany).toHaveBeenCalledWith({
      where: { orgId: 'org-a', interviewId: 'int-1', status: 'in_progress' },
      data: {
        status: 'unlocked',
        interviewId: null,
        statusReason: 'panel unavailable',
      },
    });
  });

  it('syncInterviewLifecycle does NOT mirror Application.status when roundTemplateId is set', async () => {
    prisma.interview.findUnique.mockResolvedValue({
      id: 'int-1',
      orgId: 'org-a',
      jobId: 'job-1',
      roundTemplateId: 'rt-1',
      status: 'scheduled',
      scheduledStart: new Date(Date.now() - 1000),
      scheduledEnd: new Date(Date.now() + 60000),
      interviewerIds: ['int-1'],
      candidateIds: ['cand-1'],
    });
    prisma.feedback.count.mockResolvedValue(0);

    await syncInterviewLifecycle(prisma as any, 'int-1');

    expect(prisma.interview.updateMany).toHaveBeenCalledWith({
      where: { id: 'int-1', orgId: 'org-a' },
      data: { status: 'in_progress' },
    });
    expect(prisma.application.updateMany).not.toHaveBeenCalled();
  });

  it('tryAutoEvaluateFromInterview sets split_decision on ALL_MUST_APPROVE when panel disagrees, then resolveSplitDecision applies outcome', async () => {
    prisma.candidateRound.findFirst.mockResolvedValueOnce({
      id: 'cr-1',
      orgId: 'org-a',
      applicationId: 'app-1',
      status: 'in_progress',
      roundTemplate: {
        jobId: 'job-1',
        roundNumber: 1,
        isShortlistGate: true,
        approvalRule: 'ALL_MUST_APPROVE',
        onFail: 'reject',
      },
    });
    prisma.feedback.findMany.mockResolvedValue([
      { interviewerId: 'u-1', recommendation: 'hire' },
      { interviewerId: 'u-2', recommendation: 'no_hire' },
    ]);
    prisma._tx.candidateRound.updateMany.mockResolvedValue({ count: 1 });
    prisma._tx.candidateRound.findFirst.mockResolvedValue({
      id: 'cr-1',
      orgId: 'org-a',
      applicationId: 'app-1',
      status: 'split_decision',
    });

    const evalRes = await progressionService.tryAutoEvaluateFromInterview(
      'org-a',
      { id: 'int-1', interviewerIds: ['u-1', 'u-2'] },
      'cand-1',
    );
    expect(evalRes?.status).toBe('split_decision');
    expect(prisma._tx.application.updateMany).not.toHaveBeenCalled();

    // Now recruiter resolves split_decision -> passed
    prisma.candidateRound.findFirst.mockResolvedValueOnce({
      id: 'cr-1',
      orgId: 'org-a',
      applicationId: 'app-1',
      status: 'split_decision',
      roundTemplate: {
        jobId: 'job-1',
        roundNumber: 1,
        isShortlistGate: true,
        onFail: 'reject',
      },
    });
    prisma._tx.candidateRound.findFirst
      .mockResolvedValueOnce({ id: 'cr-1', orgId: 'org-a', applicationId: 'app-1', status: 'passed' }) // fresh after resolve
      .mockResolvedValueOnce({ id: 'cr-1', orgId: 'org-a', status: 'passed' }) // checkShortlistGate
      .mockResolvedValueOnce(null); // no round 2
    prisma._tx.application.findFirst.mockResolvedValue({ id: 'app-1', orgId: 'org-a', jobId: 'job-1' });
    prisma._tx.roundTemplate.findFirst.mockResolvedValue(null);

    const resolved = await progressionService.resolveSplitDecision(
      'org-a',
      'cr-1',
      'passed',
      'Strong system design',
      'rec-1',
    );
    expect(resolved.status).toBe('passed');
    expect(prisma._tx.application.updateMany).toHaveBeenCalledWith({
      where: { id: 'app-1', orgId: 'org-a' },
      data: { status: 'shortlisted' },
    });
  });
});
