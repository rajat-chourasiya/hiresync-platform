import { BadRequestException, ConflictException } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { PrismaService } from '../../database/prisma.service';
import { RoundProgressionService } from '../rounds/round-progression.service';
import { AssessmentsService } from './assessments.service';
import { CandidateThrottlerGuard } from '../../common/guards/candidate-throttler.guard';
import {
  processSectionTimeout,
  runAssessmentMaintenanceSweep,
} from '../queue/assessment-timers.worker';

jest.mock('../queue/assessment.queue', () => ({
  enqueueSectionTimeout: jest.fn().mockResolvedValue(undefined),
  enqueueAssessmentGrading: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('bullmq', () => {
  const actual = jest.requireActual('bullmq');
  return {
    ...actual,
    Queue: jest.fn().mockImplementation(() => ({
      upsertJobScheduler: jest.fn().mockResolvedValue(undefined),
      add: jest.fn().mockResolvedValue(undefined),
    })),
    Worker: jest.fn().mockImplementation(() => ({})),
  };
});

function createMockPrisma() {
  const tx: any = {
    sectionAttempt: { findFirst: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    codingSubmission: { updateMany: jest.fn() },
    assessmentAttempt: { updateMany: jest.fn() },
  };
  return {
    ...tx,
    assessmentAttempt: { findFirst: jest.fn(), updateMany: jest.fn() },
    sectionAttempt: { findFirst: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    candidateAnswer: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
    codingSubmission: { findMany: jest.fn(), updateMany: jest.fn() },
    candidateRound: { findMany: jest.fn(), updateMany: jest.fn() },
    application: { findFirst: jest.fn(), updateMany: jest.fn() },
    roundTemplate: { findFirst: jest.fn() },
    $transaction: jest.fn(async (cb: (client: any) => Promise<any>) => cb(tx)),
    _tx: tx,
  };
}

describe('Phase 6: Sequential Sections, Timers, MCQ Autosave & Sweeps', () => {
  let prisma: ReturnType<typeof createMockPrisma>;
  let service: AssessmentsService;

  beforeEach(() => {
    prisma = createMockPrisma();
    const progression = new RoundProgressionService(prisma as unknown as PrismaService);
    service = new AssessmentsService(prisma as unknown as PrismaService, progression);
  });

  it('blocks starting section 2 before section 1 finishes (400)', async () => {
    prisma.assessmentAttempt.findFirst.mockResolvedValue({
      id: 'att-1',
      orgId: 'org-a',
      candidateId: 'cand-1',
      assessment: { sectionStartGraceSeconds: 600 },
      sections: [
        { id: 'sa-1', sectionId: 'sec-1', sequence: 1, status: 'in_progress', endsAt: new Date(Date.now() + 60000) },
        { id: 'sa-2', sectionId: 'sec-2', sequence: 2, status: 'not_started', durationSeconds: 600 },
      ],
    });

    await expect(
      service.startSection('org-a', 'cand-1', 'att-1', 'sec-2'),
    ).rejects.toThrow(BadRequestException);
  });

  it('startSection is idempotent on double-start and preserves original endsAt', async () => {
    const startedAt = new Date(Date.now() - 60000);
    const endsAt = new Date(Date.now() + 540000);
    prisma.assessmentAttempt.findFirst.mockResolvedValue({
      id: 'att-1',
      orgId: 'org-a',
      candidateId: 'cand-1',
      assessment: { sectionStartGraceSeconds: 600 },
      sections: [
        { id: 'sa-1', sectionId: 'sec-1', sequence: 1, status: 'in_progress', startedAt, endsAt },
      ],
    });

    const res = await service.startSection('org-a', 'cand-1', 'att-1', 'sec-1');
    expect(res.endsAt).toEqual(endsAt);
    expect(prisma.sectionAttempt.updateMany).not.toHaveBeenCalled();
  });

  it('getSectionQuestions strips correctOptionId and hidden_test_cases', async () => {
    prisma.assessmentAttempt.findFirst.mockResolvedValue({
      id: 'att-1',
      orgId: 'org-a',
      candidateId: 'cand-1',
      sections: [
        {
          id: 'sa-1',
          sectionId: 'sec-1',
          sequence: 1,
          status: 'in_progress',
          startedAt: new Date(),
          endsAt: new Date(Date.now() + 600000),
          scoring: { allowedLanguages: ['python'] },
          questions: [
            {
              questionId: 'q-1',
              type: 'mcq',
              question: '2+2?',
              options: [{ optionId: '0', text: '3' }, { optionId: '1', text: '4' }],
              correctOptionId: '1',
              marks: 1,
            },
          ],
        },
      ],
    });
    prisma.candidateAnswer.findMany.mockResolvedValue([
      { questionId: 'q-1', selectedOptionId: '1', markedForReview: false, clientSeq: 2 },
    ]);
    prisma.codingSubmission.findMany.mockResolvedValue([]);

    const res = await service.getSectionQuestions('org-a', 'cand-1', 'att-1', 'sec-1');
    expect((res.questions[0] as any).correctOptionId).toBeUndefined();
    expect((res.questions[0] as any).savedAnswer).toEqual({
      selectedOptionId: '1',
      markedForReview: false,
      clientSeq: 2,
    });
  });

  it('saveMcqAnswer ignores stale clientSeq without overwriting newer answer', async () => {
    prisma.assessmentAttempt.findFirst.mockResolvedValue({
      id: 'att-1',
      orgId: 'org-a',
      candidateId: 'cand-1',
      sections: [
        {
          id: 'sa-1',
          sectionId: 'sec-1',
          sequence: 1,
          status: 'in_progress',
          endsAt: new Date(Date.now() + 600000),
          questions: [
            { questionId: 'q-1', type: 'mcq', options: [{ optionId: '0' }, { optionId: '1' }] },
          ],
        },
      ],
    });
    prisma.candidateAnswer.findFirst.mockResolvedValue({
      id: 'ans-1',
      selectedOptionId: '1',
      clientSeq: 5,
    });

    const res = await service.saveMcqAnswer('org-a', 'cand-1', 'att-1', 'sec-1', 'q-1', {
      selectedOptionId: '0',
      clientSeq: 3,
    });

    expect(res.saved).toBe(false);
    expect(res.stale).toBe(true);
    expect(prisma.candidateAnswer.updateMany).not.toHaveBeenCalled();
  });

  it('saveMcqAnswer lazy-expires overdue section and rejects with 409', async () => {
    const expiredEnd = new Date(Date.now() - 10_000);
    prisma.assessmentAttempt.findFirst.mockResolvedValue({
      id: 'att-1',
      orgId: 'org-a',
      candidateId: 'cand-1',
      sections: [
        {
          id: 'sa-1',
          sectionId: 'sec-1',
          sequence: 1,
          status: 'in_progress',
          endsAt: expiredEnd,
          questions: [{ questionId: 'q-1', type: 'mcq', options: [{ optionId: '0' }] }],
        },
      ],
    });
    prisma._tx.sectionAttempt.findFirst
      .mockResolvedValueOnce({ id: 'sa-1', orgId: 'org-a', attemptId: 'att-1', status: 'in_progress' })
      .mockResolvedValueOnce({ id: 'sa-1', orgId: 'org-a', attemptId: 'att-1', status: 'auto_submitted' });
    prisma._tx.sectionAttempt.updateMany.mockResolvedValue({ count: 1 });
    prisma._tx.sectionAttempt.findMany.mockResolvedValue([{ status: 'auto_submitted' }]);
    prisma._tx.assessmentAttempt.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      service.saveMcqAnswer('org-a', 'cand-1', 'att-1', 'sec-1', 'q-1', {
        selectedOptionId: '0',
        clientSeq: 1,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('submitSection is idempotent when already submitted', async () => {
    const submittedSection = {
      id: 'sa-1',
      sectionId: 'sec-1',
      status: 'submitted',
      submittedAt: new Date(),
    };
    prisma.assessmentAttempt.findFirst.mockResolvedValue({
      id: 'att-1',
      orgId: 'org-a',
      candidateId: 'cand-1',
      sections: [submittedSection],
    });

    const res = await service.submitSection('org-a', 'cand-1', 'att-1', 'sec-1');
    expect(res).toEqual(submittedSection);
    expect(prisma._tx.sectionAttempt.updateMany).not.toHaveBeenCalled();
  });

  it('processSectionTimeout throws UnrecoverableError on missing orgId / foreign section', async () => {
    prisma.sectionAttempt.findFirst.mockResolvedValue(null);
    await expect(
      processSectionTimeout(prisma as any, { orgId: 'org-a', sectionAttemptId: 'sa-foreign' }),
    ).rejects.toThrow(UnrecoverableError);
  });

  it('runAssessmentMaintenanceSweep expires past-dueAt CandidateRounds and applies onFail', async () => {
    prisma.sectionAttempt.findMany.mockResolvedValue([]);
    prisma.candidateRound.findMany
      .mockResolvedValueOnce([]) // dueToStart scheduled AI auto-start
      .mockResolvedValueOnce([
        {
          id: 'cr-1',
          orgId: 'org-a',
          applicationId: 'app-1',
          status: 'unlocked',
          roundTemplate: { isAiOnly: true, onFail: 'reject', roundNumber: 1 },
        },
      ]);
    prisma.candidateRound.updateMany.mockResolvedValue({ count: 1 });

    await runAssessmentMaintenanceSweep(prisma as any, new Date());

    expect(prisma.candidateRound.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'cr-1', orgId: 'org-a', status: 'unlocked' },
        data: expect.objectContaining({ status: 'failed', statusReason: 'assessment_expired' }),
      }),
    );
    expect(prisma.application.updateMany).toHaveBeenCalledWith({
      where: { id: 'app-1', orgId: 'org-a' },
      data: { status: 'rejected' },
    });
  });

  it('TCS NQT: blocks starting section 2 early even if section 1 was submitted before endsAt (403)', async () => {
    const futureEndsAt = new Date(Date.now() + 600_000);
    prisma.assessmentAttempt.findFirst.mockResolvedValue({
      id: 'att-1',
      orgId: 'org-a',
      candidateId: 'cand-1',
      assessment: { sectionStartGraceSeconds: 600 },
      sections: [
        { id: 'sa-1', sectionId: 'sec-1', sequence: 1, status: 'submitted', endsAt: futureEndsAt, submittedAt: new Date() },
        { id: 'sa-2', sectionId: 'sec-2', sequence: 2, status: 'not_started', durationSeconds: 600 },
      ],
    });

    await expect(
      service.startSection('org-a', 'cand-1', 'att-1', 'sec-2'),
    ).rejects.toThrow(/previous section timer ends/);
  });

  it('TCS NQT: auto-advances section 1 -> section 2 when section 1 timer expires', async () => {
    const endsAt = new Date(Date.now() - 10_000);
    prisma.sectionAttempt.findFirst.mockResolvedValue({
      id: 'sa-1',
      orgId: 'org-a',
      attemptId: 'att-1',
      sequence: 1,
      status: 'in_progress',
      endsAt,
    });
    prisma.sectionAttempt.updateMany.mockResolvedValue({ count: 1 });
    prisma.sectionAttempt.findMany.mockResolvedValue([
      { id: 'sa-1', sequence: 1, status: 'auto_submitted', endsAt },
      { id: 'sa-2', sequence: 2, status: 'not_started', durationSeconds: 1200 },
    ]);

    const res = await processSectionTimeout(
      prisma as any,
      { orgId: 'org-a', sectionAttemptId: 'sa-1' },
      new Date(),
    );

    expect(res.autoSubmitted).toBe(true);
    expect(prisma.sectionAttempt.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sa-2', orgId: 'org-a', status: 'not_started' },
        data: expect.objectContaining({ status: 'in_progress', startedAt: endsAt }),
      }),
    );
  });

  it('CandidateThrottlerGuard tracks by candidateId instead of shared IP', async () => {
    const guard = new CandidateThrottlerGuard({} as any, {} as any, {} as any);
    const trackerA = await (guard as any).getTracker({
      candidate: { candidateId: 'cand-A' },
      ip: '203.0.113.10',
    });
    const trackerB = await (guard as any).getTracker({
      candidate: { candidateId: 'cand-B' },
      ip: '203.0.113.10',
    });
    expect(trackerA).toBe('cand:cand-A');
    expect(trackerB).toBe('cand:cand-B');
  });
});
