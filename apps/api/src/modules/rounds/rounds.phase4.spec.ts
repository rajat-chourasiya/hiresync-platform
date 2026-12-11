import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { RoundProgressionService } from './round-progression.service';
import { hasPermission } from '../../common/constants/permissions';

function createMockPrisma() {
  const tx: any = {
    application: { findFirst: jest.fn(), updateMany: jest.fn() },
    roundTemplate: { findMany: jest.fn() },
    candidateRound: { findMany: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() },
    auditLog: { create: jest.fn() },
  };
  return {
    ...tx,
    $transaction: jest.fn(async (cb: (client: any) => Promise<any>) => cb(tx)),
    _tx: tx,
  };
}

describe('Phase 4: Recruiter Overrides (jump-to & reopen)', () => {
  let prisma: ReturnType<typeof createMockPrisma>;
  let service: RoundProgressionService;

  beforeEach(() => {
    prisma = createMockPrisma();
    service = new RoundProgressionService(prisma as unknown as PrismaService);
  });

  it('grants rounds.override to recruiter and org_admin, denies interviewer', () => {
    expect(hasPermission('org_admin', 'rounds.override')).toBe(true);
    expect(hasPermission('recruiter', 'rounds.override')).toBe(true);
    expect(hasPermission('interviewer', 'rounds.override')).toBe(false);
  });

  it('jumpToRound skips Round 1, unlocks Round 2, and writes AuditLog', async () => {
    prisma._tx.application.findFirst.mockResolvedValue({
      id: 'app-1',
      orgId: 'org-a',
      jobId: 'job-1',
      status: 'applied',
    });
    prisma._tx.roundTemplate.findMany.mockResolvedValue([
      { id: 'rt-1', roundNumber: 1, roundName: 'Aptitude', allowSkip: true, isShortlistGate: false },
      { id: 'rt-2', roundNumber: 2, roundName: 'Technical', allowSkip: true, isShortlistGate: true },
    ]);
    prisma._tx.candidateRound.findMany.mockResolvedValue([
      { id: 'cr-1', orgId: 'org-a', roundTemplateId: 'rt-1', status: 'unlocked' },
      { id: 'cr-2', orgId: 'org-a', roundTemplateId: 'rt-2', status: 'locked' },
    ]);
    prisma._tx.candidateRound.updateMany.mockResolvedValue({ count: 1 });
    prisma._tx.candidateRound.findFirst
      .mockResolvedValueOnce({ id: 'cr-1', orgId: 'org-a', status: 'skipped' })
      .mockResolvedValueOnce({ id: 'cr-2', orgId: 'org-a', status: 'unlocked' });

    const res = await service.jumpToRound(
      'org-a',
      'app-1',
      { targetRoundNumber: 2, reason: 'Referral fast-track' },
      'rec-1',
    );

    expect(res.skippedRoundNumbers).toEqual([1]);
    expect(res.targetRound.status).toBe('unlocked');
    expect(prisma._tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'candidate_round.overridden',
          resourceId: 'app-1',
        }),
      }),
    );
  });

  it('jumpToRound rejects skipping a gate round without promoteToShortlisted: true', async () => {
    prisma._tx.application.findFirst.mockResolvedValue({
      id: 'app-1',
      orgId: 'org-a',
      jobId: 'job-1',
      status: 'applied',
    });
    prisma._tx.roundTemplate.findMany.mockResolvedValue([
      { id: 'rt-1', roundNumber: 1, roundName: 'Gate', allowSkip: true, isShortlistGate: true },
      { id: 'rt-2', roundNumber: 2, roundName: 'HR', allowSkip: true, isShortlistGate: false },
    ]);
    prisma._tx.candidateRound.findMany.mockResolvedValue([
      { id: 'cr-1', orgId: 'org-a', roundTemplateId: 'rt-1', status: 'unlocked' },
      { id: 'cr-2', orgId: 'org-a', roundTemplateId: 'rt-2', status: 'locked' },
    ]);
    prisma._tx.candidateRound.updateMany.mockResolvedValue({ count: 1 });
    prisma._tx.candidateRound.findFirst.mockResolvedValueOnce({
      id: 'cr-1',
      orgId: 'org-a',
      status: 'skipped',
    });

    await expect(
      service.jumpToRound(
        'org-a',
        'app-1',
        { targetRoundNumber: 2, reason: 'Fast-track' },
        'rec-1',
      ),
    ).rejects.toThrow(/promoteToShortlisted/);
  });

  it('jumpToRound blocks waiving a round with allowSkip: false', async () => {
    prisma._tx.application.findFirst.mockResolvedValue({
      id: 'app-1',
      orgId: 'org-a',
      jobId: 'job-1',
      status: 'applied',
    });
    prisma._tx.roundTemplate.findMany.mockResolvedValue([
      { id: 'rt-1', roundNumber: 1, roundName: 'Mandatory Check', allowSkip: false, isShortlistGate: false },
      { id: 'rt-2', roundNumber: 2, roundName: 'HR', allowSkip: true, isShortlistGate: false },
    ]);
    prisma._tx.candidateRound.findMany.mockResolvedValue([
      { id: 'cr-1', orgId: 'org-a', roundTemplateId: 'rt-1', status: 'unlocked' },
      { id: 'cr-2', orgId: 'org-a', roundTemplateId: 'rt-2', status: 'locked' },
    ]);

    await expect(
      service.jumpToRound(
        'org-a',
        'app-1',
        { targetRoundNumber: 2, reason: 'Skip' },
        'rec-1',
      ),
    ).rejects.toThrow(/allowSkip=false/);
  });

  it('reopenRound returns failed round to unlocked, restores rejected application, and writes AuditLog', async () => {
    prisma._tx.application.findFirst.mockResolvedValue({
      id: 'app-1',
      orgId: 'org-a',
      status: 'rejected',
    });
    prisma._tx.candidateRound.findMany.mockResolvedValue([
      {
        id: 'cr-1',
        orgId: 'org-a',
        status: 'failed',
        interviewId: 'int-1',
        roundTemplate: { roundNumber: 1 },
      },
      {
        id: 'cr-2',
        orgId: 'org-a',
        status: 'locked',
        interviewId: null,
        roundTemplate: { roundNumber: 2 },
      },
    ]);
    prisma._tx.candidateRound.updateMany.mockResolvedValue({ count: 1 });
    prisma._tx.candidateRound.findFirst.mockResolvedValue({
      id: 'cr-1',
      orgId: 'org-a',
      status: 'unlocked',
    });

    const reopened = await service.reopenRound(
      'org-a',
      'app-1',
      1,
      'Network dropped during test',
      'rec-1',
    );

    expect(reopened.status).toBe('unlocked');
    expect(prisma._tx.application.updateMany).toHaveBeenCalledWith({
      where: { id: 'app-1', orgId: 'org-a' },
      data: { status: 'applied' },
    });
    expect(prisma._tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'candidate_round.reopened' }),
      }),
    );
  });

  it('reopenRound blocks when a later round is already in_progress', async () => {
    prisma._tx.application.findFirst.mockResolvedValue({
      id: 'app-1',
      orgId: 'org-a',
      status: 'applied',
    });
    prisma._tx.candidateRound.findMany.mockResolvedValue([
      { id: 'cr-1', orgId: 'org-a', status: 'passed', roundTemplate: { roundNumber: 1 } },
      { id: 'cr-2', orgId: 'org-a', status: 'in_progress', roundTemplate: { roundNumber: 2 } },
    ]);

    await expect(
      service.reopenRound('org-a', 'app-1', 1, 'Retry', 'rec-1'),
    ).rejects.toThrow(BadRequestException);
  });
});
