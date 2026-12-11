import { IsIn, IsInt, IsString, MaxLength, Min } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class SaveCodeDto {
  @ApiProperty({ example: 'python' })
  @IsString()
  @IsIn(['python', 'javascript', 'java', 'cpp', 'typescript'])
  language!: string;

  @ApiProperty({ example: 'print(sum(map(int, input().split())))' })
  @IsString()
  @MaxLength(50 * 1024)
  code!: string;

  @ApiProperty({ example: 1, minimum: 0 })
  @IsInt()
  @Min(0)
  clientSeq!: number;
}
