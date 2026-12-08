import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { CandidateAuthGuard } from '../../common/guards/candidate-auth.guard';
import { AssessmentsService } from './assessments.service';
import { UpsertAssessmentDto } from './dto/upsert-assessment.dto';

@ApiTags('assessments')
@Controller()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
export class StaffAssessmentsController {
  constructor(private readonly assessmentsService: AssessmentsService) {}

  @Put('jobs/:jobId/rounds/:roundTemplateId/assessment')
  @RequirePermission('jobs.create')
  @ApiOperation({ summary: 'Create or replace assessment structure for an AI-only round' })
  upsertAssessment(
    @Req() req: any,
    @Param('jobId') jobId: string,
    @Param('roundTemplateId') roundTemplateId: string,
    @Body() dto: UpsertAssessmentDto,
  ) {
    return this.assessmentsService.upsertAssessment(
      req.user.orgId,
      jobId,
      roundTemplateId,
      dto,
    );
  }

  @Get('jobs/:jobId/rounds/:roundTemplateId/assessment')
  @RequirePermission('jobs.create')
  @ApiOperation({ summary: 'Get assessment configuration for a round' })
  getAssessment(
    @Req() req: any,
    @Param('jobId') jobId: string,
    @Param('roundTemplateId') roundTemplateId: string,
  ) {
    return this.assessmentsService.getAssessment(
      req.user.orgId,
      jobId,
      roundTemplateId,
    );
  }

  @Get('jobs/:jobId/rounds/:roundTemplateId/assessment/readiness')
  @RequirePermission('jobs.create')
  @ApiOperation({ summary: 'Check approved question counts vs needed per section' })
  getReadiness(
    @Req() req: any,
    @Param('jobId') jobId: string,
    @Param('roundTemplateId') roundTemplateId: string,
  ) {
    return this.assessmentsService.getReadiness(
      req.user.orgId,
      jobId,
      roundTemplateId,
    );
  }

  @Get('rounds/candidate-rounds/:candidateRoundId/assessment')
  @RequirePermission('applications.view')
  @ApiOperation({ summary: 'View candidate assessment attempts, answers, submissions, and results' })
  getStaffCandidateAssessment(
    @Req() req: any,
    @Param('candidateRoundId') candidateRoundId: string,
  ) {
    return this.assessmentsService.getStaffCandidateAssessment(
      req.user.orgId,
      candidateRoundId,
    );
  }
}

@ApiTags('candidate-assessments')
@Controller('candidate')
@UseGuards(CandidateAuthGuard)
@ApiBearerAuth()
export class CandidateAssessmentsController {
  constructor(private readonly assessmentsService: AssessmentsService) {}

  @Post('rounds/:roundTemplateId/assessment/start')
  @ApiOperation({ summary: 'Start or resume an assessment attempt (idempotent)' })
  startAttempt(
    @Req() req: any,
    @Param('roundTemplateId') roundTemplateId: string,
  ) {
    return this.assessmentsService.startAttempt(
      req.candidate.orgId,
      req.candidate.candidateId,
      roundTemplateId,
    );
  }

  @Get('assessment-attempts/:attemptId')
  @ApiOperation({ summary: 'Get current state of an assessment attempt and section timers' })
  getAttemptState(@Req() req: any, @Param('attemptId') attemptId: string) {
    return this.assessmentsService.getAttemptState(
      req.candidate.orgId,
      req.candidate.candidateId,
      attemptId,
    );
  }
}
