import { Controller, Post, Body } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CandidateAuthService } from './candidate-auth.service';
import { RequestCandidateLoginDto, VerifyCandidateLoginDto } from './dto/candidate-login.dto';

@ApiTags('candidate-auth')
@Controller('candidate-auth')
export class CandidateAuthController {
  constructor(private candidateAuthService: CandidateAuthService) {}

  @Post('login/request')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @ApiOperation({ summary: 'Request candidate login OTP (rate-limited: 3/min per IP)' })
  request(@Body() dto: RequestCandidateLoginDto) {
    return this.candidateAuthService.requestLogin(dto.orgId, dto.email);
  }

  @Post('login/verify')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Verify candidate login OTP (rate-limited: 5/min per IP)' })
  verify(@Body() dto: VerifyCandidateLoginDto) {
    return this.candidateAuthService.verifyLogin(dto.orgId, dto.email, dto.otp);
  }
}