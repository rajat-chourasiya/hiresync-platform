import { Controller, Post, Get, Body, Param, UseGuards, Req, NotFoundException, ForbiddenException, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { InterviewsService } from './interviews.service';
import { ScheduleInterviewDto } from './dto/schedule-interview.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { CandidateAuthGuard } from '../../common/guards/candidate-auth.guard';
import { VideoService } from '../video/video.service';
import { RescheduleInterviewDto } from './dto/reschedule-interview.dto';
import { CancelInterviewDto } from './dto/cancel-interview.dto';
import { UpdateGroupCandidatesDto } from './dto/update-group-candidates.dto';
import { MarkNoShowDto } from './dto/mark-no-show.dto';

@Controller('interviews')
export class InterviewsController {
  constructor(
    private interviewsService: InterviewsService,
    private videoService: VideoService,
  ) {}

  @Post()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('interviews.schedule')
  @ApiBearerAuth()
  schedule(@Req() req: any, @Body() dto: ScheduleInterviewDto) {
    return this.interviewsService.schedule(req.user.orgId, dto);
  }

  @Get()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @ApiBearerAuth()
  findAll(@Req() req: any) {
    return this.interviewsService.findAll(req.user.orgId, req.user.sub, req.user.role);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @ApiBearerAuth()
  findOne(@Req() req: any, @Param('id') id: string) {
    return this.interviewsService.findOneWithStatus(req.user.orgId, id);
  }

  // Staff join
  @Get(':id/join')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  async join(@Req() req: any, @Param('id') id: string) {
    const interview = await this.interviewsService.findOne(req.user.orgId, id);
    if (!interview) throw new NotFoundException('Interview not found');

    const isInterviewer = interview.interviewerIds.includes(req.user.sub);
    const isAdmin = req.user.role === 'org_admin';
    if (!isInterviewer && !isAdmin) {
      throw new ForbiddenException('You are not assigned to this interview');
    }

    const memberIds = Array.from(new Set([req.user.sub, ...interview.interviewerIds]));
    await this.videoService.createCall(interview.roomId, req.user.sub, memberIds);
    await this.interviewsService.recordRoomParticipant(interview.id, req.user.sub);
    const token = this.videoService.generateUserToken(req.user.sub);

    return { roomId: interview.roomId, token, apiKey: process.env.STREAM_API_KEY };
  }

    // Candidate join
  @Get(':id/candidate-join')
  @UseGuards(CandidateAuthGuard)
  @ApiBearerAuth()

  async candidateJoin(@Req() req: any, @Param('id') id: string) {
    const interview = await this.interviewsService.findOne(req.candidate.orgId, id);
    if (!interview) throw new NotFoundException('Interview not found');

    if (!interview.candidateIds.includes(req.candidate.candidateId)) {
  throw new ForbiddenException('This is not your interview');
}

    const memberIds = Array.from(new Set([req.candidate.candidateId, ...interview.interviewerIds]));
    await this.videoService.createCall(interview.roomId, req.candidate.candidateId, memberIds);
    await this.interviewsService.recordRoomParticipant(interview.id, req.candidate.candidateId);
    const token = this.videoService.generateUserToken(req.candidate.candidateId);
    return { roomId: interview.roomId, token, apiKey: process.env.STREAM_API_KEY };
  }

  @Patch(':id/tools')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('interviews.schedule')
  @ApiBearerAuth()
  updateTools(@Req() req: any, @Param('id') id: string, @Body('enabledTools') tools: string[]) {
    return this.interviewsService.updateTools(req.user.orgId, id, tools);
}

@Get('join/candidate')
async joinViaCandidateLink(
  @Query('token') token: string,
  @Query('interviewId') interviewId: string,
  @Query('candidateId') candidateId: string,
  @Query('expires') expires: string,
) {
  const { interviewId: verifiedInterviewId, candidateId: verifiedCandidateId } =
    await this.interviewsService.verifyCandidateMagicLink(interviewId, candidateId, token, expires);

  const interview = await this.interviewsService.findOneUnscoped(verifiedInterviewId); 
  if (!interview) throw new NotFoundException('Interview not found');

  const memberIds = Array.from(new Set([verifiedCandidateId, ...interview.interviewerIds]));
  await this.videoService.createCall(interview.roomId, verifiedCandidateId, memberIds);
  await this.interviewsService.recordRoomParticipant(interview.id, verifiedCandidateId);
  const streamToken = this.videoService.generateUserToken(verifiedCandidateId);
  const sessionToken = this.interviewsService.issueCandidateSessionToken(
    verifiedCandidateId,
    interview.orgId,
    interview.id,
  );

  return {
    roomId: interview.roomId,
    token: streamToken,
    sessionToken,
    apiKey: process.env.STREAM_API_KEY,
  };
}

@Get('join/staff')
async joinViaInterviewerLink(
  @Query('token') token: string,
  @Query('interviewId') interviewId: string,
  @Query('interviewerId') interviewerId: string,
  @Query('expires') expires: string,
) {
  const { interviewId: verifiedInterviewId, interviewerId: verifiedInterviewerId } =
    await this.interviewsService.verifyInterviewerMagicLink(interviewId, interviewerId, token, expires);

  const interview = await this.interviewsService.findOneUnscoped(verifiedInterviewId); // fix
  if (!interview) throw new NotFoundException('Interview not found');

  const memberIds = Array.from(new Set([verifiedInterviewerId, ...interview.interviewerIds]));
  await this.videoService.createCall(interview.roomId, verifiedInterviewerId, memberIds);
  await this.interviewsService.recordRoomParticipant(interview.id, verifiedInterviewerId);
  const streamToken = this.videoService.generateUserToken(verifiedInterviewerId);
  const sessionToken = await this.interviewsService.issueStaffSessionToken(
    verifiedInterviewerId,
    interview.orgId,
    interview.id,
  );

  return {
    roomId: interview.roomId,
    token: streamToken,
    sessionToken,
    apiKey: process.env.STREAM_API_KEY,
  };
}

  @Patch(':id/reschedule')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('interviews.schedule')
  @ApiBearerAuth()
  reschedule(@Req() req: any, @Param('id') id: string, @Body() dto: RescheduleInterviewDto) {
    return this.interviewsService.reschedule(req.user.orgId, id, dto);
  }

  @Patch(':id/cancel')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('interviews.schedule')
  @ApiBearerAuth()
  cancel(@Req() req: any, @Param('id') id: string, @Body() dto: CancelInterviewDto) {
    return this.interviewsService.cancel(req.user.orgId, id, dto);
  }

  @Patch(':id/candidates')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('interviews.schedule')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Add or remove candidates from a scheduled group interview' })
  updateGroupCandidates(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: UpdateGroupCandidatesDto,
  ) {
    return this.interviewsService.updateGroupCandidates(req.user.orgId, id, dto);
  }

  @Post(':id/candidates/:candidateId/no-show')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('interviews.schedule')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Mark a candidate as no-show (fail or reschedule)' })
  markNoShow(
    @Req() req: any,
    @Param('id') id: string,
    @Param('candidateId') candidateId: string,
    @Body() dto: MarkNoShowDto,
  ) {
    return this.interviewsService.markNoShow(req.user.orgId, id, candidateId, dto, req.user.sub);
  }

  @Post('sync-statuses')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermission('interviews.schedule')
@ApiBearerAuth()
syncStatuses(@Req() req: any) {
  return this.interviewsService.syncAllStatuses(req.user.orgId);
}
}