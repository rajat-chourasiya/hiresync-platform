import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { RoundQuestionBankService } from './round-question-bank.service';
import { GenerateQuestionBankDto } from './dto/generate-question-bank.dto';
import { CreateBankQuestionDto } from './dto/create-bank-question.dto';
import { UpdateBankQuestionDto } from './dto/update-bank-question.dto';

@ApiTags('round-question-bank')
@Controller('jobs/:jobId/rounds/:roundTemplateId/question-bank')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
export class RoundQuestionBankController {
  constructor(private readonly bankService: RoundQuestionBankService) {}

  @Post('generate')
  @RequirePermission('jobs.create')
  @ApiOperation({ summary: 'Generate draft questions for an AI round bank' })
  generate(
    @Req() req: any,
    @Param('jobId') jobId: string,
    @Param('roundTemplateId') roundTemplateId: string,
    @Body() dto: GenerateQuestionBankDto,
  ) {
    return this.bankService.generate(req.user.orgId, jobId, roundTemplateId, dto);
  }

  @Post()
  @RequirePermission('jobs.create')
  @ApiOperation({ summary: 'Author a manual draft question in the round bank' })
  createManual(
    @Req() req: any,
    @Param('jobId') jobId: string,
    @Param('roundTemplateId') roundTemplateId: string,
    @Body() dto: CreateBankQuestionDto,
  ) {
    return this.bankService.createManual(req.user.orgId, jobId, roundTemplateId, dto);
  }

  @Get('status')
  @RequirePermission('jobs.create')
  @ApiOperation({ summary: 'Check question bank readiness counts' })
  getStatus(
    @Req() req: any,
    @Param('jobId') jobId: string,
    @Param('roundTemplateId') roundTemplateId: string,
  ) {
    return this.bankService.getStatus(req.user.orgId, jobId, roundTemplateId);
  }

  @Get()
  @RequirePermission('jobs.create')
  @ApiOperation({ summary: 'List questions in the round bank' })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  list(
    @Req() req: any,
    @Param('jobId') jobId: string,
    @Param('roundTemplateId') roundTemplateId: string,
    @Query('status') status?: string,
    @Query('sectionId') sectionId?: string,
  ) {
    return this.bankService.list(
      req.user.orgId,
      jobId,
      roundTemplateId,
      status,
      sectionId,
    );
  }

  @Patch(':questionId')
  @RequirePermission('jobs.create')
  @ApiOperation({ summary: 'Update draft question or approve/retire a bank question' })
  updateQuestion(
    @Req() req: any,
    @Param('jobId') jobId: string,
    @Param('roundTemplateId') roundTemplateId: string,
    @Param('questionId') questionId: string,
    @Body() dto: UpdateBankQuestionDto,
  ) {
    return this.bankService.updateQuestion(
      req.user.orgId,
      jobId,
      roundTemplateId,
      questionId,
      dto,
    );
  }
}
