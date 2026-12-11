import { Controller, Post, Get, Body, Param, UseGuards, Req, Patch } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { ApplicationsService } from './applications.service';
import { ApplyDto } from './dto/apply.dto';
import { OtpService } from '../otp/otp.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ReviewApplicationDto } from './dto/review-application.dto';
import { PermissionsGuard } from 'src/common/guards/permissions.guard';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { ReleaseSuspiciousDto } from './dto/release-suspicious.dto';

@Controller()
export class ApplicationsController {
  constructor(
    private applicationsService: ApplicationsService,
    private otpService: OtpService,
  ) { }

  // Public apply route (existing)
  @Post('orgs/:orgId/jobs/:jobSlug/apply')
  async apply(
    @Param('orgId') orgId: string,
    @Param('jobSlug') jobSlug: string,
    @Body() dto: ApplyDto,
  ) {
    if (dto.otp) {
      await this.otpService.verify(dto.email, 'apply_verification', dto.otp);
    }
    return this.applicationsService.apply(orgId, jobSlug, dto);
  }

  // Recruiter-facing: list applications for a job (protected)
  @Get('jobs/:jobId/applications')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('applications.view')
  @ApiBearerAuth()
  listByJob(@Req() req: any, @Param('jobId') jobId: string) {
    return this.applicationsService.listByJob(req.user.orgId, jobId);
  }

  @Get('applications/suspicious')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('applications.view')
  @ApiBearerAuth()
  listSuspicious(@Req() req: any) {
    return this.applicationsService.listSuspicious(req.user.orgId);
  }

  // Recruiter-facing: single application with AI analysis (protected)
  @Get('applications/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  findOne(@Req() req: any, @Param('id') id: string) {
    return this.applicationsService.findOne(req.user.orgId, id);
  }

  @Get('applications/:id/resume-url')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('applications.view')
  @ApiBearerAuth()
  getResumeUrl(@Req() req: any, @Param('id') id: string) {
    return this.applicationsService.getResumeDownloadUrl(req.user.orgId, id);
  }

  // Recruiter-facing: multiple applications listByJobRanked with AI analysis (protected)
  @Get('jobs/:jobId/applications/ranked')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  listRanked(@Req() req: any, @Param('jobId') jobId: string) {
    return this.applicationsService.listByJobRanked(req.user.orgId, jobId);
  }

  @Patch('applications/:id/review')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('applications.review')
  @ApiBearerAuth()
  review(@Req() req: any, @Param('id') id: string, @Body() dto: ReviewApplicationDto) {
    return this.applicationsService.review(req.user.orgId, id, dto);
  }

  @Patch('applications/:id/release-suspicious')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('applications.review')
  @ApiBearerAuth()
  releaseSuspicious(@Req() req: any, @Param('id') id: string, @Body() dto: ReleaseSuspiciousDto) {
    return this.applicationsService.releaseSuspiciousApplication(req.user.orgId, id, dto.decision as 'proceed' | 'reject');
  }

}

