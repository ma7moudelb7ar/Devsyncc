import {
  Body,
  Delete,
  Put,
  StreamableFile,
  UploadedFiles,
  UseInterceptors,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiTags,
  ApiConsumes,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/session/auth.guard.js';
import { OptionalAuthGuard } from '../auth/session/optional-auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { ProfileErrorsFilter } from '../profiles/profile-errors.filter.js';
import { apiError } from '../common/api-messages.js';
import { ProjectsService } from './projects.service.js';
import { ProjectFilesUpload } from './project-upload.interceptor.js';
import {
  ProjectFilesService,
  type ReferenceUpload,
} from './project-files.service.js';
import {
  saveDraftSchema,
  publishNewSchema,
  publishDraftSchema,
  listProjectsSchema,
  type SaveDraftInput,
  type PublishNewInput,
  type PublishDraftInput,
  editProjectSchema,
  closeProjectSchema,
  deleteDraftSchema,
  myProjectsSchema,
  type EditProjectInput,
} from './project.schemas.js';
@ApiTags('Projects')
@UseFilters(ProfileErrorsFilter)
@Controller('projects')
export class ProjectsController {
  constructor(
    @Inject(ProjectsService) private projects: ProjectsService,
    @Inject(ProjectFilesService) private media: ProjectFilesService,
  ) {}
  @Get('me')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'My projects, draft limit and remaining free publications',
    description:
      'US33 Active Client only. status=All/Draft/Open/In Progress/Closed; page>=1, fixed10/page. Newest update first, per-tab counts, Pending application counts, hired party and owner actions. At most10 drafts and2 lifetime publications. Ten drafts do not prevent direct publication when quota remains.',
  })
  mine(
    @Req() req: { auth: AuthContext },
    @Query({ schema: myProjectsSchema })
    query: { status: string; page: number },
  ) {
    return this.projects.mine(req.auth.user, query.status, query.page);
  }
  @Post('files/validate')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @UseInterceptors(ProjectFilesUpload)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'US34 Check selected files without storing them',
    description:
      'Client only. Per-file results; keep accepted local files and submit them with the final save. Every final upload is scanned again. Cancelling stores nothing.',
  })
  validateFiles(
    @Req() req: { auth: AuthContext },
    @UploadedFiles() files?: { files?: ReferenceUpload[] },
  ) {
    if (
      req.auth.user.role !== 'Client' ||
      req.auth.user.status !== 'Active' ||
      req.auth.user.accountType !== 'User'
    )
      throw apiError(403, 'PROJECT_CLIENT_ONLY');
    return this.media.preview(files?.files ?? []);
  }
  @Post('drafts')
  @UseInterceptors(ProjectFilesUpload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'US27 Save a private draft',
    description:
      'Only title 5–100 required. Optional description <=3000, <=10 active catalog skills, engagementType Individual/Team/Either, positive budget min/max with USD/EGP currency, estimatedDuration. Owner-only visibility. Does not use free publication quota.',
  })
  draft(
    @Req() req: { auth: AuthContext },
    @Body({ schema: saveDraftSchema }) input: SaveDraftInput,
    @UploadedFiles() files?: { files?: ReferenceUpload[] },
  ) {
    return this.projects.saveDraft(req.auth.user, input, files?.files);
  }
  @Post('publish')
  @UseInterceptors(ProjectFilesUpload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'US28 Create and publish directly',
    description:
      'confirm=true. Requires title5–100, description50–3000, 1–10 skills and engagementType. Atomic quota/project write, maximum2 lifetime published projects including Closed/Cancelled. Creates no intermediate draft and does not use draft capacity.',
  })
  publishNew(
    @Req() req: { auth: AuthContext },
    @Body({ schema: publishNewSchema }) input: PublishNewInput,
    @UploadedFiles() files?: { files?: ReferenceUpload[] },
  ) {
    return this.projects.publishNew(req.auth.user, input, files?.files);
  }
  @Get(':id/publish-eligibility')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Validate saved draft and preview publication confirmation',
    description:
      'Owner only. Returns expectedRevision and freePostingsRemaining including this publication. Missing/invalid fields return localized field errors. For unsaved form changes use current project.revision from GET and send changes in publish request.',
  })
  eligibility(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    return this.projects.eligibility(req.auth.user, id);
  }
  @Post(':id/publish')
  @UseInterceptors(ProjectFilesUpload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'US28 Publish my existing draft',
    description:
      'confirm=true and expectedRevision from GET. Optional project fields complete/replace form fields before publication. Required publication fields validated after merging. Double publication returns409 and consumes one posting only; failure preserves draft and quota.',
  })
  publishDraft(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: publishDraftSchema }) input: PublishDraftInput,
    @UploadedFiles() files?: { files?: ReferenceUpload[] },
  ) {
    return this.projects.publishDraft(req.auth.user, id, input, files?.files);
  }
  @Put(':id')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @UseInterceptors(ProjectFilesUpload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiOperation({
    summary: 'US29 Edit my Draft or Open project',
    description:
      'Full form save. expectedRevision from GET; stale edits return409. retainedFileIds omitted keeps existing files, [] removes all. At most five retained plus new files. Engagement type locks after the first application. No publication quota consumed.',
  })
  edit(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: editProjectSchema }) input: EditProjectInput,
    @UploadedFiles() files?: { files?: ReferenceUpload[] },
  ) {
    return this.projects.edit(req.auth.user, id, input, files?.files);
  }
  @Post(':id/close')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'US30 Permanently close my project',
    description:
      'confirm=true. Completed requires In Progress; Cancelled allows Open/In Progress. Optional reason<=300, visible to owner/hired party only. No quota refund or reopening. Durable events notify pending applicants and hired parties, release blockers and integrate future Applications/Chat.',
  })
  close(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: closeProjectSchema })
    input: {
      outcome: 'Completed' | 'Cancelled';
      reason: string;
      confirm: true;
    },
  ) {
    return this.projects.close(req.auth.user, id, input);
  }
  @Delete(':id')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'US31 Permanently delete my Draft',
    description:
      'confirm=true. Owner only; published projects cannot be deleted. Frees a draft slot. Files are removed through durable cleanup; old URL returns404.',
  })
  deleteDraft(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: deleteDraftSchema }) _input: { confirm: true },
  ) {
    return this.projects.deleteDraft(req.auth.user, id);
  }
  @Get(':id/files/:fileId')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('access-token')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary: 'US34 Download a reference file',
    description:
      'Authenticated streaming download, never a public/presigned S3 redirect. Draft owner only; published files available to signed-in users. Download uses original filename.',
  })
  async download(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Param('fileId') fileId: string,
  ) {
    const file = await this.projects.download(req.auth.user, id, fileId);
    return new StreamableFile(file.stream.body, {
      type: file.contentType,
      length: file.size,
      disposition: `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(file.filename).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`,
    });
  }
  @Get()
  @ApiOperation({
    summary: 'List published Open projects',
    description:
      'Public, newest first. search matches title; page>=1, limit1–50 (default20). Drafts excluded. Client displayName only; no private Client details. Foundation for later project-search stories.',
  })
  list(
    @Query({ schema: listProjectsSchema })
    input: {
      search: string;
      page: number;
      limit: number;
    },
  ) {
    return this.projects.list(input.search, input.page, input.limit);
  }
  @Get(':id')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @UseGuards(OptionalAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'US32 Read public project details or my private draft',
    description:
      'Open/In Progress/published Closed public, noindex. Optional bearer token; Draft visible only to its Client owner. Unknown/private URLs share404. Canonical Client displayName; profile link when signed in. Application counts owner only, closed reason owner/hired only. No file names/download paths for visitors. Contextual Apply/ApplyAsTeam, owner actions and bilingual hints.',
  })
  get(@Param('id') id: string, @Req() req: { auth?: AuthContext }) {
    return this.projects.get(id, req.auth?.user);
  }
}
