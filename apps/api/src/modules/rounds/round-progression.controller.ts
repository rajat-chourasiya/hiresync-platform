import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UseGuards,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { IsArray, IsIn, IsString, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { RoundProgressionService } from './round-progression.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { CandidateAuthGuard } from '../../common/guards/candidate-auth.guard';

class EvaluationEntryDto {
  @ApiProperty({ example: 'user-uuid' })
  @IsString()
  interviewerId!: string;

  @ApiProperty({ enum: ['pass', 'fail'], example: 'pass' })
  @IsIn(['pass', 'fail'])
  decision!: 'pass' | 'fail';
}

class EvaluateHumanRoundDto {
  @ApiProperty({ type: [EvaluationEntryDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EvaluationEntryDto)
  evaluations!: EvaluationEntryDto[];
}

class CompleteAiRoundDto {
  @ApiProperty({ enum: ['passed', 'failed'], example: 'passed' })
  @IsIn(['passed', 'failed'])
  result!: 'passed' | 'failed';
}

class ResolveSplitDecisionDto {
  @ApiProperty({ enum: ['passed', 'failed'], example: 'passed' })
  @IsIn(['passed', 'failed'])
  decision!: 'passed' | 'failed';

  @ApiProperty({ example: 'Senior interviewer strong hire outweighs minor concern' })
  @IsString()
  reason!: string;
}

// ─── Candidate routes ────────────────────────────────────────────────────────

@ApiTags('candidate-rounds')
@Controller('candidate/rounds')
@UseGuards(CandidateAuthGuard)
@ApiBearerAuth()
export class CandidateRoundProgressionController {
  constructor(private progressionService: RoundProgressionService) {}

  @Get()
  @ApiOperation({ summary: 'List candidate round progress for an application' })
  @ApiQuery({ name: 'applicationId', required: true, description: 'Application ID' })
  @ApiResponse({ status: 200, description: 'Ordered list of candidate round statuses' })
  listMyRounds(@Req() req: any, @Query('applicationId') applicationId: string) {
    return this.progressionService.listMyRounds(
      req.candidate.orgId,
      req.candidate.candidateId,
      applicationId,
    );
  }

  // route: candidate/rounds/:roundTemplateId/start
  @Post(':roundTemplateId/start')
  @ApiOperation({ summary: 'Start an unlocked candidate round' })
  @ApiParam({ name: 'roundTemplateId', description: 'Round template ID' })
  @ApiResponse({ status: 201, description: 'Round moved to in_progress' })
  startRound(@Req() req: any, @Param('roundTemplateId') roundTemplateId: string) {
    return this.progressionService.startRound(
      req.candidate.orgId,
      req.candidate.candidateId,
      roundTemplateId,
    );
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
  @ApiOperation({ summary: 'Manually complete an AI-only candidate round (override)' })
  @ApiParam({ name: 'candidateRoundId', description: 'CandidateRound ID' })
  @ApiResponse({ status: 201, description: 'AI round completed and next round unlocked if passed' })
  completeAiRound(
    @Req() req: any,
    @Param('candidateRoundId') candidateRoundId: string,
    @Body() dto: CompleteAiRoundDto,
  ) {
    return this.progressionService.completeAiRound(
      req.user.orgId,
      candidateRoundId,
      dto.result,
      req.user.sub,
    );
  }

  @Post('candidate-rounds/:candidateRoundId/evaluate')
  @RequirePermission('applications.review')
  @ApiOperation({ summary: 'Evaluate a human/panel candidate round' })
  @ApiParam({ name: 'candidateRoundId', description: 'CandidateRound ID' })
  @ApiResponse({ status: 201, description: 'Human round evaluated with approval rule applied' })
  evaluateHumanRound(
    @Req() req: any,
    @Param('candidateRoundId') candidateRoundId: string,
    @Body() dto: EvaluateHumanRoundDto,
  ) {
    return this.progressionService.evaluateHumanRound(
      req.user.orgId,
      candidateRoundId,
      dto.evaluations,
      req.user.sub,
    );
  }

  @Post('rounds/candidate-rounds/:candidateRoundId/resolve')
  @RequirePermission('applications.review')
  @ApiOperation({ summary: 'Resolve a split_decision human round' })
  @ApiParam({ name: 'candidateRoundId', description: 'CandidateRound ID' })
  @ApiResponse({ status: 201, description: 'Split decision resolved and outcome applied' })
  resolveSplitDecision(
    @Req() req: any,
    @Param('candidateRoundId') candidateRoundId: string,
    @Body() dto: ResolveSplitDecisionDto,
  ) {
    return this.progressionService.resolveSplitDecision(
      req.user.orgId,
      candidateRoundId,
      dto.decision,
      dto.reason,
      req.user.sub,
    );
  }

  @Get('jobs/:jobId/round-progress')
  @RequirePermission('applications.view')
  @ApiOperation({ summary: 'List all candidates round progress for a job' })
  @ApiParam({ name: 'jobId', description: 'Job ID' })
  @ApiResponse({ status: 200, description: 'Per-application round progress matrix' })
  listRoundProgress(@Req() req: any, @Param('jobId') jobId: string) {
    return this.progressionService.listRoundProgressByJob(req.user.orgId, jobId);
  }
}
