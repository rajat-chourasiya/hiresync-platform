import { IsArray, IsObject, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateBankQuestionDto {
  @ApiPropertyOptional({ description: 'AssessmentSection ID' })
  @IsString()
  @IsOptional()
  sectionId?: string;

  @ApiPropertyOptional({ example: 'technical' })
  @IsString()
  @IsOptional()
  category?: string;

  @ApiPropertyOptional({ example: 'Medium' })
  @IsString()
  @IsOptional()
  difficulty?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  topicTags?: string[];

  @ApiProperty({ type: Object, description: 'MCQ or coding question payload' })
  @IsObject()
  data!: Record<string, unknown>;
}
