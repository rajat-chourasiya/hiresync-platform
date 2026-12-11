import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsUUID } from 'class-validator';

export class AssignBankReviewersDto {
  @ApiProperty({
    type: [String],
    description: 'User IDs (e.g. interviewers) assigned to review, approve, or generate questions for this AI round',
  })
  @IsArray()
  @IsUUID('4', { each: true })
  reviewerIds!: string[];
}
