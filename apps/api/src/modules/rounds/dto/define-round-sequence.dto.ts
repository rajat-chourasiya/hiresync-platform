import { IsArray, ValidateNested, ArrayNotEmpty } from 'class-validator';
import { Type } from 'class-transformer';
import { CreateRoundTemplateDto } from './create-round-template.dto';

export class DefineRoundSequenceDto {
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => CreateRoundTemplateDto)
  rounds!: CreateRoundTemplateDto[];
}
