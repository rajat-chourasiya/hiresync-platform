import { Module } from '@nestjs/common';
import { RoundsService } from './rounds.service';
import { RoundsController } from './rounds.controller';
import { RoundProgressionService } from './round-progression.service';
import {
  CandidateRoundProgressionController,
  StaffRoundProgressionController,
} from './round-progression.controller';
import { RoundGradingService } from './round-grading.service';
import { DatabaseModule } from '../../database/database.module';
import { AiModule } from '../ai/ai.module';

@Module({
  imports: [DatabaseModule, AiModule],
  controllers: [
    RoundsController,
    CandidateRoundProgressionController,
    StaffRoundProgressionController,
  ],
  providers: [RoundsService, RoundProgressionService, RoundGradingService],
  exports: [RoundsService, RoundProgressionService, RoundGradingService],
})
export class RoundsModule {}
