import { Controller, Get, Patch, Param, Body, UseGuards, Req, NotFoundException } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CandidateAuthGuard } from '../../common/guards/candidate-auth.guard';
import { PrismaService } from '../../database/prisma.service';
import { UpdateTimezoneDto } from '../../common/dto/update-timezone.dto';
import { signCloudinaryAssetUrl } from '../../common/helpers/cloudinary-url';

@ApiTags('candidate-portal')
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

  @Get('applications/:id/resume-url')
  @ApiOperation({ summary: 'Get short-lived signed download URL for own application resume' })
  async myApplicationResumeUrl(@Req() req: any, @Param('id') id: string) {
    const application = await this.prisma.application.findFirst({
      where: {
        id,
        orgId: req.candidate.orgId,
        candidateId: req.candidate.candidateId,
      },
      include: { candidate: { select: { resumeUrl: true } } },
    });
    if (!application || !application.candidate?.resumeUrl) {
      throw new NotFoundException('Application resume not found');
    }
    return {
      url: signCloudinaryAssetUrl(null, application.candidate.resumeUrl, 300),
      expiresInSeconds: 300,
    };
  }
}