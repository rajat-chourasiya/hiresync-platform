import { IsArray, IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateGroupCandidatesDto {
  @ApiPropertyOptional({ type: [String], description: 'Application IDs to add to the group interview' })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  add?: string[];

  @ApiPropertyOptional({ type: [String], description: 'Application IDs to remove from the group interview' })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  remove?: string[];
}
