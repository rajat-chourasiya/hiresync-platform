import { Controller, Post, Body } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { OtpService } from './otp.service';
import { SendOtpDto } from './dto/send-otp.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';

@ApiTags('otp')
@Controller('otp')
export class OtpController {
  constructor(private otpService: OtpService) {}

  @Post('send')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @ApiOperation({ summary: 'Send OTP (rate-limited: 3/min per IP)' })
  send(@Body() dto: SendOtpDto) {
    return this.otpService.send(dto.email, dto.purpose);
  }

  @Post('verify')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Verify OTP (rate-limited: 5/min per IP)' })
  verify(@Body() dto: VerifyOtpDto) {
    return this.otpService.verify(dto.email, dto.purpose, dto.otp, false);
  }
}