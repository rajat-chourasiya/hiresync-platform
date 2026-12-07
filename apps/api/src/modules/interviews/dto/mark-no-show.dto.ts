import { IsIn, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class MarkNoShowDto {
  @ApiProperty({ enum: ['fail', 'reschedule'], example: 'fail' })
  @IsIn(['fail', 'reschedule'])
  action!: 'fail' | 'reschedule';

  @ApiProperty({ example: 'Candidate did not join the interview room' })
  @IsString()
  reason!: string;
}
