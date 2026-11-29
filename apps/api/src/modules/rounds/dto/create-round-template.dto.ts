import {
  IsString, IsInt, IsBoolean, IsOptional, IsArray, IsIn,
  IsDateString, ValidateIf, Min, ArrayNotEmpty, IsUUID,
} from 'class-validator';
import {
  VALID_ROUND_TYPES, VALID_APPROVAL_RULES, VALID_INTERVIEW_MODES,
} from '../constants/round-types';

export class CreateRoundTemplateDto {
  @IsInt()
  @Min(1)
  roundNumber!: number;

  @IsString()
  roundName!: string;

  @IsString()
  @IsIn(VALID_ROUND_TYPES)
  roundType!: string;

  @IsBoolean()
  @IsOptional()
  isAiOnly?: boolean;

  @IsString()
  @IsIn(VALID_INTERVIEW_MODES)
  @IsOptional()
  interviewMode?: string;

  @IsString()
  @IsIn(VALID_APPROVAL_RULES)
  @IsOptional()
  approvalRule?: string;

  @IsBoolean()
  @IsOptional()
  isShortlistGate?: boolean;

  // Required only when roundNumber === 1 AND the round is AI-only
  @IsDateString()
  @ValidateIf((o) => o.roundNumber === 1 && (
    o.isAiOnly === true ||
    ['coding', 'aptitude', 'english'].includes(o.roundType)
  ))
  fixedDate?: string;

  @IsOptional()
  config?: Record<string, unknown>;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  assignedInterviewerIds?: string[];
}
