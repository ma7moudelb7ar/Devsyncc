import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import type { ReferenceUpload } from '../projects/project-files.service.js';
import {
  VerificationRequestsService,
  verificationSubmit,
} from './verification-requests.service.js';
export const verificationCancel = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    confirm: z.literal(true),
  })
  .strict();
@Controller('me/verification')
@UseGuards(AuthGuard)
@ApiBearerAuth('access-token')
@ApiTags('Profile verification')
export class VerificationRequestsController {
  constructor(
    @Inject(VerificationRequestsService)
    private service: VerificationRequestsService,
  ) {}
  @Post('document')
  @UseInterceptors(
    FileInterceptor('document', {
      limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['document'],
      properties: { document: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({
    summary:
      'US71 Scan and stage professional proof for 24 hours; no document download for user',
  })
  upload(
    @Req() req: { auth: AuthContext },
    @UploadedFile() file?: ReferenceUpload,
  ) {
    return this.service.upload(req.auth.user, file);
  }
  @Delete('document/:id')
  @ApiOperation({ summary: 'US71 Discard an unsubmitted staged document' })
  discard(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    return this.service.discard(req.auth.user, id);
  }
  @Post()
  @ApiOperation({
    summary: 'US71 Submit a consented, idempotent verification request',
  })
  submit(
    @Req() req: { auth: AuthContext },
    @Body({ schema: verificationSubmit })
    input: z.output<typeof verificationSubmit>,
  ) {
    return this.service.submit(req.auth.user, input);
  }
  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US71 Cancel a Pending request before administrative claim',
  })
  cancel(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: verificationCancel })
    input: z.output<typeof verificationCancel>,
  ) {
    return this.service.cancel(req.auth.user, id, input.expectedRevision);
  }
}
