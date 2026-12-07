import { IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class JumpToRoundDto {
  @ApiProperty({ example: 2, minimum: 1 })
  @IsInt()
  @Min(1)
  targetRoundNumber!: number;

  @ApiProperty({ example: 'Strong employee referral fast-tracked to technical interview' })
  @IsString()
  @IsNotEmpty()
  reason!: string;

  @ApiPropertyOptional({
    example: true,
    description: 'Required true if any skipped round has isShortlistGate: true',
  })
  @IsBoolean()
  @IsOptional()
  promoteToShortlisted?: boolean;
}
