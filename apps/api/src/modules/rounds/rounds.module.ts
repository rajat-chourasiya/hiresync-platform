import { Module } from '@nestjs/common';
import { RoundsService } from './rounds.service';
import { RoundsController } from './rounds.controller';
import { RoundProgressionService } from './round-progression.service';
import {
  CandidateRoundProgressionController,
  StaffRoundProgressionController,
} from './round-progression.controller';
import { DatabaseModule } from '../../database/database.module';

@Module({
  imports: [DatabaseModule],
  controllers: [
    RoundsController,
    CandidateRoundProgressionController,
    StaffRoundProgressionController,
  ],
  providers: [RoundsService, RoundProgressionService],
  exports: [RoundsService, RoundProgressionService],
})
export class RoundsModule {}
