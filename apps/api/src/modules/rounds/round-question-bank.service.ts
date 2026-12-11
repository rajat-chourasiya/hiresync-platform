import {
  Injectable,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { Prisma, RoundTemplate } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { GeminiService } from '../ai/providers/gemini.service';
import { ProblemVerifierService } from '../code-execution/problem-verifier.service';
import { EmailService } from '../email/email.service';
import { hasPermission } from '../../common/constants/permissions';
import { AI_ONLY_ROUND_TYPES } from './constants/round-types';
import { buildQuestionBankPrompt } from './prompts/question-bank.prompt';
import { parseAiJson } from '../../common/helpers/ai-json';
import { GenerateQuestionBankDto } from './dto/generate-question-bank.dto';
import { CreateBankQuestionDto } from './dto/create-bank-question.dto';
import { UpdateBankQuestionDto } from './dto/update-bank-question.dto';

const DEFAULT_NEEDED: Record<string, number> = {
  coding: 2,
  aptitude: 20,
  english: 15,
};

function computeContentHash(text: string): string {
  const normalized = text.toLowerCase().replace(/\s+/g, ' ').trim();
  return crypto.createHash('sha1').update(normalized).digest('hex');
}

function isValidMcq(item: any): boolean {
  return (
    item &&
    typeof item.question === 'string' &&
    item.question.trim().length > 0 &&
    Array.isArray(item.options) &&
    item.options.length === 4 &&
    item.options.every((o: unknown) => typeof o === 'string' && o.trim().length > 0) &&
    Number.isInteger(item.correct_option_index) &&
    item.correct_option_index >= 0 &&
    item.correct_option_index <= 3
  );
}

@Injectable()
export class RoundQuestionBankService {
  constructor(
    private prisma: PrismaService,
    private gemini: GeminiService,
    private verifier: ProblemVerifierService,
    @Optional() private emailService?: EmailService,
  ) {}

  private async assertCanManageBank(
    orgId: string,
    template: RoundTemplate,
    actor?: { sub: string; role: string },
  ) {
    if (!actor) return;
    if (hasPermission(actor.role, 'jobs.create')) return;
    if (template.assignedInterviewerIds?.includes(actor.sub)) return;

    const userRoles = await this.prisma.userRole.findMany({
      where: { userId: actor.sub },
      include: {
        role: { include: { permissions: { include: { permission: true } } } },
      },
    });
    const hasCustomPerm = userRoles.some((ur) =>
      ur.role.permissions.some((rp) => rp.permission.name === 'jobs.create'),
    );
    if (hasCustomPerm) return;

    throw new ForbiddenException(
      'Only recruiters/admins or interviewers assigned to this round can manage its question bank',
    );
  }

  private async notifyReviewers(
    orgId: string,
    reviewerIds: string[],
    subject: string,
    html: string,
  ) {
    if (!this.emailService || reviewerIds.length === 0) return;
    const users = await this.prisma.user.findMany({
      where: { orgId, id: { in: reviewerIds } },
      select: { email: true },
    });
    await Promise.allSettled(
      users.map((u) => this.emailService!.sendEmail(u.email, subject, html)),
    );
  }

  async assignReviewers(
    orgId: string,
    jobId: string,
    roundTemplateId: string,
    reviewerIds: string[],
  ) {
    const template = await this.loadAiTemplate(orgId, jobId, roundTemplateId);
    const uniqueIds = Array.from(new Set(reviewerIds));

    if (uniqueIds.length > 0) {
      const orgUsers = await this.prisma.user.findMany({
        where: { orgId, id: { in: uniqueIds } },
        select: { id: true },
      });
      const validIds = new Set(orgUsers.map((u) => u.id));
      const invalidIds = uniqueIds.filter((id) => !validIds.has(id));
      if (invalidIds.length > 0) {
        throw new BadRequestException('Invalid interviewer/reviewer IDs for this organization');
      }
    }

    await this.prisma.roundTemplate.updateMany({
      where: { id: roundTemplateId, jobId, orgId },
      data: { assignedInterviewerIds: uniqueIds },
    });

    await this.notifyReviewers(
      orgId,
      uniqueIds,
      `Assigned to review AI question bank: ${template.roundName}`,
      `<p>You have been assigned to review, approve, or generate questions for the AI assessment round <strong>${template.roundName}</strong>.</p>`,
    );

    return {
      roundTemplateId,
      assignedReviewerIds: uniqueIds,
    };
  }

  private async loadAiTemplate(orgId: string, jobId: string, roundTemplateId: string) {
    const template = await this.prisma.roundTemplate.findFirst({
      where: { id: roundTemplateId, jobId, orgId },
    });
    if (!template) throw new NotFoundException('RoundTemplate not found');
    if (!template.isAiOnly && !AI_ONLY_ROUND_TYPES.includes(template.roundType)) {
      throw new BadRequestException('Question bank is only available for AI-only rounds');
    }
    return template;
  }

  private async validateSectionOwnership(
    orgId: string,
    roundTemplateId: string,
    sectionId?: string,
  ) {
    if (!sectionId) return null;
    const section = await this.prisma.assessmentSection.findFirst({
      where: { id: sectionId, orgId, assessment: { roundTemplateId, orgId } },
    });
    if (!section) throw new NotFoundException('AssessmentSection not found for this round');
    return section;
  }

  async generate(
    orgId: string,
    jobId: string,
    roundTemplateId: string,
    dto: GenerateQuestionBankDto,
    actor?: { sub: string; role: string },
  ) {
    const template = await this.loadAiTemplate(orgId, jobId, roundTemplateId);
    await this.assertCanManageBank(orgId, template, actor);
    const section = await this.validateSectionOwnership(orgId, roundTemplateId, dto.sectionId);

    const job = await this.prisma.job.findFirst({ where: { id: jobId, orgId } });
    if (!job) throw new NotFoundException('Job not found');

    const isCoding =
      section?.sectionType === 'coding' ||
      (!section && template.roundType === 'coding');
    const maxPerCall = isCoding ? 5 : 20;
    const requested = Math.min(dto.count, maxPerCall);

    const existingRows = await this.prisma.roundQuestion.findMany({
      where: { roundTemplateId, orgId },
      select: { data: true },
    });
    const existingTitles = existingRows
      .map((r) => {
        const d = r.data as Record<string, any>;
        return String(d?.title ?? d?.question ?? '').trim();
      })
      .filter(Boolean);

    const difficulty =
      section?.difficulty ??
      ((template.config as any)?.difficulty as string | undefined) ??
      'Medium';

    const prompt = buildQuestionBankPrompt({
      jobTitle: job.title,
      skills: job.skills ?? [],
      description: job.description,
      roundType: isCoding ? 'coding' : template.roundType,
      category: dto.category ?? section?.category ?? template.roundType,
      difficulty,
      count: requested,
      existingTitles,
    });

    const raw = await this.gemini.generate(prompt, { jsonMode: true });
    let parsed: any;
    try {
      parsed = parseAiJson(raw);
    } catch {
      throw new BadRequestException('AI returned invalid JSON — please try again');
    }

    const items: any[] =
      parsed.questions_or_problems ??
      parsed.mcq_questions ??
      parsed.problems ??
      parsed.questions ??
      [];

    let saved = 0;
    let duplicates = 0;
    let invalid = 0;

    for (const rawItem of items) {
      let item = rawItem;
      let hashSource = '';

      if (isCoding) {
        if (!item || typeof item.title !== 'string' || !item.title.trim()) {
          invalid++;
          continue;
        }
        item = await this.verifier.verify(item);
        hashSource = item.title;
      } else {
        if (!isValidMcq(item)) {
          invalid++;
          continue;
        }
        hashSource = item.question;
      }

      const contentHash = computeContentHash(hashSource);
      try {
        await this.prisma.roundQuestion.create({
          data: {
            orgId,
            jobId,
            roundTemplateId,
            roundType: isCoding ? 'coding' : template.roundType,
            section: dto.category ?? section?.category ?? null,
            assessmentSectionId: section?.id ?? null,
            difficulty,
            data: item as Prisma.InputJsonValue,
            contentHash,
            status: 'draft',
          },
        });
        saved++;
      } catch (err: any) {
        if (err?.code === 'P2002') {
          duplicates++;
        } else {
          throw err;
        }
      }
    }

    if (saved > 0 && template.assignedInterviewerIds?.length) {
      await this.notifyReviewers(
        orgId,
        template.assignedInterviewerIds,
        `${saved} draft question(s) ready for review: ${template.roundName}`,
        `<p>${saved} new AI-generated draft question(s) were added to <strong>${template.roundName}</strong>. Please review and approve them.</p>`,
      );
    }

    return {
      requested,
      saved,
      duplicates,
      invalid,
      note:
        requested < dto.count
          ? `Capped at ${maxPerCall} items per call for ${isCoding ? 'coding' : 'MCQ'}`
          : null,
    };
  }

  async createManual(
    orgId: string,
    jobId: string,
    roundTemplateId: string,
    dto: CreateBankQuestionDto,
    actor?: { sub: string; role: string },
  ) {
    const template = await this.loadAiTemplate(orgId, jobId, roundTemplateId);
    await this.assertCanManageBank(orgId, template, actor);
    const section = await this.validateSectionOwnership(orgId, roundTemplateId, dto.sectionId);

    const isCoding =
      section?.sectionType === 'coding' ||
      (!section && template.roundType === 'coding');

    let dataToSave: any = dto.data;
    let hashSource = '';

    if (isCoding) {
      if (typeof dto.data?.title !== 'string' || !dto.data.title.trim()) {
        throw new BadRequestException('Coding question requires a non-empty title');
      }
      dataToSave = await this.verifier.verify(dto.data);
      hashSource = dto.data.title;
    } else {
      if (!isValidMcq(dto.data)) {
        throw new BadRequestException(
          'MCQ requires question, 4 non-empty options, and integer correct_option_index (0..3)',
        );
      }
      hashSource = String(dto.data.question);
    }

    const contentHash = computeContentHash(hashSource);
    return this.prisma.roundQuestion.create({
      data: {
        orgId,
        jobId,
        roundTemplateId,
        roundType: isCoding ? 'coding' : template.roundType,
        section: dto.category ?? section?.category ?? null,
        assessmentSectionId: section?.id ?? null,
        difficulty: dto.difficulty ?? section?.difficulty ?? null,
        topicTags: dto.topicTags ?? [],
        data: dataToSave as Prisma.InputJsonValue,
        contentHash,
        status: 'draft',
      },
    });
  }

  async list(
    orgId: string,
    jobId: string,
    roundTemplateId: string,
    status?: string,
    sectionId?: string,
    actor?: { sub: string; role: string },
  ) {
    const template = await this.loadAiTemplate(orgId, jobId, roundTemplateId);
    await this.assertCanManageBank(orgId, template, actor);
    return this.prisma.roundQuestion.findMany({
      where: {
        orgId,
        jobId,
        roundTemplateId,
        ...(status ? { status } : {}),
        ...(sectionId ? { assessmentSectionId: sectionId } : {}),
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  async getStatus(
    orgId: string,
    jobId: string,
    roundTemplateId: string,
    actor?: { sub: string; role: string },
  ) {
    const template = await this.loadAiTemplate(orgId, jobId, roundTemplateId);
    await this.assertCanManageBank(orgId, template, actor);
    const rows = await this.prisma.roundQuestion.groupBy({
      by: ['status'],
      where: { orgId, jobId, roundTemplateId },
      _count: { _all: true },
    });

    const countMap = new Map(rows.map((r) => [r.status, r._count._all]));
    const approved = countMap.get('approved') ?? 0;
    const draft = countMap.get('draft') ?? 0;
    const retired = countMap.get('retired') ?? 0;
    const needed =
      Number((template.config as any)?.numQuestions) ||
      DEFAULT_NEEDED[template.roundType] ||
      10;

    return {
      roundType: template.roundType,
      needed,
      approved,
      draft,
      retired,
      ready: approved >= needed,
    };
  }

  async updateQuestion(
    orgId: string,
    jobId: string,
    roundTemplateId: string,
    questionId: string,
    dto: UpdateBankQuestionDto,
    actor?: { sub: string; role: string },
  ) {
    const template = await this.loadAiTemplate(orgId, jobId, roundTemplateId);
    await this.assertCanManageBank(orgId, template, actor);
    const question = await this.prisma.roundQuestion.findFirst({
      where: { id: questionId, roundTemplateId, jobId, orgId },
    });
    if (!question) throw new NotFoundException('RoundQuestion not found');

    if (dto.data !== undefined && question.status !== 'draft') {
      throw new BadRequestException(
        'Only draft questions can be edited — retire this question and create a replacement',
      );
    }

    if (dto.assessmentSectionId) {
      await this.validateSectionOwnership(orgId, roundTemplateId, dto.assessmentSectionId);
    }

    let nextData = question.data as any;
    let nextHash = question.contentHash;

    if (dto.data !== undefined) {
      if (question.roundType === 'coding') {
        if (typeof dto.data.title !== 'string' || !dto.data.title.trim()) {
          throw new BadRequestException('Coding question requires a non-empty title');
        }
        nextData = await this.verifier.verify(dto.data);
        nextHash = computeContentHash(dto.data.title);
      } else {
        if (!isValidMcq(dto.data)) {
          throw new BadRequestException('Invalid MCQ format');
        }
        nextData = dto.data;
        nextHash = computeContentHash(String(dto.data.question));
      }
    }

    if (dto.status === 'approved' && question.roundType === 'coding') {
      const verification = nextData?.verification;
      const validStatus =
        verification?.status === 'verified' ||
        verification?.status === 'partially_verified';
      const kept = Number(verification?.kept ?? 0);
      const mismatch = verification?.statementCheck?.status === 'mismatch';

      if (!validStatus || kept < 3 || mismatch) {
        throw new BadRequestException(
          'Coding questions need at least 3 verified test cases before approval and no statementCheck mismatch',
        );
      }
    }

    await this.prisma.roundQuestion.updateMany({
      where: { id: questionId, orgId, roundTemplateId },
      data: {
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.difficulty !== undefined ? { difficulty: dto.difficulty } : {}),
        ...(dto.assessmentSectionId !== undefined
          ? { assessmentSectionId: dto.assessmentSectionId }
          : {}),
        ...(dto.data !== undefined
          ? { data: nextData as Prisma.InputJsonValue, contentHash: nextHash }
          : {}),
      },
    });

    return this.prisma.roundQuestion.findFirst({
      where: { id: questionId, orgId, roundTemplateId },
    });
  }
}
