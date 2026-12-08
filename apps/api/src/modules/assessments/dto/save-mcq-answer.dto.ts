import { IsBoolean, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SaveMcqAnswerDto {
  @ApiPropertyOptional({ example: '2', nullable: true, description: 'Option ID (0..3) or null to clear' })
  @IsString()
  @IsOptional()
  selectedOptionId?: string | null;

  @ApiPropertyOptional({ example: false })
  @IsBoolean()
  @IsOptional()
  markedForReview?: boolean;

  @ApiProperty({ example: 1, minimum: 0, description: 'Monotonic per-question client sequence number' })
  @IsInt()
  @Min(0)
  clientSeq!: number;
}
