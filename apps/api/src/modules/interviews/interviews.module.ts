import { Module } from '@nestjs/common';

import { InterviewsService } from './interviews.service';
import { InterviewsController } from './interviews.controller';
import { VideoModule } from '../video/video.module';
import { EmailModule } from '../email/email.module';
import { RoundsModule } from '../rounds/rounds.module';

@Module({
  imports: [VideoModule, EmailModule, RoundsModule],
  controllers: [InterviewsController],
  providers: [InterviewsService],
  exports: [InterviewsService]
})
export class InterviewsModule {}