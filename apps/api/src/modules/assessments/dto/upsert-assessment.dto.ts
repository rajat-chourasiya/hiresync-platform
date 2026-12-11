import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AssessmentSectionInputDto {
  @ApiProperty({ example: 1, minimum: 1 })
  @IsInt()
  @Min(1)
  sequence!: number;

  @ApiProperty({ example: 'Aptitude and Reasoning' })
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiProperty({ enum: ['mcq', 'coding'], example: 'mcq' })
  @IsIn(['mcq', 'coding'])
  sectionType!: 'mcq' | 'coding';

  @ApiPropertyOptional({ example: 'aptitude' })
  @IsString()
  @IsOptional()
  category?: string;

  @ApiPropertyOptional({ example: 'Medium' })
  @IsString()
  @IsOptional()
  difficulty?: string;

  @ApiProperty({ example: 30, minimum: 1 })
  @IsInt()
  @Min(1)
  durationMinutes!: number;

  @ApiProperty({ example: 20, minimum: 1 })
  @IsInt()
  @Min(1)
  questionCount!: number;

  @ApiProperty({ example: 1, minimum: 0 })
  @IsNumber()
  @Min(0)
  marksPerQuestion!: number;

  @ApiPropertyOptional({ example: 0.25, minimum: 0 })
  @IsNumber()
  @Min(0)
  @IsOptional()
  negativeMarks?: number;

  @ApiPropertyOptional({ example: 0 })
  @IsNumber()
  @IsOptional()
  unansweredMarks?: number;

  @ApiPropertyOptional({ example: false })
  @IsBoolean()
  @IsOptional()
  allowNegativeScore?: boolean;

  @ApiPropertyOptional({ example: 40, minimum: 0, maximum: 100 })
  @IsInt()
  @Min(0)
  @Max(100)
  @IsOptional()
  passPercent?: number;

  @ApiPropertyOptional({ type: [String], example: ['python', 'javascript'] })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  allowedLanguages?: string[];

  @ApiPropertyOptional({ enum: ['partial', 'all_or_nothing'], example: 'partial' })
  @IsIn(['partial', 'all_or_nothing'])
  @IsOptional()
  codingScoring?: 'partial' | 'all_or_nothing';
}

export class UpsertAssessmentDto {
  @ApiProperty({ example: 'Campus Round 1' })
  @IsString()
  @IsNotEmpty()
  title!: string;

  @ApiPropertyOptional({ example: 60, minimum: 0, maximum: 100 })
  @IsInt()
  @Min(0)
  @Max(100)
  @IsOptional()
  overallPassPercent?: number;

  @ApiPropertyOptional({ example: true })
  @IsBoolean()
  @IsOptional()
  randomizeQuestions?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsBoolean()
  @IsOptional()
  randomizeOptions?: boolean;

  @ApiPropertyOptional({ example: false })
  @IsBoolean()
  @IsOptional()
  showResultToCandidate?: boolean;

  @ApiPropertyOptional({ example: 600, minimum: 0 })
  @IsInt()
  @Min(0)
  @IsOptional()
  sectionStartGraceSeconds?: number;

  @ApiProperty({ type: [AssessmentSectionInputDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => AssessmentSectionInputDto)
  sections!: AssessmentSectionInputDto[];
}
