import { BadRequestException, NotFoundException } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { PrismaService } from '../../database/prisma.service';
import { CodeExecutionService } from '../code-execution/code-execution.service';
import { RoundProgressionService } from '../rounds/round-progression.service';
import { RoundsService } from '../rounds/rounds.service';
import { AssessmentsService } from './assessments.service';
import { processSectionTimeout } from '../queue/assessment-timers.worker';
import { gradeAssessmentAttempt } from '../queue/assessment-grading.worker';
import { InterviewGateway } from '../../gateway/interview.gateway';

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

jest.mock('@google/generative-ai', () => ({
  GoogleGenerativeAI: jest.fn().mockImplementation(() => ({})),
}));

jest.mock(
  'src/common/helpers/interview-access',
  () => ({
    canAccessCandidateChannel: jest.fn().mockReturnValue(false),
    canAccessInterviewerChannel: jest.fn().mockReturnValue(false),
  }),
  { virtual: true },
);

jest.mock(
  'src/common/helpers/resolve-display-name',
  () => ({ resolveDisplayName: jest.fn().mockResolvedValue('Test User') }),
  { virtual: true },
);

jest.mock(
  'src/modules/questions/prompts/interview-copilot.prompt',
  () => ({ buildCopilotPrompt: jest.fn().mockReturnValue('prompt') }),
  { virtual: true },
);

jest.mock(
  'src/common/helpers/gemini-fallback',
  () => ({ generateWithFallback: jest.fn().mockResolvedValue('answer') }),
  { virtual: true },
);

function createMockPrisma() {
  const tx: any = {
    application: { findFirst: jest.fn(), updateMany: jest.fn() },
    roundTemplate: { findMany: jest.fn(), findFirst: jest.fn() },
    candidateRound: { findMany: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() },
    assessment: { findFirst: jest.fn() },
    assessmentAttempt: { findFirst: jest.fn(), updateMany: jest.fn() },
    sectionAttempt: { findFirst: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    auditLog: { create: jest.fn() },
  };
  return {
    ...tx,
    job: { findFirst: jest.fn() },
    user: { findMany: jest.fn() },
    candidateAnswer: { findFirst: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
    codingSubmission: { findFirst: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
    $transaction: jest.fn(async (cb: (client: any) => Promise<any>) => cb(tx)),
    _tx: tx,
  };
}

describe('Phase 8: Strict Organization Isolation Matrix (Org A vs Org B)', () => {
  let prisma: ReturnType<typeof createMockPrisma>;
  let progression: RoundProgressionService;
  let roundsService: RoundsService;
  let assessmentsService: AssessmentsService;

  beforeEach(() => {
    prisma = createMockPrisma();
    progression = new RoundProgressionService(prisma as unknown as PrismaService);
    roundsService = new RoundsService(prisma as unknown as PrismaService);
    assessmentsService = new AssessmentsService(
      prisma as unknown as PrismaService,
      progression,
      { run: jest.fn() } as unknown as CodeExecutionService,
    );
  });

  it('Org B cannot read or mutate Org A jobs, rounds, overrides, or assessments (404)', async () => {
    prisma.job.findFirst.mockResolvedValue(null);
    prisma._tx.application.findFirst.mockResolvedValue(null);
    prisma.roundTemplate.findFirst.mockResolvedValue(null);
    prisma.candidateRound.findFirst.mockResolvedValue(null);

    await expect(
      roundsService.getRoundPool('org-b', 'job-org-a', 'rt-org-a'),
    ).rejects.toThrow(NotFoundException);
    await expect(
      roundsService.defineSequence('org-b', 'job-org-a', { rounds: [] } as any),
    ).rejects.toThrow(NotFoundException);
    await expect(
      progression.jumpToRound(
        'org-b',
        'app-org-a',
        { targetRoundNumber: 2, reason: 'override' },
        'user-b',
      ),
    ).rejects.toThrow(NotFoundException);
    await expect(
      assessmentsService.getAssessment('org-b', 'job-org-a', 'rt-org-a'),
    ).rejects.toThrow(NotFoundException);
    await expect(
      assessmentsService.getStaffCandidateAssessment('org-b', 'cr-org-a'),
    ).rejects.toThrow(NotFoundException);
    await expect(
      assessmentsService.reEvaluateAttempt('org-b', 'cr-org-a', 'user-b'),
    ).rejects.toThrow(NotFoundException);
    await expect(
      assessmentsService.authorizeRetake('org-b', 'cr-org-a', 'retry', 'user-b'),
    ).rejects.toThrow(NotFoundException);
  });

  it('rejects cross-org interviewer linking in defineSequence (400)', async () => {
    prisma.job.findFirst.mockResolvedValue({ id: 'job-org-a', orgId: 'org-a' });
    // User query scoped by orgId returns [] because interviewer-org-b is in Org B
    prisma.user.findMany.mockResolvedValue([]);

    await expect(
      roundsService.defineSequence('org-a', 'job-org-a', {
        rounds: [
          {
            roundNumber: 1,
            roundName: 'Tech',
            roundType: 'technical_interview',
            isAiOnly: false,
            candidateMode: 'single',
            assignedInterviewerIds: ['interviewer-org-b'],
          },
        ],
      } as any),
    ).rejects.toThrow(BadRequestException);
  });

  it('Candidate 2 cannot read or write Candidate 1 attempt, answers, code, or sample runs (404)', async () => {
    // Scoped by { id: attemptId, candidateId, orgId } -> null for Candidate 2 or Org B
    prisma.assessmentAttempt.findFirst.mockResolvedValue(null);
    prisma.roundTemplate.findFirst.mockResolvedValue(null);

    await expect(
      assessmentsService.getAttemptState('org-a', 'cand-2', 'att-cand-1'),
    ).rejects.toThrow(NotFoundException);
    await expect(
      assessmentsService.saveMcqAnswer('org-a', 'cand-2', 'att-cand-1', 'sec-1', 'q-1', {
        selectedOptionId: 'A',
        clientSeq: 1,
      }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      assessmentsService.saveCode('org-a', 'cand-2', 'att-cand-1', 'sec-1', 'q-1', {
        language: 'python',
        code: 'print(1)',
        clientSeq: 1,
      }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      assessmentsService.runSampleCases('org-a', 'cand-2', 'att-cand-1', 'sec-1', 'q-1', {
        language: 'python',
        code: 'print(1)',
      }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      assessmentsService.startAttempt('org-b', 'cand-1', 'rt-org-a'),
    ).rejects.toThrow(NotFoundException);
  });

  it('Background workers throw UnrecoverableError on missing or mismatched orgId', async () => {
    prisma.sectionAttempt.findFirst.mockResolvedValue(null);
    await expect(
      processSectionTimeout(prisma as any, { orgId: 'org-b', sectionAttemptId: 'sa-org-a' }),
    ).rejects.toThrow(UnrecoverableError);

    prisma.assessmentAttempt.findFirst.mockResolvedValue(null);
    await expect(
      gradeAssessmentAttempt(
        prisma as any,
        { run: jest.fn() } as any,
        progression,
        { orgId: 'org-b', attemptId: 'att-org-a' },
      ),
    ).rejects.toThrow(UnrecoverableError);

    await expect(
      gradeAssessmentAttempt(
        prisma as any,
        { run: jest.fn() } as any,
        progression,
        { attemptId: 'att-org-a' },
      ),
    ).rejects.toThrow(UnrecoverableError);
  });

  it('Socket.IO InterviewGateway blocks Org B user from joining or assigning in Org A interview', async () => {
    const gateway = new InterviewGateway();
    jest.spyOn(gateway as any, 'loadInterview').mockResolvedValue(null);

    const orgBSocket: any = {
      data: { user: { id: 'user-b', type: 'staff', role: 'recruiter', orgId: 'org-b' } },
      emit: jest.fn(),
      join: jest.fn(),
    };

    await gateway.handleJoinRoom(orgBSocket, {
      roomId: 'room-org-a',
      interviewId: 'int-org-a',
    });
    expect(orgBSocket.join).not.toHaveBeenCalled();
    expect(orgBSocket.emit).toHaveBeenCalledWith('error', { message: 'Invalid room' });

    await gateway.handleChatJoin(orgBSocket, {
      interviewId: 'int-org-a',
      channel: 'candidate',
    });
    expect(orgBSocket.join).not.toHaveBeenCalled();
    expect(orgBSocket.emit).toHaveBeenCalledWith('error', { message: 'Interview not found' });

    await gateway.handleAssignQuestion(orgBSocket, {
      interviewId: 'int-org-a',
      question: { title: 'Test' },
      durationSeconds: 120,
    });
    expect(orgBSocket.emit).toHaveBeenCalledWith('error', { message: 'Interview not found' });
  });
});
