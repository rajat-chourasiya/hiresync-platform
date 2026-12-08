import { QUESTION_GENERATOR_SYSTEM_PROMPT } from '../../questions/prompts/question-generator.prompt';

export function buildQuestionBankPrompt(params: {
  jobTitle: string;
  skills: string[];
  description?: string | null;
  roundType: string;
  category?: string | null;
  difficulty: string;
  count: number;
  existingTitles: string[];
}): string {
  const avoidBlock =
    params.existingTitles.length > 0
      ? `\nDo NOT repeat or closely paraphrase any of these existing titles/questions:\n- ${params.existingTitles.slice(0, 50).join('\n- ')}\n`
      : '';

  const isCoding = params.roundType === 'coding' || params.category === 'coding';
  const formatHint = isCoding
    ? `Each item in "questions_or_problems" must be a coding problem object with: title, description, input_format, output_format, constraints, difficulty, example_test_cases (array of {input, expected_output}), hidden_test_cases (array of {input, expected_output}), and reference_solution ({language: "python", code: "..."}).`
    : `Each item in "questions_or_problems" must be an MCQ object with: question, options (array of exactly 4 non-empty strings), correct_option_index (integer 0..3), difficulty, and explanation.`;

  return `${QUESTION_GENERATOR_SYSTEM_PROMPT}

Note: There is NO individual candidate profile — generate reusable question-bank items for all applicants of this role.
Return JSON with key "questions_or_problems" containing exactly ${params.count} items.
${formatHint}

Job Title: ${params.jobTitle}
Skills: ${params.skills.join(', ')}
Description: ${params.description ?? ''}
Round Type: ${params.roundType}
Category: ${params.category ?? params.roundType}
Difficulty: ${params.difficulty}${avoidBlock}`;
}
