import {
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { NotificationEmailService } from './notification-email.service.js';
@Controller('notifications/email')
@ApiTags('Notification email')
export class NotificationEmailController {
  constructor(
    @Inject(NotificationEmailService) private service: NotificationEmailService,
  ) {}
  @Get('unsubscribe')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header(
    'Content-Security-Policy',
    "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
  )
  @ApiOperation({
    summary:
      'US56 Scoped email unsubscribe confirmation; GET changes no preferences',
  })
  async preview(@Query('token') token: string) {
    await this.service.unsubscribe(token, false);
    return `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>DevSync</title><h1>إيقاف هذا النوع من الإيميلات</h1><p>Unsubscribe from this notification category</p><form method="post" action="unsubscribe?token=${token}"><button type="submit">تأكيد / Confirm</button></form></html>`;
  }
  @Post('unsubscribe')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US56 Confirm scoped unsubscribe without login; account/security mail is excluded',
  })
  unsubscribe(@Query('token') token: string) {
    return this.service.unsubscribe(token, true);
  }
}
