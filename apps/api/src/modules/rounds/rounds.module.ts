import { Module } from '@nestjs/common';
import { RoundsService } from './rounds.service';
import { RoundsController } from './rounds.controller';
import { RoundProgressionService } from './round-progression.service';
import {
  CandidateRoundProgressionController,
  StaffRoundProgressionController,
} from './round-progression.controller';
import { RoundGradingService } from './round-grading.service';
import { RoundQuestionBankService } from './round-question-bank.service';
import { RoundQuestionBankController } from './round-question-bank.controller';
import { DatabaseModule } from '../../database/database.module';
import { AiModule } from '../ai/ai.module';
import { CodeExecutionModule } from '../code-execution/code-execution.module';
import { EmailModule } from '../email/email.module';

@Module({
  imports: [DatabaseModule, AiModule, CodeExecutionModule, EmailModule],
  controllers: [
    RoundsController,
    CandidateRoundProgressionController,
    StaffRoundProgressionController,
    RoundQuestionBankController,
  ],
  providers: [
    RoundsService,
    RoundProgressionService,
    RoundGradingService,
    RoundQuestionBankService,
  ],
  exports: [
    RoundsService,
    RoundProgressionService,
    RoundGradingService,
    RoundQuestionBankService,
  ],
})
export class RoundsModule {}
