import { Controller, Post, Get, Body, Param, UseGuards, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RoundsService } from './rounds.service';
import { DefineRoundSequenceDto } from './dto/define-round-sequence.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';

@ApiTags('rounds')
@Controller()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
export class RoundsController {
  constructor(private roundsService: RoundsService) {}

  @Post('jobs/:jobId/rounds')
  @RequirePermission('jobs.create')
  @ApiOperation({ summary: 'Define or replace the round sequence for a job' })
  @ApiParam({ name: 'jobId', description: 'Job ID' })
  @ApiResponse({ status: 201, description: 'Round sequence created' })
  defineSequence(
    @Req() req: any,
    @Param('jobId') jobId: string,
    @Body() dto: DefineRoundSequenceDto,
  ) {
    return this.roundsService.defineSequence(req.user.orgId, jobId, dto);
  }

  @Get('jobs/:jobId/rounds')
  @ApiOperation({ summary: 'List round templates for a job' })
  @ApiParam({ name: 'jobId', description: 'Job ID' })
  @ApiResponse({ status: 200, description: 'Ordered list of round templates' })
  listByJob(@Req() req: any, @Param('jobId') jobId: string) {
    return this.roundsService.listByJob(req.user.orgId, jobId);
  }

  @Get('jobs/:jobId/rounds/:roundTemplateId/pool')
  @RequirePermission('applications.view')
  @ApiOperation({ summary: 'List unlocked, unscheduled candidates in a round pool' })
  @ApiParam({ name: 'jobId', description: 'Job ID' })
  @ApiParam({ name: 'roundTemplateId', description: 'RoundTemplate ID' })
  @ApiResponse({ status: 200, description: 'Eligible candidates waiting in pool' })
  getRoundPool(
    @Req() req: any,
    @Param('jobId') jobId: string,
    @Param('roundTemplateId') roundTemplateId: string,
  ) {
    return this.roundsService.getRoundPool(req.user.orgId, jobId, roundTemplateId);
  }
}
