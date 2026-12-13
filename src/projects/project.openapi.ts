import { projectFields } from '../projects/project.openapi-fields.js';
import type { SchemaObject } from '@nestjs/swagger';
import { saveDraftSchema, publishNewSchema } from './project.schemas.js';

export const lifecycleRequestNames = new Map<unknown, string>([
  [saveDraftSchema, 'SaveProjectDraftRequest'],
  [publishNewSchema, 'PublishNewProjectRequest'],
]);

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const object = (
  properties: SchemaObject['properties'],
  required: string[] = [],
): SchemaObject => ({ type: 'object', properties, required });

const str = (maxLength?: number): SchemaObject => ({
  type: 'string',
  ...(maxLength ? { maxLength } : {}),
});

const bool: SchemaObject = { type: 'boolean' };

const integer: SchemaObject = { type: 'integer', minimum: 0 };

const date: SchemaObject = { type: 'string', format: 'date-time' };

const array = (name: string): SchemaObject => ({
  type: 'array',
  items: ref(name),
});

export const lifecycleApiSchemas: Record<string, SchemaObject> = {
  SaveProjectDraftRequest: object(projectFields, ['title']),
  PublishNewProjectRequest: object(
    {
      ...projectFields,
      description: { ...projectFields.description, minLength: 50 },
      requiredSkills: { ...projectFields.requiredSkills, minItems: 1 },
      confirm: { type: 'boolean', enum: [true] },
      requestId: {
        type: 'string',
        format: 'uuid',
        description:
          'Generate once per new form submission. Reuse for retries/double clicks; duplicate publication returns409.',
      },
    },
    [
      'title',
      'description',
      'requiredSkills',
      'engagementType',
      'confirm',
      'requestId',
    ],
  ),
  Project: object(
    {
      id: { type: 'string', format: 'uuid' },
      ...projectFields,
      status: {
        type: 'string',
        enum: ['Draft', 'Open', 'In Progress', 'Closed'],
      },
      revision: integer,
      createdAt: date,
      updatedAt: date,
      publishedAt: date,
      closedReason: str(),
    },
    [
      'id',
      'title',
      'description',
      'requiredSkills',
      'status',
      'revision',
      'createdAt',
      'updatedAt',
    ],
  ),
  ProjectClient: object({ id: str(), displayName: str(), unavailable: bool }, [
    'displayName',
  ]),
  ProjectSavedResponse: object(
    {
      code: str(),
      message: ref('BilingualMessage'),
      project: ref('Project'),
      freePostingsRemaining: integer,
    },
    ['code', 'message', 'project'],
  ),
  MyProjectsResponse: object(
    {
      projects: array('Project'),
      draftCount: integer,
      draftLimit: { type: 'integer', enum: [10] },
      canCreateDraft: bool,
      canPublishNew: bool,
      publishedCount: integer,
      freePostingsRemaining: integer,
    },
    [
      'projects',
      'draftCount',
      'draftLimit',
      'canCreateDraft',
      'canPublishNew',
      'publishedCount',
      'freePostingsRemaining',
    ],
  ),
  ProjectDetailResponse: object(
    {
      project: ref('Project'),
      team: object({
        id: str(),
        displayName: str(),
        path: str(),
        unavailable: bool,
        message: ref('BilingualMessage'),
      }),
      client: ref('ProjectClient'),
      actions: object({ publish: bool, apply: bool, loginHint: bool }),
    },
    ['project', 'client', 'actions'],
  ),
  PublicProjectsResponse: object(
    {
      projects: {
        type: 'array',
        items: {
          allOf: [ref('Project'), object({ client: ref('ProjectClient') })],
        },
      },
      total: integer,
      page: integer,
      limit: integer,
    },
    ['projects', 'total', 'page', 'limit'],
  ),
  ProjectPublishEligibility: object(
    {
      canPublish: bool,
      expectedRevision: integer,
      freePostingsRemaining: integer,
      includesThisPublication: bool,
    },
    [
      'canPublish',
      'expectedRevision',
      'freePostingsRemaining',
      'includesThisPublication',
    ],
  ),
};

export const lifecycleResponses: Record<string, [number, string]> = {
  Projects_mine: [200, 'MyProjectsResponse'],
  Projects_draft: [201, 'ProjectSavedResponse'],
  Projects_publishNew: [201, 'ProjectSavedResponse'],
  Projects_eligibility: [200, 'ProjectPublishEligibility'],
  Projects_publishDraft: [200, 'ProjectSavedResponse'],
  Projects_list: [200, 'PublicProjectsResponse'],
  Projects_get: [200, 'ProjectDetailResponse'],
};
