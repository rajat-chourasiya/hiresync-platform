import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  ParseIntPipe,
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
import { JumpToRoundDto } from './dto/jump-to-round.dto';
import { ReopenRoundDto } from './dto/reopen-round.dto';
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

  @Post('applications/:applicationId/rounds/jump-to')
  @RequirePermission('rounds.override')
  @ApiOperation({ summary: 'Fast-track a candidate to a target round (skips prior pending rounds)' })
  @ApiParam({ name: 'applicationId', description: 'Application ID' })
  @ApiResponse({ status: 201, description: 'Target round unlocked and skipped rounds logged' })
  jumpToRound(
    @Req() req: any,
    @Param('applicationId') applicationId: string,
    @Body() dto: JumpToRoundDto,
  ) {
    return this.progressionService.jumpToRound(
      req.user.orgId,
      applicationId,
      dto,
      req.user.sub,
    );
  }

  @Post('applications/:applicationId/rounds/:roundNumber/reopen')
  @RequirePermission('rounds.override')
  @ApiOperation({ summary: 'Reopen a passed or failed round back to unlocked' })
  @ApiParam({ name: 'applicationId', description: 'Application ID' })
  @ApiParam({ name: 'roundNumber', description: 'Round number to reopen' })
  @ApiResponse({ status: 201, description: 'Round reopened to unlocked and logged' })
  reopenRound(
    @Req() req: any,
    @Param('applicationId') applicationId: string,
    @Param('roundNumber', ParseIntPipe) roundNumber: number,
    @Body() dto: ReopenRoundDto,
  ) {
    return this.progressionService.reopenRound(
      req.user.orgId,
      applicationId,
      roundNumber,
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
