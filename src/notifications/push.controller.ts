import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { PushService } from './push.service.js';
export const registration = z
  .object({
    token: z.string().min(20).max(4096),
    installationId: z.uuid(),
    platform: z.enum(['android', 'ios']),
    appVersion: z.string().trim().min(1).max(50),
    language: z.enum(['ar', 'en']).default('ar'),
  })
  .strict();
const presence = z
  .object({
    conversationId: z
      .union([z.uuid(), z.string().regex(/^team:[a-f0-9-]{36}$/)])
      .optional(),
  })
  .strict();
@Controller('me/push-devices')
@UseGuards(AuthGuard)
@ApiBearerAuth('access-token')
@ApiTags('Mobile push')
export class PushController {
  constructor(@Inject(PushService) private push: PushService) {}
  @Get('badge')
  @ApiOperation({
    summary:
      'US57 Current notification+chat badge; mobile clears its local badge at zero',
  })
  badge(@Req() req: { auth: AuthContext }) {
    return this.push.badge(req.auth.user.id);
  }
  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US57 Register/rotate this mobile installation; a sixth device evicts the least recently used',
  })
  register(
    @Req() req: { auth: AuthContext },
    @Body({ schema: registration }) body: z.output<typeof registration>,
  ) {
    return this.push.register(req.auth.user.id, req.auth.sessionId, body);
  }
  @Get()
  @ApiOperation({ summary: 'US57 My device metadata, never provider tokens' })
  list(@Req() req: { auth: AuthContext }) {
    return this.push.devices
      .find({ userId: req.auth.user.id })
      .select('_id platform appVersion language registeredAt lastUsedAt')
      .sort({ lastUsedAt: -1 })
      .lean();
  }
  @Post(':id/presence')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US57 Renew foreground conversation presence every 30 seconds; omit conversation when backgrounded',
  })
  presence(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: presence }) body: z.output<typeof presence>,
  ) {
    return this.push.presence(
      req.auth.user.id,
      req.auth.sessionId,
      id,
      body.conversationId,
    );
  }
  @Delete(':id')
  @ApiOperation({ summary: 'US57 Remove my registered device' })
  async remove(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    await this.push.devices.deleteOne({ _id: id, userId: req.auth.user.id });
    return { removed: true };
  }
}
