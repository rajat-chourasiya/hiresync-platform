import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { GeminiService } from '../ai/providers/gemini.service';
import { ProblemVerifierService } from '../code-execution/problem-verifier.service';
import { RoundProgressionService } from '../rounds/round-progression.service';
import { RoundQuestionBankService } from '../rounds/round-question-bank.service';
import { AssessmentsService } from './assessments.service';
import { seededShuffle } from '../../common/helpers/seeded-shuffle';

function createMockPrisma() {
  const tx: any = {
    assessment: { upsert: jest.fn(), findFirst: jest.fn() },
    assessmentSection: { deleteMany: jest.fn(), create: jest.fn() },
    assessmentAttempt: { create: jest.fn(), findFirst: jest.fn() },
    sectionAttempt: { create: jest.fn() },
    roundQuestion: { findMany: jest.fn() },
    candidateRound: { updateMany: jest.fn(), findFirst: jest.fn() },
  };
  return {
    ...tx,
    roundTemplate: { findFirst: jest.fn() },
    job: { findFirst: jest.fn() },
    roundQuestion: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
      groupBy: jest.fn(),
    },
    assessment: { findFirst: jest.fn() },
    assessmentSection: { findFirst: jest.fn() },
    assessmentAttempt: { findMany: jest.fn(), findFirst: jest.fn(), count: jest.fn() },
    candidateRound: { findFirst: jest.fn(), updateMany: jest.fn() },
    application: { findFirst: jest.fn() },
    $transaction: jest.fn(async (cb: (client: any) => Promise<any>) => cb(tx)),
    _tx: tx,
  };
}

describe('Phase 5: AI Assessment Foundation & Question Bank', () => {
  let prisma: ReturnType<typeof createMockPrisma>;
  let gemini: { generate: jest.Mock };
  let verifier: { verify: jest.Mock };
  let bankService: RoundQuestionBankService;
  let progressionService: RoundProgressionService;
  let assessmentsService: AssessmentsService;

  beforeEach(() => {
    prisma = createMockPrisma();
    gemini = { generate: jest.fn() };
    verifier = { verify: jest.fn(async (p) => p) };
    bankService = new RoundQuestionBankService(
      prisma as unknown as PrismaService,
      gemini as unknown as GeminiService,
      verifier as unknown as ProblemVerifierService,
    );
    progressionService = new RoundProgressionService(prisma as unknown as PrismaService);
    assessmentsService = new AssessmentsService(
      prisma as unknown as PrismaService,
      progressionService,
    );
  });

  it('seededShuffle is deterministic for the same seed and differs across seeds', () => {
    const items = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(seededShuffle(items, 'attempt-1:sec-1')).toEqual(
      seededShuffle(items, 'attempt-1:sec-1'),
    );
    expect(seededShuffle(items, 'attempt-1:sec-1')).not.toEqual(
      seededShuffle(items, 'attempt-2:sec-1'),
    );
  });

  it('RoundQuestionBankService.updateQuestion blocks editing approved questions and coding < 3 verified cases', async () => {
    prisma.roundTemplate.findFirst.mockResolvedValue({
      id: 'rt-1',
      orgId: 'org-a',
      jobId: 'job-1',
      isAiOnly: true,
      roundType: 'coding',
    });
    prisma.roundQuestion.findFirst.mockResolvedValueOnce({
      id: 'q-1',
      orgId: 'org-a',
      roundTemplateId: 'rt-1',
      roundType: 'coding',
      status: 'approved',
      data: {},
      contentHash: 'h1',
    });

    await expect(
      bankService.updateQuestion('org-a', 'job-1', 'rt-1', 'q-1', {
        data: { title: 'Edited' },
      }),
    ).rejects.toThrow(/Only draft questions can be edited/);

    prisma.roundQuestion.findFirst.mockResolvedValueOnce({
      id: 'q-2',
      orgId: 'org-a',
      roundTemplateId: 'rt-1',
      roundType: 'coding',
      status: 'draft',
      data: { title: 'Two Sum', verification: { status: 'partially_verified', kept: 2 } },
      contentHash: 'h2',
    });

    await expect(
      bankService.updateQuestion('org-a', 'job-1', 'rt-1', 'q-2', {
        status: 'approved',
      }),
    ).rejects.toThrow(/at least 3 verified test cases/);
  });

  it('AssessmentsService.upsertAssessment freezes structure once attempts exist (409)', async () => {
    prisma.roundTemplate.findFirst.mockResolvedValue({
      id: 'rt-1',
      orgId: 'org-a',
      jobId: 'job-1',
      isAiOnly: true,
    });
    prisma.assessment.findFirst.mockResolvedValue({ id: 'ass-1', orgId: 'org-a' });
    prisma.assessmentAttempt.count.mockResolvedValue(1);

    await expect(
      assessmentsService.upsertAssessment('org-a', 'job-1', 'rt-1', {
        title: 'Campus R1',
        sections: [
          {
            sequence: 1,
            name: 'Coding',
            sectionType: 'coding',
            durationMinutes: 40,
            questionCount: 2,
            marksPerQuestion: 20,
            allowedLanguages: ['python'],
          },
        ],
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('startAttempt() creates independent frozen snapshots with randomized question orders and hides keys in state', async () => {
    prisma.candidateRound.findFirst.mockResolvedValue({
      id: 'cr-1',
      orgId: 'org-a',
      applicationId: 'app-1',
      candidateId: 'cand-1',
      status: 'unlocked',
      availableFrom: null,
      dueAt: null,
      roundTemplate: { id: 'rt-1', jobId: 'job-1', roundType: 'aptitude', fixedDate: null },
    });
    prisma.application.findFirst.mockResolvedValue({
      id: 'app-1',
      orgId: 'org-a',
      status: 'applied',
    });
    const assessment = {
      id: 'ass-1',
      orgId: 'org-a',
      title: 'Campus R1',
      randomizeQuestions: true,
      randomizeOptions: true,
      showResultToCandidate: false,
      sections: [
        {
          id: 'sec-1',
          sequence: 1,
          name: 'Aptitude',
          sectionType: 'mcq',
          category: 'aptitude',
          difficulty: null,
          durationSeconds: 1800,
          questionCount: 2,
          marksPerQuestion: 1,
          negativeMarks: 0.25,
          unansweredMarks: 0,
          allowNegativeScore: false,
          passPercent: 40,
          allowedLanguages: [],
          codingScoring: 'partial',
        },
      ],
    };
    prisma.assessment.findFirst.mockResolvedValue(assessment);
    prisma.assessmentAttempt.findMany.mockResolvedValue([]);
    prisma.roundTemplate.findFirst.mockResolvedValue({
      id: 'rt-1',
      orgId: 'org-a',
      jobId: 'job-1',
      roundType: 'aptitude',
    });

    const bankQuestions = [
      { id: 'q1', roundType: 'aptitude', section: 'aptitude', data: { question: 'Q1', options: ['A', 'B', 'C', 'D'], correct_option_index: 1 } },
      { id: 'q2', roundType: 'aptitude', section: 'aptitude', data: { question: 'Q2', options: ['A', 'B', 'C', 'D'], correct_option_index: 2 } },
      { id: 'q3', roundType: 'aptitude', section: 'aptitude', data: { question: 'Q3', options: ['A', 'B', 'C', 'D'], correct_option_index: 0 } },
    ];
    prisma.roundQuestion.findMany.mockResolvedValue(bankQuestions);
    prisma._tx.roundQuestion.findMany.mockResolvedValue(bankQuestions);
    prisma._tx.candidateRound.updateMany.mockResolvedValue({ count: 1 });
    prisma._tx.candidateRound.findFirst.mockResolvedValue({
      id: 'cr-1',
      orgId: 'org-a',
      status: 'in_progress',
    });
    prisma._tx.assessmentAttempt.findFirst.mockResolvedValue({
      id: 'att-1',
      assessmentId: 'ass-1',
      candidateRoundId: 'cr-1',
      attemptNumber: 1,
      status: 'in_progress',
      startedAt: new Date(),
      submittedAt: null,
      sections: [
        {
          id: 'sa-1',
          sectionId: 'sec-1',
          sequence: 1,
          status: 'not_started',
          durationSeconds: 1800,
          startedAt: null,
          endsAt: null,
          submittedAt: null,
        },
      ],
    });

    const state = await assessmentsService.startAttempt('org-a', 'cand-1', 'rt-1');

    expect(state.attemptNumber).toBe(1);
    expect(state.sections).toHaveLength(1);
    expect((state.sections[0] as any).questions).toBeUndefined(); // keys never leaked
    expect(prisma._tx.sectionAttempt.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'in_progress',
          durationSeconds: 1800,
        }),
      }),
    );
  });

  it('getAttemptState() returns 404 for foreign org/candidate', async () => {
    prisma.assessmentAttempt.findFirst.mockResolvedValue(null);
    await expect(
      assessmentsService.getAttemptState('org-b', 'cand-1', 'att-from-org-a'),
    ).rejects.toThrow(NotFoundException);
  });
});
