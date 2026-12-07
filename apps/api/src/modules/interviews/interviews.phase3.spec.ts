import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { EmailService } from '../email/email.service';
import { InterviewsService } from './interviews.service';
import { RoundsService } from '../rounds/rounds.service';
import { RoundProgressionService } from '../rounds/round-progression.service';
import { expectedFeedbackCount } from '../../common/helpers/interview-status';

function createMockPrisma() {
  const tx: any = {
    interview: { create: jest.fn(), updateMany: jest.fn(), findFirst: jest.fn() },
    candidateRound: { updateMany: jest.fn(), findFirst: jest.fn() },
    application: { updateMany: jest.fn(), findFirst: jest.fn() },
    roundTemplate: { findFirst: jest.fn() },
    interviewAccessToken: { updateMany: jest.fn() },
    auditLog: { create: jest.fn() },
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
    interviewRoom: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
    interviewAccessToken: { create: jest.fn(), updateMany: jest.fn() },
    feedback: { count: jest.fn(), findMany: jest.fn(), groupBy: jest.fn() },
    $transaction: jest.fn(async (cb: (client: any) => Promise<any>) => cb(tx)),
    _tx: tx,
  };
}

describe('Phase 3: Group (Multi-Candidate) Interview', () => {
  let prisma: ReturnType<typeof createMockPrisma>;
  let emailService: any;
  let roundsService: RoundsService;
  let progressionService: RoundProgressionService;
  let interviewsService: InterviewsService;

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
    roundsService = new RoundsService(prisma as unknown as PrismaService);
    progressionService = new RoundProgressionService(prisma as unknown as PrismaService);
    interviewsService = new InterviewsService(
      prisma as unknown as PrismaService,
      emailService as unknown as EmailService,
      progressionService,
    );
  });

  it('getRoundPool() returns unlocked unscheduled candidates for the org', async () => {
    prisma.roundTemplate.findFirst.mockResolvedValue({ id: 'rt-1', orgId: 'org-a', jobId: 'job-1' });
    prisma.candidateRound.findMany.mockResolvedValue([
      {
        id: 'cr-1',
        applicationId: 'app-1',
        candidateId: 'cand-1',
        candidateProfile: { id: 'cand-1', name: 'Asha' },
        application: {
          id: 'app-1',
          createdAt: new Date('2026-12-01T10:00:00Z'),
          aiResumeAnalysis: { tier: 'A', matchScore: 88 },
        },
      },
    ]);

    const pool = await roundsService.getRoundPool('org-a', 'job-1', 'rt-1');

    expect(prisma.candidateRound.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orgId: 'org-a', roundTemplateId: 'rt-1', status: 'unlocked', interviewId: null },
      }),
    );
    expect(pool).toHaveLength(1);
    expect(pool[0]).toMatchObject({ name: 'Asha', tier: 'A', matchScore: 88 });
  });

  it('rejects group scheduling below minGroupSize or above maxGroupSize', async () => {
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
      candidateMode: 'group',
      minGroupSize: 2,
      maxGroupSize: 4,
    });

    await expect(
      interviewsService.schedule('org-a', {
        applicationIds: ['app-1'],
        roundTemplateId: 'rt-1',
        scheduledStart: futureStart,
        scheduledEnd: futureEnd,
      }),
    ).rejects.toThrow(/between 2 and 4/);
  });

  it('updateGroupCandidates() blocks removing below minGroupSize', async () => {
    prisma.interview.findFirst.mockResolvedValue({
      id: 'int-1',
      orgId: 'org-a',
      jobId: 'job-1',
      roundTemplateId: 'rt-1',
      interviewType: 'group_discussion',
      status: 'scheduled',
      scheduledStart: new Date(Date.now() + 60 * 60 * 1000),
      candidateIds: ['cand-1', 'cand-2'],
    });
    prisma.roundTemplate.findFirst.mockResolvedValue({
      id: 'rt-1',
      orgId: 'org-a',
      minGroupSize: 2,
      maxGroupSize: 5,
    });
    prisma.application.findMany.mockResolvedValue([
      { id: 'app-1', candidateId: 'cand-1', candidate: { name: 'Asha' } },
    ]);

    await expect(
      interviewsService.updateGroupCandidates('org-a', 'int-1', { remove: ['app-1'] }),
    ).rejects.toThrow(BadRequestException);
  });

  it('findOneWithStatus() computes attendance { joined, notJoined } after scheduledEnd', async () => {
    prisma.interview.findFirst.mockResolvedValue({
      id: 'int-1',
      orgId: 'org-a',
      status: 'awaiting_feedback',
      scheduledStart: new Date(Date.now() - 7200000),
      scheduledEnd: new Date(Date.now() - 3600000),
      candidateIds: ['cand-1', 'cand-2'],
      interviewerIds: ['u-1'],
      absentCandidateIds: [],
    });
    prisma.feedback.groupBy.mockResolvedValue([]);
    prisma.interviewRoom.findUnique.mockResolvedValue({
      participants: ['u-1', 'cand-1'],
    });

    const detail: any = await interviewsService.findOneWithStatus('org-a', 'int-1');
    expect(detail.attendance).toEqual({
      joined: ['cand-1'],
      notJoined: ['cand-2'],
    });
  });

  it('expectedFeedbackCount() excludes absentCandidateIds', () => {
    expect(
      expectedFeedbackCount({
        interviewerIds: ['u-1', 'u-2'],
        candidateIds: ['cand-1', 'cand-2', 'cand-3'],
        absentCandidateIds: ['cand-2'],
      }),
    ).toBe(4);
  });

  it('markNoShow(fail) adds candidate to absentCandidateIds, fails round, applies onFail, and writes AuditLog', async () => {
    prisma.interview.findFirst.mockResolvedValue({
      id: 'int-1',
      orgId: 'org-a',
      status: 'in_progress',
      scheduledStart: new Date(Date.now() - 1000),
      candidateIds: ['cand-1', 'cand-2'],
      absentCandidateIds: [],
    });
    prisma._tx.candidateRound.findFirst
      .mockResolvedValueOnce({
        id: 'cr-1',
        orgId: 'org-a',
        applicationId: 'app-1',
        status: 'in_progress',
        roundTemplate: {
          jobId: 'job-1',
          roundNumber: 1,
          isShortlistGate: false,
          onFail: 'reject',
        },
      })
      .mockResolvedValueOnce({
        id: 'cr-1',
        orgId: 'org-a',
        applicationId: 'app-1',
        status: 'failed',
      });
    prisma._tx.candidateRound.updateMany.mockResolvedValue({ count: 1 });
    prisma._tx.interview.findFirst.mockResolvedValue({
      id: 'int-1',
      absentCandidateIds: ['cand-1'],
      status: 'in_progress',
    });

    const updated = await interviewsService.markNoShow(
      'org-a',
      'int-1',
      'cand-1',
      { action: 'fail', reason: 'Absent' },
      'rec-1',
    );

    expect(updated?.absentCandidateIds).toEqual(['cand-1']);
    expect(prisma._tx.application.updateMany).toHaveBeenCalledWith({
      where: { id: 'app-1', orgId: 'org-a' },
      data: { status: 'rejected' },
    });
    expect(prisma._tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'interview.candidate_no_show' }),
      }),
    );
  });

  it('markNoShow(fail) cancels interview when all candidates are absent', async () => {
    prisma.interview.findFirst.mockResolvedValue({
      id: 'int-1',
      orgId: 'org-a',
      status: 'in_progress',
      scheduledStart: new Date(Date.now() - 1000),
      candidateIds: ['cand-1'],
      absentCandidateIds: [],
    });
    prisma._tx.candidateRound.findFirst.mockResolvedValue(null);
    prisma._tx.interview.findFirst.mockResolvedValue({
      id: 'int-1',
      absentCandidateIds: ['cand-1'],
      status: 'cancelled',
    });

    await interviewsService.markNoShow(
      'org-a',
      'int-1',
      'cand-1',
      { action: 'fail', reason: 'Absent' },
      'rec-1',
    );

    expect(prisma._tx.interview.updateMany).toHaveBeenCalledWith({
      where: { id: 'int-1', orgId: 'org-a' },
      data: { absentCandidateIds: ['cand-1'], status: 'cancelled' },
    });
  });

  it('two candidates in one group interview evaluate independently (one passes, one fails)', async () => {
    // Candidate 1: positive
    prisma.candidateRound.findFirst.mockResolvedValueOnce({
      id: 'cr-1',
      orgId: 'org-a',
      applicationId: 'app-1',
      status: 'in_progress',
      roundTemplate: { jobId: 'job-1', roundNumber: 1, isShortlistGate: false, approvalRule: 'ALL_MUST_APPROVE', onFail: 'reject' },
    });
    prisma.feedback.findMany.mockResolvedValueOnce([{ interviewerId: 'u-1', recommendation: 'hire' }]);
    prisma._tx.candidateRound.updateMany.mockResolvedValue({ count: 1 });
    prisma._tx.candidateRound.findFirst
      .mockResolvedValueOnce({ id: 'cr-1', orgId: 'org-a', applicationId: 'app-1', status: 'passed' });
    prisma._tx.application.findFirst.mockResolvedValue({ id: 'app-1', orgId: 'org-a', jobId: 'job-1' });
    prisma._tx.roundTemplate.findFirst.mockResolvedValue(null);

    const res1 = await progressionService.tryAutoEvaluateFromInterview(
      'org-a',
      { id: 'int-1', interviewerIds: ['u-1'] },
      'cand-1',
    );
    expect(res1?.status).toBe('passed');

    // Candidate 2: negative
    prisma.candidateRound.findFirst.mockResolvedValueOnce({
      id: 'cr-2',
      orgId: 'org-a',
      applicationId: 'app-2',
      status: 'in_progress',
      roundTemplate: { jobId: 'job-1', roundNumber: 1, isShortlistGate: false, approvalRule: 'ALL_MUST_APPROVE', onFail: 'reject' },
    });
    prisma.feedback.findMany.mockResolvedValueOnce([{ interviewerId: 'u-1', recommendation: 'no_hire' }]);
    prisma._tx.candidateRound.findFirst.mockResolvedValueOnce({
      id: 'cr-2',
      orgId: 'org-a',
      applicationId: 'app-2',
      status: 'failed',
    });

    const res2 = await progressionService.tryAutoEvaluateFromInterview(
      'org-a',
      { id: 'int-1', interviewerIds: ['u-1'] },
      'cand-2',
    );
    expect(res2?.status).toBe('failed');
  });
});
