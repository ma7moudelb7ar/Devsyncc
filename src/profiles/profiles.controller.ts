import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UploadedFiles,
  UseGuards,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/session/auth.guard.js';
import { OptionalAuthGuard } from '../auth/session/optional-auth.guard.js';
import { ProfileErrorsFilter } from './profile-errors.filter.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import type { ImageFile } from '../storage/s3.service.js';
import { ProfilesService } from './profiles.service.js';
import {
  saveProfileSchema,
  availabilitySchema,
  addPortfolioSchema,
  editPortfolioSchema,
  deletePortfolioSchema,
  type EditPortfolioInput,
  type SaveProfileInput,
  type AddPortfolioInput,
} from './profile.schemas.js';
import {
  ProfilePhotoUpload,
  PortfolioImagesUpload,
} from './profile-upload.interceptor.js';
import type { Availability } from './profile.schema.js';
import { ApiDeveloperErrors } from './profile.api-errors.js';
type AuthRequest = { auth: AuthContext };
@ApiTags('Developer profiles')
@UseFilters(ProfileErrorsFilter)
@Controller('developers')
export class ProfilesController {
  constructor(
    @Inject(ProfilesService) private readonly profiles: ProfilesService,
  ) {}
  @Get('me/profile')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @ApiDeveloperErrors()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Get my developer profile and completion prompt',
    description:
      'Active regular Developers only. Returns profile=null and account-name defaults before first creation; no partial profile is saved.',
  })
  @ApiResponse({
    status: 200,
    description: 'Saved profile or the localized incomplete-profile prompt.',
    schema: { $ref: '#/components/schemas/MyDeveloperProfileResponse' },
  })
  mine(@Req() request: AuthRequest) {
    return this.profiles.mine(request.auth.user);
  }
  @Put('me/profile')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @ApiDeveloperErrors()
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(ProfilePhotoUpload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiBody({
    schema: { $ref: '#/components/schemas/SaveDeveloperProfileRequest' },
  })
  @ApiOperation({
    summary: 'Create or edit my developer profile',
    description:
      'Full save of required name/headline/skills/experience; no drafts. First save defaults to Available and recommendations=true. JSON arrays/booleans work directly; multipart arrays use JSON strings, e.g. ["nestjs","mongodb"]. Optional photo is a single JPG/PNG/WebP <=2 MiB; decoded and re-encoded before S3. Omit photo to retain it, or set removePhoto=true. Never supply an S3 key or user ID. Concurrent saves return 409 rather than overwrite newer data.',
  })
  @ApiResponse({
    status: 200,
    description:
      'PROFILE_CREATED or PROFILE_UPDATED. Complete profile, immediately visible via public GET.',
    schema: { $ref: '#/components/schemas/SaveDeveloperProfileResponse' },
  })
  save(
    @Req() request: AuthRequest,
    @Body({ schema: saveProfileSchema }) input: SaveProfileInput,
    @UploadedFiles() files?: { photo?: ImageFile[] },
  ) {
    return this.profiles.save(request.auth.user, input, files?.photo?.[0]);
  }
  @Patch('me/availability')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @ApiDeveloperErrors()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Set my availability immediately',
    description:
      'Requires an existing profile. No expiry or automatic project-based changes. Not Available only excludes ranked recommendations; Busy remains eligible. Neither status blocks normal account actions. Save failure preserves the previous database value.',
  })
  @ApiBody({ schema: { $ref: '#/components/schemas/AvailabilityRequest' } })
  @ApiResponse({
    status: 200,
    description: 'AVAILABILITY_UPDATED with the saved value.',
    schema: { $ref: '#/components/schemas/AvailabilityResponse' },
  })
  availability(
    @Req() request: AuthRequest,
    @Body({ schema: availabilitySchema }) input: { availability: Availability },
  ) {
    return this.profiles.availability(request.auth.user, input.availability);
  }
  @Get('me/portfolio')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @ApiDeveloperErrors()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List my portfolio newest first and check addition eligibility',
  })
  @ApiResponse({
    status: 200,
    description: 'items, count, limit=20 and canAdd.',
    schema: { $ref: '#/components/schemas/PortfolioListResponse' },
  })
  portfolio(@Req() request: AuthRequest) {
    return this.profiles.portfolio(request.auth.user);
  }
  @Post('me/portfolio')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @ApiDeveloperErrors()
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(PortfolioImagesUpload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiBody({ schema: { $ref: '#/components/schemas/AddPortfolioRequest' } })
  @ApiOperation({
    summary: 'Add a portfolio item',
    description:
      'Requires an existing Developer profile. Title <=100, 1–10 active catalog technologies, optional description <=1000 and HTTP(S) links. Up to five real images <=2 MiB each; first is the cover. Max20 is enforced atomically even for concurrent requests. Saves immediately/publicly, newest first. Cancel before submission writes nothing; uploaded assets are cleaned up if persistence fails. Use PUT/DELETE /developers/me/portfolio/:itemId to edit/remove.',
  })
  @ApiResponse({
    status: 201,
    description: 'PORTFOLIO_ADDED, saved item and current count.',
    schema: { $ref: '#/components/schemas/PortfolioAddedResponse' },
  })
  addPortfolio(
    @Req() request: AuthRequest,
    @Body({ schema: addPortfolioSchema }) input: AddPortfolioInput,
    @UploadedFiles() files?: { images?: ImageFile[] },
  ) {
    return this.profiles.addPortfolio(request.auth.user, input, files?.images);
  }
  @Get(':id/profile')
  @UseGuards(OptionalAuthGuard)
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @ApiResponse({
    status: 404,
    description:
      'PROFILE_NOT_FOUND. Missing, inactive or non-developer accounts do not expose profile data.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Read public developer profile data',
    description:
      'Active Developers with a saved profile only. Optional bearer token enables viewer actions; absent token is a visitor, invalid supplied token returns 401. Shows availability, portfolio, Admin verification badge, team links and frontend action flags. Email verification does not grant the badge. X-Robots-Tag: noindex, nofollow. No email, credentials, S3 keys, security versions or recommendation settings.',
  })
  @ApiResponse({
    status: 200,
    description: 'Public profile with availability and portfolio.',
    schema: { $ref: '#/components/schemas/PublicDeveloperProfileResponse' },
  })
  publicProfile(
    @Param('id') id: string,
    @Req() request: { auth?: AuthContext },
  ) {
    return this.profiles.publicProfile(id, request.auth?.user);
  }
  @Get('me/portfolio/:itemId')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Get my portfolio item for editing' })
  ownItem(@Req() request: AuthRequest, @Param('itemId') id: string) {
    this.profiles.assertDeveloper(request.auth.user);
    return this.profiles.portfolioItem(request.auth.user.id, id);
  }
  @Get(':id/portfolio/:itemId')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @ApiOperation({ summary: 'Read a public portfolio item' })
  item(@Param('id') id: string, @Param('itemId') itemId: string) {
    return this.profiles.portfolioItem(id, itemId);
  }
  @Put('me/portfolio/:itemId')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @UseInterceptors(PortfolioImagesUpload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiOperation({
    summary: 'Edit my portfolio item; last save wins',
    description:
      'Full item save. retainedImageIds contains image IDs from GET. Omitted retained IDs are removed. Optional imageOrder contains retained IDs and new:0, new:1 etc. First image is cover. Creation date and position stay unchanged. Removed images cannot be restored by a stale edit.',
  })
  editItem(
    @Req() request: AuthRequest,
    @Param('itemId') id: string,
    @Body({ schema: editPortfolioSchema }) input: EditPortfolioInput,
    @UploadedFiles() files?: { images?: ImageFile[] },
  ) {
    return this.profiles.editPortfolio(
      request.auth.user,
      id,
      input,
      files?.images,
    );
  }
  @Delete('me/portfolio/:itemId')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Permanently delete my portfolio item',
    description:
      'Requires confirmDeletion=true. No password. Removes images after database commit and frees a slot.',
  })
  deleteItem(
    @Req() request: AuthRequest,
    @Param('itemId') id: string,
    @Body({ schema: deletePortfolioSchema }) _input: { confirmDeletion: true },
  ) {
    return this.profiles.deletePortfolio(request.auth.user, id);
  }
}
