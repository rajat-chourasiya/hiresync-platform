import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './modules/health/health.module';
import { TenantMiddleware } from './common/middleware/tenant.middleware';
import { AuthModule } from './modules/auth/auth.module';
import { APP_GUARD } from '@nestjs/core/constants';
import { ThrottlerModule } from '@nestjs/throttler';
import { CandidateThrottlerGuard } from './common/guards/candidate-throttler.guard';
import { JobsModule } from './modules/jobs/jobs.module';
import { ApplicationsModule } from './modules/applications/applications.module';
import { OtpModule } from './modules/otp/otp.module';
import { InterviewsModule } from './modules/interviews/interviews.module';
import { UsersModule } from './modules/users/users.module';
import { CandidatePortalModule } from './modules/candidate-portal/candidate-portal.module';
import { CandidateAuthModule } from './modules/candidate-auth/candidate-auth.module';
import { CodeExecutionModule } from './modules/code-execution/code-execution.module';
import { InterviewChatModule } from './modules/interview-chat/interview-chat.module';
import { GatewayModule } from './gateway/gateway.module';
import { FeedbackModule } from './modules/feedback/feedback.module';
import { HiringPipelineModule } from './modules/hiring-pipeline/hiring-pipeline.module';
import './modules/queue/ai-analysis.worker';
import { BillingModule } from './modules/billing/billing.module';
import { QuestionsModule } from './modules/questions/questions.module';
import { ComparisonModule } from './modules/comparison/comparison.module';
import { RolesModule } from './modules/roles/roles.module';
import { RoundsModule } from './modules/rounds/rounds.module';
import { AssessmentsModule } from './modules/assessments/assessments.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DatabaseModule,
    HealthModule,
    AuthModule,
    JobsModule,
    ApplicationsModule,
    OtpModule,
    InterviewsModule,
    UsersModule,
    CandidatePortalModule,
    CandidateAuthModule,
    CodeExecutionModule,
    InterviewChatModule,
    GatewayModule,
    HiringPipelineModule,
    FeedbackModule,
    BillingModule,
    QuestionsModule,
    ComparisonModule,
    RolesModule,
    RoundsModule,
    AssessmentsModule,
    ThrottlerModule.forRoot([{
      ttl: Number(process.env.THROTTLE_TTL) * 1000,
      limit: Number(process.env.THROTTLE_LIMIT),
    }]),
  ],
  controllers: [AppController],
  providers: [AppService, { provide: APP_GUARD, useClass: CandidateThrottlerGuard },],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TenantMiddleware).forRoutes('*');
  }
}
