import {
  IsString, IsInt, IsBoolean, IsOptional, IsArray, IsIn,
  IsDateString, ValidateIf, Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  VALID_ROUND_TYPES, VALID_APPROVAL_RULES, VALID_INTERVIEW_MODES,
} from '../constants/round-types';

export class CreateRoundTemplateDto {
  @ApiProperty({ example: 1, minimum: 1 })
  @IsInt()
  @Min(1)
  roundNumber!: number;

  @ApiProperty({ example: 'Aptitude Test' })
  @IsString()
  roundName!: string;

  @ApiProperty({ enum: VALID_ROUND_TYPES, example: 'aptitude' })
  @IsString()
  @IsIn(VALID_ROUND_TYPES)
  roundType!: string;

  @ApiPropertyOptional({ example: true })
  @IsBoolean()
  @IsOptional()
  isAiOnly?: boolean;

  @ApiPropertyOptional({ enum: VALID_INTERVIEW_MODES, example: 'single' })
  @IsString()
  @IsIn(VALID_INTERVIEW_MODES)
  @IsOptional()
  interviewMode?: string;

  @ApiPropertyOptional({ enum: VALID_APPROVAL_RULES, example: 'ALL_MUST_APPROVE' })
  @IsString()
  @IsIn(VALID_APPROVAL_RULES)
  @IsOptional()
  approvalRule?: string;

  @ApiPropertyOptional({ example: true })
  @IsBoolean()
  @IsOptional()
  isShortlistGate?: boolean;

  // Required only when roundNumber === 1 AND the round is AI-only
  @ApiPropertyOptional({ example: '2027-01-15T09:00:00.000Z' })
  @IsDateString()
  @ValidateIf((o) => o.roundNumber === 1 && (
    o.isAiOnly === true ||
    ['coding', 'aptitude', 'english'].includes(o.roundType)
  ))
  fixedDate?: string;

  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  config?: Record<string, unknown>;

  @ApiPropertyOptional({ type: [String], example: [] })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  assignedInterviewerIds?: string[];
}
