/** Valid round types across the platform */
export const VALID_ROUND_TYPES = [
  'coding',
  'aptitude',
  'english',
  'technical_interview',
  'system_design',
  'behavioral',
  'group_discussion',
  'hr_round',
  'hiring_manager_final',
] as const;

/** AI-only rounds — isAiOnly is forced true for these */
export const AI_ONLY_ROUND_TYPES: string[] = ['coding', 'aptitude', 'english'];

/** Panel approval rules */
export const VALID_APPROVAL_RULES = [
  'ALL_MUST_APPROVE',
  'ANY_ONE_APPROVES',
  'MAJORITY',
] as const;

/** Interview modes */
export const VALID_INTERVIEW_MODES = ['single', 'panel'] as const;

export type RoundType = typeof VALID_ROUND_TYPES[number];
export type ApprovalRule = typeof VALID_APPROVAL_RULES[number];
export type InterviewMode = typeof VALID_INTERVIEW_MODES[number];
