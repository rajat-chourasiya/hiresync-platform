import { Queue } from 'bullmq';
import { aiAnalysisConnection } from './ai-analysis.queue';

let sectionTimeoutQueueInstance: Queue | null = null;
let assessmentGradingQueueInstance: Queue | null = null;

export function getSectionTimeoutQueue(): Queue | null {
  if (!process.env.REDIS_URL) return null;
  if (!sectionTimeoutQueueInstance) {
    sectionTimeoutQueueInstance = new Queue('section-timeout', {
      connection: aiAnalysisConnection,
    });
  }
  return sectionTimeoutQueueInstance;
}

export function getAssessmentGradingQueue(): Queue | null {
  if (!process.env.REDIS_URL) return null;
  if (!assessmentGradingQueueInstance) {
    assessmentGradingQueueInstance = new Queue('assessment-grading', {
      connection: aiAnalysisConnection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: true,
        removeOnFail: 100,
      },
    });
  }
  return assessmentGradingQueueInstance;
}

export async function enqueueSectionTimeout(
  payload: { orgId: string; sectionAttemptId: string },
  delayMs: number,
) {
  const q = getSectionTimeoutQueue();
  if (!q) return;
  await q
    .add('timeout', payload, {
      delay: Math.max(0, delayMs),
      jobId: `timeout-${payload.sectionAttemptId}`,
      removeOnComplete: true,
      removeOnFail: 50,
    })
    .catch(() => undefined);
}

export async function enqueueAssessmentGrading(payload: {
  orgId: string;
  attemptId: string;
}) {
  const q = getAssessmentGradingQueue();
  if (!q) return;
  await q
    .add('grade', payload, {
      jobId: `grade-${payload.attemptId}`,
    })
    .catch(() => undefined);
}
