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

/** Candidate modes */
export const VALID_CANDIDATE_MODES = ['single', 'group'] as const;

/** On-fail rules */
export const VALID_ON_FAIL_RULES = ['reject', 'hold', 'continue'] as const;

/** CandidateRound statuses */
export const VALID_ROUND_STATUSES = [
  'locked',
  'unlocked',
  'in_progress',
  'passed',
  'failed',
  'split_decision',
  'skipped',
] as const;

/** Allowed CandidateRound state transitions (Section 6) */
export const CANDIDATE_ROUND_TRANSITIONS: Record<string, string[]> = {
  locked: ['unlocked', 'skipped'],
  unlocked: ['in_progress', 'skipped'],
  in_progress: ['unlocked', 'passed', 'failed', 'split_decision'],
  split_decision: ['passed', 'failed'],
  passed: ['unlocked'],
  failed: ['unlocked'],
  skipped: [],
};

/** Inactive application statuses blocked from round actions */
export const BLOCKED_APPLICATION_STATUSES = [
  'rejected',
  'hired',
  'on_hold',
  'suspicious_duplicate',
] as const;

export type RoundType = typeof VALID_ROUND_TYPES[number];
export type ApprovalRule = typeof VALID_APPROVAL_RULES[number];
export type InterviewMode = typeof VALID_INTERVIEW_MODES[number];
export type CandidateMode = typeof VALID_CANDIDATE_MODES[number];
export type OnFailRule = typeof VALID_ON_FAIL_RULES[number];
export type CandidateRoundStatus = typeof VALID_ROUND_STATUSES[number];
