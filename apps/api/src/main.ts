import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { IoAdapter } from '@nestjs/platform-socket.io';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { PrismaService } from './database/prisma.service';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { SanitizeInterceptor } from './common/interceptors/sanitize.interceptor';
import './modules/queue/interview-status.worker';
import './modules/queue/interview-reminder.worker';
import './modules/queue/assessment-timers.worker';
import './modules/queue/assessment-grading.worker';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn', 'log', 'debug'],
    rawBody: true,
  });

  app.useWebSocketAdapter(new IoAdapter(app)); 
  app.use(helmet());
  app.enableCors({
  origin: 'http://localhost:3000',
  credentials: true,
});
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalInterceptors(new SanitizeInterceptor());

  const config = new DocumentBuilder()
    .setTitle('HireSync API')
    .setDescription('HireSync backend API documentation')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('docs', app, document);

  await app.listen(5000);

  const prisma = app.get(PrismaService);
  await prisma.$queryRaw`SELECT 1`;

  console.log('🚀 Backend Running');
  console.log('🌐 http://localhost:5000');
  console.log('📘 Swagger: http://localhost:5000/docs');
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});