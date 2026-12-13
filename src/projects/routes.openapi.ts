import type { OpenAPIObject, SchemaObject } from '@nestjs/swagger';
import { schemaRef } from '../common/api.openapi.js';

export function augmentRoutes(document: OpenAPIObject) {
  for (const path of ['/projects/{id}']) {
    const operation = document.paths[path]?.get;
    if (operation) operation.security = [{}, { 'access-token': [] }];
  }
  const schemas = document.components!.schemas!;
  const ownerActions = {
    type: 'object',
    properties: Object.fromEntries(
      ['edit', 'publish', 'delete', 'close', 'viewApplications', 'view'].map(
        (key) => [key, { type: 'boolean' }],
      ),
    ),
  } as const;
  schemas.OwnedProject = {
    allOf: [
      schemaRef('Project'),
      {
        type: 'object',
        properties: {
          pendingApplicationCount: { type: 'integer', minimum: 0 },
          actions: ownerActions,
          hiredParty: {
            type: 'object',
            nullable: true,
            properties: {
              type: { type: 'string', enum: ['Individual', 'Team'] },
              id: { type: 'string' },
              displayName: { type: 'string' },
              path: { type: 'string' },
              unavailable: { type: 'boolean' },
            },
          },
        },
      },
    ],
  };
  Object.assign(
    schemas.ProjectDetailResponse &&
      'properties' in schemas.ProjectDetailResponse
      ? schemas.ProjectDetailResponse.properties!
      : {},
    {
      hints: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            code: { type: 'string' },
            message: schemaRef('BilingualMessage'),
          },
        },
      },
      actions: {
        type: 'object',
        properties: {
          ...Object.fromEntries(
            [
              'edit',
              'publish',
              'delete',
              'close',
              'viewApplications',
              'view',
              'apply',
              'applyAsTeam',
              'report',
              'loginHint',
              'attachmentLoginHint',
              'alreadyApplied',
              'alreadyAppliedAsTeam',
              'completeProfileHint',
              'activeTeamRequiredHint',
              'individualsOnlyHint',
              'teamsOnlyHint',
            ].map((key) => [key, { type: 'boolean' }]),
          ),
          eligibleTeams: {
            type: 'array',
            items: {
              type: 'object',
              properties: { id: { type: 'string' }, name: { type: 'string' } },
            },
          },
        },
      },
    },
  );
  Object.assign(
    schemas.Project && 'properties' in schemas.Project
      ? schemas.Project.properties!
      : {},
    {
      closedOutcome: { type: 'string', enum: ['Completed', 'Cancelled'] },
      closedAt: { type: 'string', format: 'date-time' },
      statusLabel: schemaRef('BilingualMessage'),
      closedReason: {
        type: 'string',
        description: 'Owner/hired party only; never included publicly.',
      },
      files: {
        type: 'array',
        items: schemaRef('ProjectReference'),
        description: 'Authenticated viewers only; Draft owner only.',
      },
      pendingApplicationCount: {
        type: 'integer',
        minimum: 0,
        description: 'Owner only.',
      },
      engagementTypeLocked: { type: 'boolean', description: 'Owner only.' },
    },
  );
  Object.assign(
    schemas.MyProjectsResponse && 'properties' in schemas.MyProjectsResponse
      ? schemas.MyProjectsResponse.properties!
      : {},
    {
      projects: { type: 'array', items: schemaRef('OwnedProject') },
      counts: {
        type: 'object',
        properties: Object.fromEntries(
          ['All', 'Draft', 'Open', 'In Progress', 'Closed'].map((k) => [
            k,
            { type: 'integer', minimum: 0 },
          ]),
        ),
      },
      total: { type: 'integer' },
      page: { type: 'integer' },
      limit: { type: 'integer', enum: [10] },
      status: { type: 'string' },
      emptyMessage: schemaRef('BilingualMessage'),
    },
  );
  if (document.paths['/projects/me']?.get)
    document.paths['/projects/me'].get.parameters = [
      {
        name: 'status',
        in: 'query',
        schema: {
          type: 'string',
          enum: ['All', 'Draft', 'Open', 'In Progress', 'Closed'],
          default: 'All',
        },
      },
      {
        name: 'page',
        in: 'query',
        schema: { type: 'integer', minimum: 1, default: 1 },
      },
    ];
  for (const [path, verb] of [
    ['/projects/drafts', 'post'],
    ['/projects/publish', 'post'],
    ['/projects/{id}/publish', 'post'],
    ['/projects/{id}', 'put'],
  ] as const) {
    const body = document.paths[path]?.[verb]?.requestBody;
    if (body && !('$ref' in body)) {
      const multipart = body.content['multipart/form-data'];
      if (multipart) {
        multipart.schema = {
          allOf: [
            multipart.schema!,
            {
              type: 'object',
              properties: {
                files: {
                  type: 'array',
                  maxItems: 5,
                  items: { type: 'string', format: 'binary' },
                },
              },
            },
          ],
        };
        multipart.encoding = {
          requiredSkills: { contentType: 'application/json' },
          budget: { contentType: 'application/json' },
          retainedFileIds: { contentType: 'application/json' },
        };
      }
    }
  }
  const preview = document.paths['/projects/files/validate']?.post;
  if (preview)
    preview.requestBody = {
      required: true,
      content: {
        'multipart/form-data': {
          schema: {
            type: 'object',
            required: ['files'],
            properties: {
              files: {
                type: 'array',
                minItems: 1,
                maxItems: 5,
                items: { type: 'string', format: 'binary' },
              },
            },
          },
        },
      },
    };
  const download = document.paths['/projects/{id}/files/{fileId}']?.get;
  if (download)
    download.responses = {
      200: {
        description:
          'Private attachment download with original filename and no-store',
        content: {
          'application/octet-stream': {
            schema: { type: 'string', format: 'binary' },
          },
        },
      },
      ...Object.fromEntries(
        [401, 404, 503].map((status) => [
          status,
          {
            description: 'Bilingual error',
            content: { 'application/json': { schema: schemaRef('ApiError') } },
          },
        ]),
      ),
    };
  for (const name of [
    'SaveProjectDraftRequest',
    'PublishNewProjectRequest',
    'PublishDraftRequest',
    'EditProjectRequest',
  ]) {
    const schema = document.components?.schemas?.[name] as
      SchemaObject | undefined;
    if (schema?.properties) {
      schema.properties.preferredSkills = {
        type: 'array',
        maxItems: 10,
        uniqueItems: true,
        items: { type: 'string' },
      };
      schema.properties.minimumYearsOfExperience = {
        type: 'integer',
        minimum: 0,
        maximum: 50,
      };
    }
  }
}
