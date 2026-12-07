import { IsNotEmpty, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class ReopenRoundDto {
  @ApiProperty({ example: 'Candidate experienced network outage during test' })
  @IsString()
  @IsNotEmpty()
  reason!: string;
}
