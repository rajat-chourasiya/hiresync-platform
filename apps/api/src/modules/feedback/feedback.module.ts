import { Module } from '@nestjs/common';
import { FeedbackController } from './feedback.controller';
import { FeedbackService } from './feedback.service';
import { FeedbackSummaryService } from './feedback-summary.service';
import { AiModule } from '../ai/ai.module';
import { RoundsModule } from '../rounds/rounds.module';

@Module({
  imports: [AiModule, RoundsModule],
  controllers: [FeedbackController],
  providers: [FeedbackService, FeedbackSummaryService],
})
export class FeedbackModule {}