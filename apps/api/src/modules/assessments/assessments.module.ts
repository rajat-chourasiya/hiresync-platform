import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { RoundsModule } from '../rounds/rounds.module';
import { CodeExecutionModule } from '../code-execution/code-execution.module';
import { AssessmentsService } from './assessments.service';
import {
  CandidateAssessmentsController,
  StaffAssessmentsController,
} from './assessments.controller';

@Module({
  imports: [DatabaseModule, RoundsModule, CodeExecutionModule],
  controllers: [StaffAssessmentsController, CandidateAssessmentsController],
  providers: [AssessmentsService],
  exports: [AssessmentsService],
})
export class AssessmentsModule {}
