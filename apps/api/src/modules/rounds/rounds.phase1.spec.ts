import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  INestApplication,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import * as jwt from 'jsonwebtoken';
import { PrismaService } from '../../database/prisma.service';
import { RoundsService } from './rounds.service';
import { RoundsController } from './rounds.controller';
import { RoundProgressionService } from './round-progression.service';
import {
  CandidateRoundProgressionController,
  StaffRoundProgressionController,
} from './round-progression.controller';

function createMockPrisma() {
  const tx: any = {
    roundTemplate: {
      deleteMany: jest.fn(),
      upsert: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
    candidateRound: {
      createMany: jest.fn(),
      updateMany: jest.fn(),
      findFirst: jest.fn(),
    },
    application: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
  };

  const prisma: any = {
    ...tx,
    job: { findFirst: jest.fn() },
    user: { findMany: jest.fn() },
    userRole: { findMany: jest.fn() },
    roundTemplate: { ...tx.roundTemplate },
    candidateRound: { ...tx.candidateRound, count: jest.fn() },
    application: { ...tx.application },
    $transaction: jest.fn(async (cb: (client: any) => Promise<any>) => cb(tx)),
    _tx: tx,
  };
  return prisma;
}

describe('Phase 1: Rounds Foundation & Org Isolation', () => {
  let prisma: ReturnType<typeof createMockPrisma>;
  let roundsService: RoundsService;
  let progressionService: RoundProgressionService;

  beforeEach(() => {
    prisma = createMockPrisma();
    roundsService = new RoundsService(prisma as unknown as PrismaService);
    progressionService = new RoundProgressionService(prisma as unknown as PrismaService);
  });

  // ─── 1. State machine transition() & CAS ─────────────────────────────────

  describe('RoundProgressionService.transition()', () => {
    it('performs compare-and-set updateMany with id, orgId, and old status', async () => {
      const round = { id: 'cr-1', orgId: 'org-a', status: 'unlocked' };
      const updatedRow = { ...round, status: 'in_progress', updatedBy: 'cand-1' };
      prisma.candidateRound.updateMany.mockResolvedValue({ count: 1 });
      prisma.candidateRound.findFirst.mockResolvedValue(updatedRow);

      const res = await progressionService.transition(round, 'in_progress', {
        actor: 'cand-1',
      });

      expect(prisma.candidateRound.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'cr-1', orgId: 'org-a', status: 'unlocked' },
          data: expect.objectContaining({
            status: 'in_progress',
            updatedBy: 'cand-1',
          }),
        }),
      );
      expect(res.status).toBe('in_progress');
    });

    it('throws 400 BadRequestException on invalid transition (locked -> passed)', async () => {
      const round = { id: 'cr-1', orgId: 'org-a', status: 'locked' };
      await expect(
        progressionService.transition(round, 'passed'),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.candidateRound.updateMany).not.toHaveBeenCalled();
    });

    it('throws 409 ConflictException when concurrent update causes count !== 1', async () => {
      const round = { id: 'cr-1', orgId: 'org-a', status: 'unlocked' };
      prisma.candidateRound.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        progressionService.transition(round, 'in_progress'),
      ).rejects.toThrow(ConflictException);
    });
  });

  // ─── 2. applyOutcome() & onFail rules ────────────────────────────────────

  describe('RoundProgressionService.applyOutcome()', () => {
    const baseRound: any = {
      id: 'cr-1',
      orgId: 'org-a',
      applicationId: 'app-1',
      roundTemplateId: 'rt-1',
      candidateId: 'cand-1',
      status: 'passed',
    };

    it('marks application shortlisted on passed gate round and unlocks round 2', async () => {
      const template = {
        jobId: 'job-1',
        roundNumber: 1,
        isShortlistGate: true,
        onFail: 'reject',
      };
      prisma.candidateRound.findFirst
        .mockResolvedValueOnce({ ...baseRound, status: 'passed' }) // checkShortlistGate
        .mockResolvedValueOnce({ id: 'cr-2', orgId: 'org-a', status: 'locked' }) // unlockNextRound lookup
        .mockResolvedValueOnce({ id: 'cr-2', orgId: 'org-a', status: 'unlocked' }); // fresh after CAS
      prisma.application.findFirst.mockResolvedValue({ id: 'app-1', orgId: 'org-a', jobId: 'job-1' });
      prisma.roundTemplate.findFirst.mockResolvedValue({ id: 'rt-2', roundNumber: 2 });
      prisma.candidateRound.updateMany.mockResolvedValue({ count: 1 });

      await progressionService.applyOutcome('org-a', baseRound, template, 'staff-1');

      expect(prisma.application.updateMany).toHaveBeenCalledWith({
        where: { id: 'app-1', orgId: 'org-a' },
        data: { status: 'shortlisted' },
      });
      expect(prisma.candidateRound.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'cr-2', orgId: 'org-a', status: 'locked' },
          data: expect.objectContaining({ status: 'unlocked' }),
        }),
      );
    });

    it('applies onFail: hold without unlocking next round', async () => {
      const failedRound = { ...baseRound, status: 'failed' };
      const template = {
        jobId: 'job-1',
        roundNumber: 1,
        isShortlistGate: false,
        onFail: 'hold',
      };

      await progressionService.applyOutcome('org-a', failedRound, template, 'staff-1');

      expect(prisma.application.updateMany).toHaveBeenCalledWith({
        where: { id: 'app-1', orgId: 'org-a' },
        data: { status: 'on_hold' },
      });
    });

    it('applies onFail: continue by unlocking next round despite failure', async () => {
      const failedRound = { ...baseRound, status: 'failed' };
      const template = {
        jobId: 'job-1',
        roundNumber: 1,
        isShortlistGate: false,
        onFail: 'continue',
      };
      prisma.application.findFirst.mockResolvedValue({ id: 'app-1', orgId: 'org-a', jobId: 'job-1' });
      prisma.roundTemplate.findFirst.mockResolvedValue({ id: 'rt-2', roundNumber: 2 });
      prisma.candidateRound.findFirst
        .mockResolvedValueOnce({ id: 'cr-2', orgId: 'org-a', status: 'locked' })
        .mockResolvedValueOnce({ id: 'cr-2', orgId: 'org-a', status: 'unlocked' });
      prisma.candidateRound.updateMany.mockResolvedValue({ count: 1 });

      await progressionService.applyOutcome('org-a', failedRound, template, 'staff-1');

      expect(prisma.application.updateMany).not.toHaveBeenCalled();
      expect(prisma.candidateRound.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'cr-2', orgId: 'org-a', status: 'locked' },
          data: expect.objectContaining({ status: 'unlocked' }),
        }),
      );
    });
  });

  // ─── 3. Candidate guards & Org Isolation ─────────────────────────────────

  describe('Candidate guards & orgId isolation', () => {
    it('blocks startRound when application is suspicious_duplicate', async () => {
      prisma.candidateRound.findFirst.mockResolvedValue({
        id: 'cr-1',
        orgId: 'org-a',
        applicationId: 'app-1',
        status: 'locked',
        availableFrom: null,
        roundTemplate: { fixedDate: null },
      });
      prisma.application.findFirst.mockResolvedValue({
        id: 'app-1',
        orgId: 'org-a',
        status: 'suspicious_duplicate',
      });

      await expect(
        progressionService.startRound('org-a', 'cand-1', 'rt-1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('blocks startRound when availableFrom is in the future (403)', async () => {
      const future = new Date(Date.now() + 60 * 60 * 1000);
      prisma.candidateRound.findFirst.mockResolvedValue({
        id: 'cr-1',
        orgId: 'org-a',
        applicationId: 'app-1',
        status: 'unlocked',
        availableFrom: future,
        roundTemplate: { fixedDate: future },
      });
      prisma.application.findFirst.mockResolvedValue({
        id: 'app-1',
        orgId: 'org-a',
        status: 'applied',
      });

      await expect(
        progressionService.startRound('org-a', 'cand-1', 'rt-1'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('returns 404 when Org A candidate queries Org B applicationId', async () => {
      prisma.application.findFirst.mockResolvedValue(null);

      await expect(
        progressionService.listMyRounds('org-a', 'cand-1', 'app-from-org-b'),
      ).rejects.toThrow(NotFoundException);

      expect(prisma.application.findFirst).toHaveBeenCalledWith({
        where: { id: 'app-from-org-b', candidateId: 'cand-1', orgId: 'org-a' },
      });
    });
  });

  // ─── 4. RoundsService: validation, safe upsert, ensureCandidateRounds ───

  describe('RoundsService.defineSequence() & ensureCandidateRounds()', () => {
    it('rejects group_discussion with candidateMode single', async () => {
      prisma.job.findFirst.mockResolvedValue({ id: 'job-1', orgId: 'org-a' });

      await expect(
        roundsService.defineSequence('org-a', 'job-1', {
          rounds: [
            {
              roundNumber: 1,
              roundName: 'GD',
              roundType: 'group_discussion',
              isAiOnly: false,
              candidateMode: 'single',
              isShortlistGate: true,
              assignedInterviewerIds: ['u-1'],
            },
          ],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects deleting existing round once CandidateRound rows exist', async () => {
      prisma.job.findFirst.mockResolvedValue({ id: 'job-1', orgId: 'org-a' });
      prisma.user.findMany.mockResolvedValue([{ id: 'u-1' }]);
      prisma.roundTemplate.findMany.mockResolvedValue([
        { id: 'rt-1', roundNumber: 1, roundType: 'aptitude', candidateMode: 'single' },
        { id: 'rt-2', roundNumber: 2, roundType: 'technical_interview', candidateMode: 'single' },
      ]);
      prisma.candidateRound.count.mockResolvedValue(3);

      await expect(
        roundsService.defineSequence('org-a', 'job-1', {
          rounds: [
            {
              roundNumber: 1,
              roundName: 'Aptitude',
              roundType: 'aptitude',
              isShortlistGate: true,
              fixedDate: '2027-01-15T09:00:00.000Z',
            },
          ],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('allows safe upsert of roundName/onFail once CandidateRound rows exist', async () => {
      prisma.job.findFirst.mockResolvedValue({ id: 'job-1', orgId: 'org-a' });
      prisma.roundTemplate.findMany.mockResolvedValue([
        { id: 'rt-1', roundNumber: 1, roundType: 'aptitude', candidateMode: 'single' },
      ]);
      prisma.candidateRound.count.mockResolvedValue(2);
      prisma._tx.roundTemplate.upsert.mockResolvedValue({
        id: 'rt-1',
        roundNumber: 1,
        roundName: 'Updated Aptitude',
      });
      prisma._tx.application.findMany.mockResolvedValue([]);

      const res = await roundsService.defineSequence('org-a', 'job-1', {
        rounds: [
          {
            roundNumber: 1,
            roundName: 'Updated Aptitude',
            roundType: 'aptitude',
            isShortlistGate: true,
            onFail: 'hold',
            allowSkip: false,
            fixedDate: '2027-01-15T09:00:00.000Z',
          },
        ],
      });

      expect(res.count).toBe(1);
      expect(prisma._tx.roundTemplate.upsert).toHaveBeenCalledTimes(1);
    });

    it('ensureCandidateRounds locks all rounds for suspicious_duplicate applications', async () => {
      prisma.roundTemplate.findMany.mockResolvedValue([
        { id: 'rt-1', roundNumber: 1, fixedDate: new Date('2027-01-15T09:00:00Z') },
        { id: 'rt-2', roundNumber: 2, fixedDate: null },
      ]);

      await roundsService.ensureCandidateRounds({
        id: 'app-dup',
        orgId: 'org-a',
        jobId: 'job-1',
        candidateId: 'cand-dup',
        status: 'suspicious_duplicate',
      });

      expect(prisma.candidateRound.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ roundTemplateId: 'rt-1', status: 'locked' }),
          expect.objectContaining({ roundTemplateId: 'rt-2', status: 'locked' }),
        ],
        skipDuplicates: true,
      });
    });
  });

  // ─── 5. HTTP Controller + Guards + ValidationPipe (Supertest) ─────────────

  describe('HTTP Controllers & Guards (Supertest)', () => {
    let app: INestApplication;
    const mockRoundsService = {
      defineSequence: jest.fn().mockResolvedValue({ count: 1 }),
      listByJob: jest.fn().mockResolvedValue([]),
    };
    const mockProgressionService = {
      listMyRounds: jest.fn().mockResolvedValue([]),
      startRound: jest.fn().mockResolvedValue({ id: 'cr-1', status: 'in_progress' }),
      completeAiRound: jest.fn(),
      evaluateHumanRound: jest.fn(),
      listRoundProgressByJob: jest.fn(),
    };

    beforeAll(async () => {
      process.env.CANDIDATE_SESSION_SECRET = 'test-candidate-secret';
      process.env.JWT_ACCESS_SECRET = 'test-jwt-secret';

      const moduleRef = await Test.createTestingModule({
        controllers: [
          RoundsController,
          CandidateRoundProgressionController,
          StaffRoundProgressionController,
        ],
        providers: [
          { provide: RoundsService, useValue: mockRoundsService },
          { provide: RoundProgressionService, useValue: mockProgressionService },
          { provide: PrismaService, useValue: prisma },
        ],
      }).compile();

      app = moduleRef.createNestApplication();
      app.useGlobalPipes(
        new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
      );
      await app.init();
    });

    afterAll(async () => {
      await app.close();
    });

    it('passes orgId and candidateId from CandidateAuthGuard token to listMyRounds', async () => {
      const token = jwt.sign(
        { candidateId: 'cand-99', orgId: 'org-xyz', type: 'candidate' },
        process.env.CANDIDATE_SESSION_SECRET as string,
      );

      await request(app.getHttpServer())
        .get('/candidate/rounds?applicationId=app-77')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(mockProgressionService.listMyRounds).toHaveBeenCalledWith(
        'org-xyz',
        'cand-99',
        'app-77',
      );
    });

    it('rejects unknown DTO fields on POST /jobs/:jobId/rounds (forbidNonWhitelisted)', async () => {
      const token = jwt.sign(
        { sub: 'user-1', orgId: 'org-xyz', role: 'recruiter' },
        process.env.JWT_ACCESS_SECRET as string,
      );

      await request(app.getHttpServer())
        .post('/jobs/job-1/rounds')
        .set('Authorization', `Bearer ${token}`)
        .send({
          rounds: [
            {
              roundNumber: 1,
              roundName: 'Aptitude',
              roundType: 'aptitude',
              isShortlistGate: true,
              fixedDate: '2027-01-15T09:00:00.000Z',
              hackerField: true,
            },
          ],
        })
        .expect(400);
    });
  });
});
