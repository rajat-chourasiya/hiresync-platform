import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { RoundsModule } from '../rounds/rounds.module';
import { AssessmentsService } from './assessments.service';
import {
  CandidateAssessmentsController,
  StaffAssessmentsController,
} from './assessments.controller';

@Module({
  imports: [DatabaseModule, RoundsModule],
  controllers: [StaffAssessmentsController, CandidateAssessmentsController],
  providers: [AssessmentsService],
  exports: [AssessmentsService],
})
export class AssessmentsModule {}
