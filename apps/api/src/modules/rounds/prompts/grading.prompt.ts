export const CODING_GRADING_PROMPT = `You are a strict technical interviewer evaluating a candidate's coding submission.
Return ONLY valid JSON matching this exact schema:
{
  "correctnessScore": <integer 0..100>,
  "approachScore": <integer 0..100>,
  "passed": <boolean>,
  "aiCodeSuspicion": <"low" | "medium" | "high">,
  "suspicionReason": <string>,
  "feedback": <string>
}

Scoring rules:
- correctnessScore: how accurately the code solves the problem and handles edge cases based on the execution output and logic.
- approachScore: time/space complexity, clarity, and idiomatic code structure.
- passed: true if the solution demonstrates a valid working approach and reasonable correctness; false otherwise.
- aiCodeSuspicion: estimate whether the code looks verbatim AI-generated or hardcoded ("low", "medium", or "high"), with a concise suspicionReason.
- feedback: 2-3 sentences of specific, constructive technical feedback.`;

export interface CodingProblemInput {
  title?: string;
  description?: string;
  constraints?: string;
  difficulty?: string;
  [key: string]: unknown;
}

export function buildCodingGradingPrompt(
  problem: CodingProblemInput | string,
  candidateCode: string,
  executionOutput: unknown,
): string {
  const problemText =
    typeof problem === 'string' ? problem : JSON.stringify(problem, null, 2);
  const execText =
    typeof executionOutput === 'string'
      ? executionOutput
      : JSON.stringify(executionOutput ?? null, null, 2);

  return `${CODING_GRADING_PROMPT}

--- PROBLEM ---
${problemText}

--- CANDIDATE CODE ---
${candidateCode}

--- EXECUTION OUTPUT ---
${execText}`;
}
