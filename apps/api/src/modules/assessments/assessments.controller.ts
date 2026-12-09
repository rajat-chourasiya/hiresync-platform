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
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { CandidateAuthGuard } from '../../common/guards/candidate-auth.guard';
import { AssessmentsService } from './assessments.service';
import { UpsertAssessmentDto } from './dto/upsert-assessment.dto';
import { SaveMcqAnswerDto } from './dto/save-mcq-answer.dto';
import { SaveCodeDto } from './dto/save-code.dto';
import { RunSampleCodeDto } from './dto/run-sample-code.dto';
import { RetakeAssessmentDto } from './dto/retake-assessment.dto';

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

  @Post('rounds/candidate-rounds/:candidateRoundId/assessment/re-evaluate')
  @RequirePermission('rounds.override')
  @ApiOperation({ summary: 'Re-run automated grading for a finished or failed assessment attempt' })
  reEvaluateAttempt(
    @Req() req: any,
    @Param('candidateRoundId') candidateRoundId: string,
  ) {
    return this.assessmentsService.reEvaluateAttempt(
      req.user.orgId,
      candidateRoundId,
      req.user.sub,
    );
  }

  @Post('rounds/candidate-rounds/:candidateRoundId/retake')
  @RequirePermission('rounds.override')
  @ApiOperation({ summary: 'Authorize a retake for a finished assessment round' })
  authorizeRetake(
    @Req() req: any,
    @Param('candidateRoundId') candidateRoundId: string,
    @Body() dto: RetakeAssessmentDto,
  ) {
    return this.assessmentsService.authorizeRetake(
      req.user.orgId,
      candidateRoundId,
      dto.reason,
      req.user.sub,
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
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @ApiOperation({ summary: 'Get current state of an assessment attempt and section timers' })
  getAttemptState(@Req() req: any, @Param('attemptId') attemptId: string) {
    return this.assessmentsService.getAttemptState(
      req.candidate.orgId,
      req.candidate.candidateId,
      attemptId,
    );
  }

  @Post('assessment-attempts/:attemptId/sections/:sectionId/start')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: 'Start a section and initialize server-controlled timer (idempotent)' })
  startSection(
    @Req() req: any,
    @Param('attemptId') attemptId: string,
    @Param('sectionId') sectionId: string,
  ) {
    return this.assessmentsService.startSection(
      req.candidate.orgId,
      req.candidate.candidateId,
      attemptId,
      sectionId,
    );
  }

  @Get('assessment-attempts/:attemptId/sections/:sectionId/questions')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @ApiOperation({ summary: 'Get sanitized questions and saved work for the active section' })
  getSectionQuestions(
    @Req() req: any,
    @Param('attemptId') attemptId: string,
    @Param('sectionId') sectionId: string,
  ) {
    return this.assessmentsService.getSectionQuestions(
      req.candidate.orgId,
      req.candidate.candidateId,
      attemptId,
      sectionId,
    );
  }

  @Put('assessment-attempts/:attemptId/sections/:sectionId/questions/:questionId/answer')
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @ApiOperation({ summary: 'Autosave an MCQ answer with clientSeq ordering' })
  saveMcqAnswer(
    @Req() req: any,
    @Param('attemptId') attemptId: string,
    @Param('sectionId') sectionId: string,
    @Param('questionId') questionId: string,
    @Body() dto: SaveMcqAnswerDto,
  ) {
    return this.assessmentsService.saveMcqAnswer(
      req.candidate.orgId,
      req.candidate.candidateId,
      attemptId,
      sectionId,
      questionId,
      dto,
    );
  }

  @Post('assessment-attempts/:attemptId/sections/:sectionId/submit')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: 'Submit an active section (idempotent)' })
  submitSection(
    @Req() req: any,
    @Param('attemptId') attemptId: string,
    @Param('sectionId') sectionId: string,
  ) {
    return this.assessmentsService.submitSection(
      req.candidate.orgId,
      req.candidate.candidateId,
      attemptId,
      sectionId,
    );
  }

  @Put('assessment-attempts/:attemptId/sections/:sectionId/questions/:questionId/code')
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @ApiOperation({ summary: 'Autosave coding solution with clientSeq ordering' })
  saveCode(
    @Req() req: any,
    @Param('attemptId') attemptId: string,
    @Param('sectionId') sectionId: string,
    @Param('questionId') questionId: string,
    @Body() dto: SaveCodeDto,
  ) {
    return this.assessmentsService.saveCode(
      req.candidate.orgId,
      req.candidate.candidateId,
      attemptId,
      sectionId,
      questionId,
      dto,
    );
  }

  @Post('assessment-attempts/:attemptId/sections/:sectionId/questions/:questionId/run')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @ApiOperation({ summary: 'Run code against sample test cases only' })
  runSampleCases(
    @Req() req: any,
    @Param('attemptId') attemptId: string,
    @Param('sectionId') sectionId: string,
    @Param('questionId') questionId: string,
    @Body() dto: RunSampleCodeDto,
  ) {
    return this.assessmentsService.runSampleCases(
      req.candidate.orgId,
      req.candidate.candidateId,
      attemptId,
      sectionId,
      questionId,
      dto,
    );
  }
}
