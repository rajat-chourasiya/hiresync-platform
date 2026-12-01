import { Injectable, Logger } from '@nestjs/common';
import { GeminiService } from '../ai/providers/gemini.service';
import {
  buildCodingGradingPrompt,
  CodingProblemInput,
} from './prompts/grading.prompt';

export interface AdvisoryCodingGrade {
  correctnessScore: number;
  approachScore: number;
  passed: boolean;
  aiCodeSuspicion: 'low' | 'medium' | 'high';
  suspicionReason: string;
  feedback: string;
}

@Injectable()
export class RoundGradingService {
  private readonly logger = new Logger(RoundGradingService.name);

  constructor(private readonly gemini: GeminiService) {}

  /**
   * Produces advisory AI grading signals for a coding submission.
   * Part 4 uses deterministic test-case grading as the authoritative score
   * and attaches these signals as advisory metadata.
   */
  async gradeCodingSubmission(
    problem: CodingProblemInput | string,
    candidateCode: string,
    executionOutput: unknown,
  ): Promise<AdvisoryCodingGrade | null> {
    if (!candidateCode?.trim()) {
      return {
        correctnessScore: 0,
        approachScore: 0,
        passed: false,
        aiCodeSuspicion: 'low',
        suspicionReason: 'No code submitted',
        feedback: 'No code was submitted for this problem.',
      };
    }

    const prompt = buildCodingGradingPrompt(
      problem,
      candidateCode,
      executionOutput,
    );

    try {
      const raw = await this.gemini.generate(prompt, { jsonMode: true });
      const cleaned = raw
        .replace(/^```json\s*/i, '')
        .replace(/```\s*$/, '')
        .trim();
      const parsed = JSON.parse(cleaned) as Partial<AdvisoryCodingGrade>;

      const suspicion =
        parsed.aiCodeSuspicion === 'high' ||
        parsed.aiCodeSuspicion === 'medium' ||
        parsed.aiCodeSuspicion === 'low'
          ? parsed.aiCodeSuspicion
          : 'low';

      return {
        correctnessScore:
          typeof parsed.correctnessScore === 'number'
            ? Math.max(0, Math.min(100, Math.round(parsed.correctnessScore)))
            : 0,
        approachScore:
          typeof parsed.approachScore === 'number'
            ? Math.max(0, Math.min(100, Math.round(parsed.approachScore)))
            : 0,
        passed: Boolean(parsed.passed),
        aiCodeSuspicion: suspicion,
        suspicionReason: String(parsed.suspicionReason ?? ''),
        feedback: String(parsed.feedback ?? ''),
      };
    } catch (err) {
      this.logger.warn(
        `Advisory coding grading failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }
}
