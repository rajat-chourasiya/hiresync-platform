import { Controller, Get, Patch, Body, UseGuards, Req } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { CandidateAuthGuard } from '../../common/guards/candidate-auth.guard';
import { PrismaService } from '../../database/prisma.service';
import { UpdateTimezoneDto } from '../../common/dto/update-timezone.dto';

@Controller('candidate')
@UseGuards(CandidateAuthGuard)
@ApiBearerAuth()
export class CandidatePortalController {
  constructor(private prisma: PrismaService) {}

  @Get('me')
  me(@Req() req: any) {
    return this.prisma.candidateProfile.findFirst({
      where: { id: req.candidate.candidateId, orgId: req.candidate.orgId },
    });
  }

  @Patch('me/timezone')
  async updateMyTimezone(@Req() req: any, @Body() dto: UpdateTimezoneDto) {
    await this.prisma.candidateProfile.updateMany({
      where: { id: req.candidate.candidateId, orgId: req.candidate.orgId },
      data: { timezone: dto.timezone },
    });
    return this.prisma.candidateProfile.findFirst({
      where: { id: req.candidate.candidateId, orgId: req.candidate.orgId },
      select: { id: true, name: true, email: true, timezone: true },
    });
  }

  @Get('applications')
  myApplications(@Req() req: any) {
    return this.prisma.application.findMany({
      where: { candidateId: req.candidate.candidateId, orgId: req.candidate.orgId },
      include: {
        job: { select: { title: true, slug: true } },
        aiResumeAnalysis: { select: { tier: true } }, 
      },
    });
  }
}