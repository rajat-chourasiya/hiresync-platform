import { IsArray, ValidateNested, ArrayNotEmpty } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import { CreateRoundTemplateDto } from './create-round-template.dto';

export class DefineRoundSequenceDto {
  @ApiProperty({ type: [CreateRoundTemplateDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => CreateRoundTemplateDto)
  rounds!: CreateRoundTemplateDto[];
}
