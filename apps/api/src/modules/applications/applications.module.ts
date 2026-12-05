import { Module } from '@nestjs/common';
import { ApplicationsController } from './applications.controller';
import { ApplicationsService } from './applications.service';
import { OtpModule } from '../otp/otp.module';
import { EmailModule } from '../email/email.module';
import { RoundsModule } from '../rounds/rounds.module';

@Module({
  imports: [OtpModule, EmailModule, RoundsModule],
  controllers: [ApplicationsController],
  providers: [ApplicationsService],
})
export class ApplicationsModule {}