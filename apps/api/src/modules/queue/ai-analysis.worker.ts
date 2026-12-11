import { UnrecoverableError, Worker } from 'bullmq';
import { Logger } from '@nestjs/common';
import { aiAnalysisConnection } from './ai-analysis.queue';
import { PrismaClient } from '@prisma/client';
import { GoogleGenerativeAI } from '@google/generative-ai';
import axios from 'axios';
import { RESUME_MATCH_SYSTEM_PROMPT, buildJobDescriptionBlock } from '../ai/prompts/resume-match-v3.prompt';
import { generateWithFallback } from '../../common/helpers/gemini-fallback';
import { signCloudinaryAssetUrl } from '../../common/helpers/cloudinary-url';

const logger = new Logger('AiAnalysisWorker');
const prisma = new PrismaClient();
const gemini = new GoogleGenerativeAI(process.env.GEMINI_API_KEY as string);

async function fetchResumeAsBase64(resumeUrl: string): Promise<string> {
  const signedUrl = signCloudinaryAssetUrl(null, resumeUrl, 300);
  const response = await axios.get(signedUrl, { responseType: 'arraybuffer' });
  return Buffer.from(response.data).toString('base64');
}

export const aiAnalysisWorker = new Worker(
  'ai-analysis',
  async (job) => {
    const { applicationId, orgId } = job.data as { applicationId: string; orgId?: string };

    if (!orgId) {
      logger.error(`Rejecting ai-analysis job ${job.id}: missing orgId for application ${applicationId}`);
      throw new UnrecoverableError('Missing orgId in ai-analysis job payload');
    }

    const existing = await prisma.aiResumeAnalysis.findFirst({
      where: { applicationId, orgId },
    });
    if (existing) {
      logger.log(`Skipping ${applicationId} — already analyzed`);
      return;
    }

    const application = await prisma.application.findFirst({
      where: { id: applicationId, orgId },
      include: { job: true, candidate: true },
    });
    if (!application || application.job.orgId !== orgId || application.candidate.orgId !== orgId) {
      logger.error(`Org isolation mismatch or missing application ${applicationId} for org ${orgId}`);
      await prisma.auditLog.create({
        data: {
          orgId,
          action: 'worker.org_isolation_blocked',
          resourceType: 'Application',
          resourceId: applicationId,
          metadata: { queue: 'ai-analysis', jobId: job.id ?? null },
        },
      }).catch(() => undefined);
      throw new UnrecoverableError(`Application ${applicationId} not found in org ${orgId}`);
    }

    await prisma.application.updateMany({
      where: { id: applicationId, orgId },
      data: { aiAnalysisStatus: 'processing' },
    });

    const resumeBase64 = await fetchResumeAsBase64(application.candidate.resumeUrl as string);
    const jdBlock = buildJobDescriptionBlock(application.job.title, application.job.description, application.job.skills);

    const responseText = await generateWithFallback(gemini, [
      { text: RESUME_MATCH_SYSTEM_PROMPT },
      { text: jdBlock },
      { inlineData: { mimeType: 'application/pdf', data: resumeBase64 } },
    ]);

    const cleaned = responseText.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(cleaned);

    if (typeof parsed.matchScore !== 'number' || !parsed.tier) {
      throw new Error('AI response missing required fields (matchScore/tier)');
    }

    await prisma.aiResumeAnalysis.create({
      data: {
        orgId: application.orgId,
        jobId: application.jobId,
        candidateId: application.candidateId,
        applicationId: application.id,
        modelProvider: 'google',
        modelName: process.env.GEMINI_MODEL_PRIMARY as string,
        promptVersion: 'resume-match-v3',
        matchScore: parsed.matchScore,
        tier: parsed.tier,
        candidateLevel: parsed.candidateLevel ?? null,
        roleCategory: parsed.roleCategory ?? null,
        experienceMode: parsed.experienceMode ?? null,
        relevantExperienceMonths: parsed.experience?.relevantMonths ?? null,
        totalExperienceMonths: parsed.experience?.totalMonths ?? null,
        reviewStatus: 'pending',
        fullAnalysis: parsed,
      },
    });

    await prisma.application.updateMany({
      where: { id: applicationId, orgId },
      data: { aiAnalysisStatus: 'done' },
    });
  },
  { connection: aiAnalysisConnection, concurrency: 3 },
);

aiAnalysisWorker.on('failed', async (job, err) => {
  logger.error(`Job ${job?.id} failed: ${err.message}`);
  if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
    const { applicationId, orgId } = job.data as { applicationId: string; orgId?: string };
    if (orgId) {
      await prisma.application.updateMany({
        where: { id: applicationId, orgId },
        data: { aiAnalysisStatus: 'failed' },
      });
    }
  }
});