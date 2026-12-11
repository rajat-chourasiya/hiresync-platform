import { Controller, Post, Get, Param, Body, Headers, UseGuards, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BillingService } from './billing.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { VerifyPaymentDto } from './dto/verify-payment.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import type { RawBodyRequest } from '@nestjs/common';

@ApiTags('billing')
@Controller('billing')
export class BillingController {
  constructor(private billingService: BillingService) {}

  @Post('create-order')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  createOrder(@Req() req: any, @Body() dto: CreateOrderDto) {
    return this.billingService.createOrder(req.user.orgId, dto);
  }

  @Post('verify-payment')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  verifyPayment(@Req() req: any, @Body() dto: VerifyPaymentDto) {
    return this.billingService.verifyPayment(req.user.orgId, dto);
  }

  @Get('payments/:id/receipt-url')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get short-lived signed download URL for an org payment receipt' })
  getReceiptUrl(@Req() req: any, @Param('id') id: string) {
    return this.billingService.getReceiptDownloadUrl(req.user.orgId, id);
  }

  @Post('webhook')
  async webhook(@Req() req: RawBodyRequest<Request>, @Headers('x-razorpay-signature') signature: string) {
    return this.billingService.handleWebhook(req.rawBody!.toString(), signature);
  }
}