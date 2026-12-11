import { IsIn, IsString, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class RunSampleCodeDto {
  @ApiProperty({ example: 'python' })
  @IsString()
  @IsIn(['python', 'javascript', 'java', 'cpp', 'typescript'])
  language!: string;

  @ApiProperty({ example: 'print(sum(map(int, input().split())))' })
  @IsString()
  @MaxLength(50 * 1024)
  code!: string;
}
