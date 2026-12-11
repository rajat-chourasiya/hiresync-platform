import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { PrismaService } from '../../database/prisma.service';
import { CodeExecutionService } from '../code-execution/code-execution.service';
import { RoundProgressionService } from '../rounds/round-progression.service';
import { AssessmentsService } from './assessments.service';
import { gradeAssessmentAttempt } from '../queue/assessment-grading.worker';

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
    assessmentResult: { create: jest.fn(), deleteMany: jest.fn() },
    assessmentAttempt: { updateMany: jest.fn() },
    candidateRound: { findFirst: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    application: { updateMany: jest.fn() },
    auditLog: { create: jest.fn() },
  };
  return {
    ...tx,
    assessmentAttempt: { findFirst: jest.fn(), updateMany: jest.fn() },
    sectionAttempt: { findFirst: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    codingSubmission: {
      findFirst: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
    },
    candidateRound: { findFirst: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    application: { findFirst: jest.fn(), updateMany: jest.fn() },
    roundTemplate: { findFirst: jest.fn() },
    $transaction: jest.fn(async (cb: (client: any) => Promise<any>) => cb(tx)),
    _tx: tx,
  };
}

describe('Phase 7: Coding Editor, Secure Execution & Automated Evaluation', () => {
  let prisma: ReturnType<typeof createMockPrisma>;
  let codeExecution: { run: jest.Mock };
  let progression: RoundProgressionService;
  let service: AssessmentsService;

  beforeEach(() => {
    prisma = createMockPrisma();
    codeExecution = { run: jest.fn() };
    progression = new RoundProgressionService(prisma as unknown as PrismaService);
    service = new AssessmentsService(
      prisma as unknown as PrismaService,
      progression,
      codeExecution as unknown as CodeExecutionService,
    );
  });

  function mockActiveCodingSection(allowedLanguages: string[] = ['python', 'cpp']) {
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
          endsAt: new Date(Date.now() + 300_000),
          scoring: { allowedLanguages, codingScoring: 'partial', marksPerQuestion: 20 },
          questions: [
            {
              questionId: 'q-code-1',
              type: 'coding',
              example_test_cases: [
                { input: '2 3', output: '5' },
                { input: '10 20', output: '30' },
              ],
              hidden_test_cases: [
                { input: '100 200', output: '300' },
              ],
            },
          ],
        },
      ],
    });
  }

  it('saveCode ignores stale writes (clientSeq <= stored)', async () => {
    mockActiveCodingSection();
    prisma.codingSubmission.findFirst.mockResolvedValue({
      id: 'sub-1',
      isFinal: false,
      clientSeq: 5,
      code: 'print(5)',
    });

    const res = await service.saveCode('org-a', 'cand-1', 'att-1', 'sec-1', 'q-code-1', {
      language: 'python',
      code: 'print(1)',
      clientSeq: 4,
    });

    expect(res.saved).toBe(false);
    expect(res.stale).toBe(true);
    expect(prisma.codingSubmission.updateMany).not.toHaveBeenCalled();
  });

  it('saveCode rejects disallowed language (400) and finalized submissions (409)', async () => {
    mockActiveCodingSection(['python']);
    await expect(
      service.saveCode('org-a', 'cand-1', 'att-1', 'sec-1', 'q-code-1', {
        language: 'java',
        code: 'class Main {}',
        clientSeq: 1,
      }),
    ).rejects.toThrow(BadRequestException);

    prisma.codingSubmission.findFirst.mockResolvedValue({
      id: 'sub-1',
      isFinal: true,
      clientSeq: 1,
    });
    await expect(
      service.saveCode('org-a', 'cand-1', 'att-1', 'sec-1', 'q-code-1', {
        language: 'python',
        code: 'print(1)',
        clientSeq: 2,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('runSampleCases executes ONLY example_test_cases and enforces 30-run cap (429)', async () => {
    mockActiveCodingSection();
    prisma.codingSubmission.findFirst.mockResolvedValue({
      id: 'sub-1',
      runCount: 2,
    });
    codeExecution.run
      .mockResolvedValueOnce({ outcome: 'success', stdout: '5\n', stderr: '', exitCode: 0, cpuTimeMs: 10, wallTimeMs: 20, memoryBytes: 1000 })
      .mockResolvedValueOnce({ outcome: 'success', stdout: '99\n', stderr: '', exitCode: 0, cpuTimeMs: 10, wallTimeMs: 20, memoryBytes: 1000 });

    const res = await service.runSampleCases('org-a', 'cand-1', 'att-1', 'sec-1', 'q-code-1', {
      language: 'python',
      code: 'print(5)',
    });

    expect(codeExecution.run).toHaveBeenCalledTimes(2); // Never calls hidden_test_cases
    expect(res.runCount).toBe(3);
    expect(res.results[0].passed).toBe(true);
    expect(res.results[1].passed).toBe(false);
    expect(res.results[1].outcome).toBe('wrong_answer');

    prisma.codingSubmission.findFirst.mockResolvedValue({
      id: 'sub-1',
      runCount: 30,
    });
    await expect(
      service.runSampleCases('org-a', 'cand-1', 'att-1', 'sec-1', 'q-code-1', {
        language: 'python',
        code: 'print(5)',
      }),
    ).rejects.toThrow(HttpException);

    try {
      await service.runSampleCases('org-a', 'cand-1', 'att-1', 'sec-1', 'q-code-1', {
        language: 'python',
        code: 'print(5)',
      });
    } catch (err: any) {
      expect(err.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    }
  });

  it('gradeAssessmentAttempt scores MCQ (with negative marks), expired=0, and partial coding, then transitions round', async () => {
    const mockAttempt = {
      id: 'att-1',
      orgId: 'org-a',
      status: 'submitted',
      result: null,
      assessment: {
        overallPassPercent: 50,
        sections: [
          { id: 'sec-1', name: 'Aptitude', sectionType: 'mcq' },
          { id: 'sec-2', name: 'ExpiredSec', sectionType: 'mcq' },
          { id: 'sec-3', name: 'Coding', sectionType: 'coding' },
        ],
      },
      candidateRound: {
        id: 'cr-1',
        orgId: 'org-a',
        applicationId: 'app-1',
        roundNumber: 1,
        status: 'in_progress',
        roundTemplate: { id: 'rt-1', isShortlistGate: true, onFail: 'reject' },
      },
      sections: [
        {
          id: 'sa-1',
          sectionId: 'sec-1',
          sequence: 1,
          status: 'submitted',
          scoring: { marksPerQuestion: 4, negativeMarks: 1, unansweredMarks: 0, passPercent: 50 },
          questions: [
            { questionId: 'q1', marks: 4, correctOptionId: 'A' },
            { questionId: 'q2', marks: 4, correctOptionId: 'B' },
          ],
          answers: [
            { questionId: 'q1', selectedOptionId: 'A' }, // +4
            { questionId: 'q2', selectedOptionId: 'C' }, // -1 => total 3/8 (37.5% < 50% fail)
          ],
          codingSubmissions: [],
        },
        {
          id: 'sa-2',
          sectionId: 'sec-2',
          sequence: 2,
          status: 'expired',
          scoring: { marksPerQuestion: 2 },
          questions: [{ questionId: 'q3', marks: 2, correctOptionId: 'A' }],
          answers: [],
          codingSubmissions: [],
        },
        {
          id: 'sa-3',
          sectionId: 'sec-3',
          sequence: 3,
          status: 'submitted',
          scoring: { marksPerQuestion: 20, codingScoring: 'partial' },
          questions: [
            {
              questionId: 'q4',
              marks: 20,
              example_test_cases: [{ input: '1', output: '2' }],
              hidden_test_cases: [{ input: '2', output: '4' }],
            },
          ],
          answers: [],
          codingSubmissions: [
            { id: 'sub-4', questionId: 'q4', language: 'python', code: 'print(2)' },
          ],
        },
      ],
    };

    prisma.assessmentAttempt.findFirst.mockResolvedValue(mockAttempt);
    prisma.assessmentAttempt.updateMany.mockResolvedValue({ count: 1 });
    codeExecution.run
      .mockResolvedValueOnce({ outcome: 'success', stdout: '2', stderr: '', exitCode: 0 })
      .mockResolvedValueOnce({ outcome: 'success', stdout: '2', stderr: '', exitCode: 0 }); // 1/2 passed => 10/20

    prisma._tx.assessmentResult.create.mockImplementation(async ({ data }: any) => data);
    prisma._tx.candidateRound.updateMany.mockResolvedValue({ count: 1 });
    prisma._tx.candidateRound.findFirst.mockResolvedValue({
      ...mockAttempt.candidateRound,
      status: 'failed',
    });

    const result: any = await gradeAssessmentAttempt(
      prisma as unknown as PrismaService,
      codeExecution as unknown as CodeExecutionService,
      progression,
      { orgId: 'org-a', attemptId: 'att-1' },
    );

    expect(result.passed).toBe(false);
    expect(result.failureReasons).toContain('section_Aptitude_below_minimum');
    expect(result.failureReasons).toContain('overall_below_minimum');
    expect(Number(result.totalScore)).toBe(13); // 3 + 0 + 10
    expect(Number(result.maxScore)).toBe(30); // 8 + 2 + 20
    expect(prisma._tx.application.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'rejected' } }),
    );
  });

  it('gradeAssessmentAttempt marks evaluation_failed on final retry without failing candidate', async () => {
    prisma.assessmentAttempt.findFirst.mockResolvedValue({
      id: 'att-1',
      orgId: 'org-a',
      status: 'submitted',
      result: null,
      assessment: { overallPassPercent: 60, sections: [{ id: 'sec-1', name: 'Coding', sectionType: 'coding' }] },
      candidateRound: { id: 'cr-1', status: 'in_progress', roundTemplate: {} },
      sections: [
        {
          id: 'sa-1',
          sectionId: 'sec-1',
          sequence: 1,
          status: 'submitted',
          scoring: { marksPerQuestion: 20 },
          questions: [{ questionId: 'q1', marks: 20, example_test_cases: [{ input: '1', output: '1' }] }],
          answers: [],
          codingSubmissions: [{ id: 'sub-1', questionId: 'q1', language: 'python', code: 'print(1)' }],
        },
      ],
    });
    prisma.assessmentAttempt.updateMany.mockResolvedValue({ count: 1 });
    codeExecution.run.mockRejectedValue(new Error('Piston down'));

    await expect(
      gradeAssessmentAttempt(
        prisma as unknown as PrismaService,
        codeExecution as unknown as CodeExecutionService,
        progression,
        { orgId: 'org-a', attemptId: 'att-1' },
        { isFinalAttempt: true },
      ),
    ).rejects.toThrow('Piston down');

    expect(prisma.assessmentAttempt.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'att-1', orgId: 'org-a' },
      data: { status: 'evaluation_failed' },
    });
    expect(prisma._tx.candidateRound.updateMany).not.toHaveBeenCalled();
  });

  it('gradeAssessmentAttempt throws UnrecoverableError for missing/foreign orgId and skips if already evaluated', async () => {
    prisma.assessmentAttempt.findFirst.mockResolvedValue(null);
    await expect(
      gradeAssessmentAttempt(
        prisma as unknown as PrismaService,
        codeExecution as unknown as CodeExecutionService,
        progression,
        { orgId: 'org-b', attemptId: 'att-1' },
      ),
    ).rejects.toThrow(UnrecoverableError);

    prisma.assessmentAttempt.findFirst.mockResolvedValue({
      id: 'att-1',
      result: { id: 'res-existing', passed: true },
    });
    const res = await gradeAssessmentAttempt(
      prisma as unknown as PrismaService,
      codeExecution as unknown as CodeExecutionService,
      progression,
      { orgId: 'org-a', attemptId: 'att-1' },
    );
    expect(res).toEqual({ id: 'res-existing', passed: true });
    expect(prisma.assessmentAttempt.updateMany).not.toHaveBeenCalled();
  });

  it('authorizeRetake unlocks failed round, restores rejected application to applied, and logs AuditLog', async () => {
    prisma.candidateRound.findFirst.mockResolvedValue({
      id: 'cr-1',
      orgId: 'org-a',
      applicationId: 'app-1',
      status: 'failed',
      application: { id: 'app-1', status: 'rejected' },
    });
    prisma.assessmentAttempt.findFirst.mockResolvedValue({
      id: 'att-1',
      attemptNumber: 1,
      status: 'evaluated',
    });
    prisma._tx.candidateRound.updateMany.mockResolvedValue({ count: 1 });
    prisma._tx.candidateRound.findFirst.mockResolvedValue({
      id: 'cr-1',
      status: 'unlocked',
    });

    const res = await service.authorizeRetake('org-a', 'cr-1', 'Network outage', 'rec-1');

    expect(res).toEqual({
      candidateRoundId: 'cr-1',
      status: 'unlocked',
      nextAttemptNumber: 2,
    });
    expect(prisma._tx.application.updateMany).toHaveBeenCalledWith({
      where: { id: 'app-1', orgId: 'org-a' },
      data: { status: 'applied' },
    });
    expect(prisma._tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'assessment.retake_authorized',
          actorId: 'rec-1',
        }),
      }),
    );
  });
});
