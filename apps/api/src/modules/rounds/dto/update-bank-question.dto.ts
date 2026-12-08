import { IsIn, IsObject, IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateBankQuestionDto {
  @ApiPropertyOptional({ enum: ['draft', 'approved', 'retired'], example: 'approved' })
  @IsIn(['draft', 'approved', 'retired'])
  @IsOptional()
  status?: 'draft' | 'approved' | 'retired';

  @ApiPropertyOptional({ type: Object, description: 'Updated question payload (drafts only)' })
  @IsObject()
  @IsOptional()
  data?: Record<string, unknown>;

  @ApiPropertyOptional({ example: 'Medium' })
  @IsString()
  @IsOptional()
  difficulty?: string;

  @ApiPropertyOptional({ description: 'AssessmentSection ID' })
  @IsString()
  @IsOptional()
  assessmentSectionId?: string;
}
