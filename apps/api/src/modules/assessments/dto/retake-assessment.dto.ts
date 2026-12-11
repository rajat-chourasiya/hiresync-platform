import { IsNotEmpty, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class RetakeAssessmentDto {
  @ApiProperty({ example: 'Candidate disconnected due to power outage' })
  @IsString()
  @IsNotEmpty()
  reason!: string;
}
