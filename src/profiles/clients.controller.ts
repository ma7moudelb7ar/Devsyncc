import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Param,
  Put,
  Req,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
  UseFilters,
} from '@nestjs/common';
import { ProfileErrorsFilter } from './profile-errors.filter.js';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { ClientsService } from './clients.service.js';
import { saveClientSchema, type SaveClientInput } from './profile.schemas.js';
import { ProfilePhotoUpload } from './profile-upload.interceptor.js';
import type { ImageFile } from '../storage/s3.service.js';
@ApiTags('Client profiles')
@UseFilters(ProfileErrorsFilter)
@ApiBearerAuth('access-token')
@UseGuards(AuthGuard)
@Controller('clients')
export class ClientsController {
  constructor(@Inject(ClientsService) private clients: ClientsService) {}
  @Get('me/profile')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Get my Client profile',
    description:
      'Name from registration is available immediately; optional fields never block publishing a project.',
  })
  mine(@Req() req: { auth: AuthContext }) {
    return this.clients.mine(req.auth.user);
  }
  @Put('me/profile')
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(ProfilePhotoUpload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiOperation({
    summary: 'Save my Client profile',
    description:
      'Only fullName required (1–100). companyName <=100, about <=1000, ISO country, HTTP(S) website, optional photo <=2 MiB. Company is displayName when set. Omit photo to retain, removePhoto=true to delete. Private details require login.',
  })
  save(
    @Req() req: { auth: AuthContext },
    @Body({ schema: saveClientSchema }) input: SaveClientInput,
    @UploadedFiles() files?: { photo?: ImageFile[] },
  ) {
    return this.clients.save(req.auth.user, input, files?.photo?.[0]);
  }
  @Get(':id/profile')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'View Client details as a signed-in user',
    description:
      'Explicit safe profile fields; never exposes email or security information. Visitors only receive display names from future project responses.',
  })
  get(@Param('id') id: string) {
    return this.clients.get(id);
  }
}
