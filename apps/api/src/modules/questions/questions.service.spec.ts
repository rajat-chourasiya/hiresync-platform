import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { GeminiService } from '../ai/providers/gemini.service';
import { CodeExecutionService } from '../code-execution/code-execution.service';
import { EmailService } from '../email/email.service';
import { InterviewsService } from '../interviews/interviews.service';
import { QuestionsService } from './questions.service';

describe('QuestionsService (AI Question Set Generation)', () => {
  let service: QuestionsService;
  let prisma: any;
  let gemini: { generate: jest.Mock };
  let emailService: { sendQuestionsReadyForReview: jest.Mock };
  let interviewsService: { generateQuestionsReviewLink: jest.Mock };

  beforeEach(() => {
    prisma = {
      interview: { findFirst: jest.fn() },
      aiResumeAnalysis: { findFirst: jest.fn() },
      application: { findFirst: jest.fn() },
      aiGeneratedQuestionSet: {
        findUnique: jest.fn(),
        create: jest.fn(),
      },
      job: { findUnique: jest.fn() },
      user: { findUnique: jest.fn() },
      candidateProfile: { findUnique: jest.fn() },
    };

    gemini = { generate: jest.fn() };
    emailService = { sendQuestionsReadyForReview: jest.fn().mockResolvedValue(undefined) };
    interviewsService = {
      generateQuestionsReviewLink: jest.fn().mockResolvedValue('https://app/review'),
    };

    service = new QuestionsService(
      prisma as unknown as PrismaService,
      gemini as unknown as GeminiService,
      {} as CodeExecutionService,
      emailService as unknown as EmailService,
      interviewsService as unknown as InterviewsService,
      undefined,
    );
  });

  it('getReadiness() returns canGenerate: true only when resume analysis is done and no set exists', async () => {
    prisma.interview.findFirst.mockResolvedValue({
      id: 'int-1',
      orgId: 'org-a',
      jobId: 'job-1',
      roundType: 'technical_interview',
      interviewerIds: ['u-1'],
    });
    prisma.aiResumeAnalysis.findFirst.mockResolvedValue({
      id: 'ana-1',
      candidateLevel: 'L3',
      tier: 'A',
      matchScore: 85,
    });
    prisma.application.findFirst.mockResolvedValue({ aiAnalysisStatus: 'done' });
    prisma.aiGeneratedQuestionSet.findUnique.mockResolvedValue(null);

    const readiness = await service.getReadiness(
      'org-a',
      'int-1',
      'cand-1',
      'rec-1',
      'recruiter',
    );

    expect(readiness.analysisReady).toBe(true);
    expect(readiness.canGenerate).toBe(true);
    expect(readiness.questionSet).toBeNull();
  });

  it('generate() rejects if resume analysis is not complete yet', async () => {
    prisma.interview.findFirst.mockResolvedValue({
      id: 'int-1',
      orgId: 'org-a',
      jobId: 'job-1',
      roundType: 'technical_interview',
      candidateIds: ['cand-1'],
      interviewerIds: ['u-1'],
    });
    prisma.aiGeneratedQuestionSet.findUnique.mockResolvedValue(null);
    prisma.aiResumeAnalysis.findFirst.mockResolvedValue(null);

    await expect(
      service.generate('org-a', 'int-1', 'cand-1', 'rec-1', 'recruiter', {
        roundType: 'technical_interview',
      } as any),
    ).rejects.toThrow(BadRequestException);
    expect(gemini.generate).not.toHaveBeenCalled();
  });

  it('generate() parses Gemini JSON (even with literal newlines) and saves draft question set', async () => {
    prisma.interview.findFirst.mockResolvedValue({
      id: 'int-1',
      orgId: 'org-a',
      jobId: 'job-1',
      roundType: 'technical_interview',
      candidateIds: ['cand-1'],
      interviewerIds: ['u-1'],
    });
    prisma.aiGeneratedQuestionSet.findUnique.mockResolvedValue(null);
    prisma.aiResumeAnalysis.findFirst.mockResolvedValue({
      id: 'ana-1',
      candidateLevel: 'L3',
      fullAnalysis: { strengths: ['Node.js'] },
    });
    prisma.job.findUnique.mockResolvedValue({
      id: 'job-1',
      title: 'Backend Engineer',
      skills: ['TypeScript', 'NestJS'],
      description: 'Build APIs',
    });
    gemini.generate.mockResolvedValue(
      '```json\n{"questions_or_problems":[{"question":"Explain NestJS DI\nwith an example"}],"interviewer_note":"Focus on DI"}\n```',
    );
    prisma.aiGeneratedQuestionSet.create.mockImplementation(async ({ data }: any) => ({
      id: 'qs-1',
      ...data,
    }));
    prisma.user.findUnique.mockResolvedValue({ email: 'rec@org.com', name: 'Recruiter' });
    prisma.candidateProfile.findUnique.mockResolvedValue({ name: 'Asha' });

    const created = await service.generate(
      'org-a',
      'int-1',
      'cand-1',
      'rec-1',
      'recruiter',
      { roundType: 'technical_interview', reviewerType: 'self' } as any,
    );

    expect(gemini.generate).toHaveBeenCalledWith(expect.any(String), { jsonMode: true });
    expect(created.status).toBe('draft');
    expect(created.roundType).toBe('technical_interview');
    expect(created.questions).toHaveLength(1);
    expect(created.reviewerId).toBe('rec-1');
  });

  it('blocks unauthorized staff from generating questions', async () => {
    prisma.interview.findFirst.mockResolvedValue({
      id: 'int-1',
      orgId: 'org-a',
      jobId: 'job-1',
      candidateIds: ['cand-1'],
      interviewerIds: ['other-interviewer'],
    });

    await expect(
      service.generate('org-a', 'int-1', 'cand-1', 'int-user-2', 'interviewer', {} as any),
    ).rejects.toThrow(ForbiddenException);
  });
});
