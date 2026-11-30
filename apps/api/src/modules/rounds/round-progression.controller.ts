import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  UseGuards,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsArray, IsIn, IsString, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { RoundProgressionService } from './round-progression.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { CandidateAuthGuard } from '../../common/guards/candidate-auth.guard';

class EvaluationEntryDto {
  @IsString()
  interviewerId!: string;

  @IsIn(['pass', 'fail'])
  decision!: 'pass' | 'fail';
}

class EvaluateHumanRoundDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EvaluationEntryDto)
  evaluations!: EvaluationEntryDto[];
}

class CompleteAiRoundDto {
  @IsIn(['passed', 'failed'])
  result!: 'passed' | 'failed';
}

// ─── Candidate routes ────────────────────────────────────────────────────────

@ApiTags('candidate-rounds')
@Controller('candidate/rounds')
@UseGuards(CandidateAuthGuard)
@ApiBearerAuth()
export class CandidateRoundProgressionController {
  constructor(private progressionService: RoundProgressionService) {}

  @Get()
  listMyRounds(@Req() req: any, @Param() params: Record<string, string>) {
    const applicationId = (req.query as Record<string, string>).applicationId;
    return this.progressionService.listMyRounds(req.candidate.candidateId, applicationId);
  }

  // route: candidate/rounds/:roundTemplateId/start
  @Post(':roundTemplateId/start')
  startRound(@Req() req: any, @Param('roundTemplateId') roundTemplateId: string) {
    return this.progressionService.startRound(req.candidate.candidateId, roundTemplateId);
  }
}

// ─── Staff routes ────────────────────────────────────────────────────────────

@ApiTags('rounds')
@Controller()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
export class StaffRoundProgressionController {
  constructor(private progressionService: RoundProgressionService) {}

  @Post('candidate-rounds/:candidateRoundId/complete-ai')
  @RequirePermission('applications.review')
  completeAiRound(
    @Req() req: any,
    @Param('candidateRoundId') candidateRoundId: string,
    @Body() dto: CompleteAiRoundDto,
  ) {
    return this.progressionService.completeAiRound(req.user.orgId, candidateRoundId, dto.result);
  }

  @Post('candidate-rounds/:candidateRoundId/evaluate')
  @RequirePermission('applications.review')
  evaluateHumanRound(
    @Req() req: any,
    @Param('candidateRoundId') candidateRoundId: string,
    @Body() dto: EvaluateHumanRoundDto,
  ) {
    return this.progressionService.evaluateHumanRound(
      req.user.orgId,
      candidateRoundId,
      dto.evaluations,
    );
  }

  @Get('jobs/:jobId/round-progress')
  @RequirePermission('applications.view')
  listRoundProgress(@Req() req: any, @Param('jobId') jobId: string) {
    return this.progressionService.listRoundProgressByJob(req.user.orgId, jobId);
  }
}
