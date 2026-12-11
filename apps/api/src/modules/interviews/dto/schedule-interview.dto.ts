import {
  IsString,
  IsArray,
  IsDateString,
  Validate,
  ValidatorConstraint,
  ValidatorConstraintInterface,
  IsIn,
  IsOptional,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { VALID_ROUND_TYPES } from '../../rounds/constants/round-types';

const VALID_TOOLS = ['chat', 'video', 'code_execution', 'whiteboard'];

@ValidatorConstraint({ name: 'isFutureDate', async: false })
class IsFutureDateConstraint implements ValidatorConstraintInterface {
  validate(dateString: string) {
    return new Date(dateString) > new Date();
  }
  defaultMessage() {
    return 'scheduledStart must be a future date/time, not in the past';
  }
}

export class ScheduleInterviewDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @IsString({ each: true })
  applicationIds!: string[];

  @ApiPropertyOptional({ description: 'Required when the job has defined rounds' })
  @IsString()
  @IsOptional()
  roundTemplateId?: string;

  @ApiPropertyOptional({ enum: ['single_candidate', 'group_discussion'] })
  @IsString()
  @IsIn(['single_candidate', 'group_discussion'])
  @IsOptional()
  interviewType?: string;

  @ApiPropertyOptional({ enum: VALID_ROUND_TYPES })
  @IsString()
  @IsIn(VALID_ROUND_TYPES)
  @IsOptional()
  roundType?: string;

  @ApiPropertyOptional({ type: [String], description: 'Defaults to template.assignedInterviewerIds for round-linked interviews' })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  interviewerIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  enabledTools?: string[];

  @ApiProperty({ example: '2027-01-20T10:00:00.000Z' })
  @IsDateString()
  @Validate(IsFutureDateConstraint)
  scheduledStart!: string;

  @ApiProperty({ example: '2027-01-20T11:00:00.000Z' })
  @IsDateString()
  scheduledEnd!: string;
}

export { VALID_TOOLS };
