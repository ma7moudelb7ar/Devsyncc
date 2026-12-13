import type { SchemaObject } from '@nestjs/swagger';
import {
  individualApplicationSchema,
  teamApplicationSchema,
  withdrawApplicationSchema,
  acceptApplicationSchema,
} from './application.schemas.js';
import { projectFields } from '../projects/project.openapi-fields.js';

export const applicationRequestNames = new Map<unknown, string>([
  [individualApplicationSchema, 'IndividualApplicationRequest'],
  [teamApplicationSchema, 'TeamApplicationRequest'],
  [withdrawApplicationSchema, 'WithdrawApplicationRequest'],
  [acceptApplicationSchema, 'AcceptApplicationRequest'],
]);

const ref = (name: string) => ({ $ref: '#/components/schemas/' + name });

const str: SchemaObject = { type: 'string' };

const bool: SchemaObject = { type: 'boolean' };

const num: SchemaObject = { type: 'integer', minimum: 0 };

const date: SchemaObject = { type: 'string', format: 'date-time' };

const object = (
  properties: NonNullable<SchemaObject['properties']>,
  required: string[] = [],
): SchemaObject => ({ type: 'object', properties, required });

const array = (items: SchemaObject | { $ref: string }): SchemaObject => ({
  type: 'array',
  items,
});

const confirm: SchemaObject = { type: 'boolean', enum: [true] };

const statuses = [
  'Pending',
  'Accepted',
  'Rejected',
  'Withdrawn',
  'Project Closed',
];

const applicationFields = {
  coverMessage: {
    type: 'string',
    minLength: 20,
    maxLength: 1500,
    example: 'I can build this project using NestJS and MongoDB.',
  } as SchemaObject,
  proposedBudget: object(
    {
      amount: { type: 'number', minimum: 0, exclusiveMinimum: true },
      currency: { type: 'string', enum: ['USD', 'EGP'] },
    },
    ['amount', 'currency'],
  ),
  estimatedDuration: projectFields.estimatedDuration,
};

export const applicationApiSchemas: Record<string, SchemaObject> = {
  IndividualApplicationRequest: object(applicationFields, ['coverMessage']),
  TeamApplicationRequest: object(
    {
      ...applicationFields,
      teamId: { type: 'string', format: 'uuid' },
      participantIds: {
        type: 'array',
        minItems: 2,
        maxItems: 10,
        uniqueItems: true,
        items: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' },
      },
    },
    ['coverMessage', 'teamId', 'participantIds'],
  ),
  WithdrawApplicationRequest: object(
    {
      confirm,
      reason: {
        type: 'string',
        maxLength: 300,
        description: 'Optional trimmed plain text; no URLs/HTML tags.',
      },
    },
    ['confirm'],
  ),
  AcceptApplicationRequest: object(
    {
      confirm,
      message: {
        type: 'string',
        maxLength: 500,
        description:
          'Optional first conversation message, never included in notification text.',
      },
    },
    ['confirm'],
  ),
  ApplicationParticipant: object(
    {
      id: str,
      fullName: str,
      headline: str,
      skills: array(str),
      yearsOfExperience: num,
      path: str,
      unavailable: bool,
    },
    ['fullName'],
  ),
  Application: object(
    {
      id: str,
      project: object({
        id: str,
        title: str,
        status: str,
        path: str,
        unavailable: bool,
      }),
      client: ref('ProjectClient'),
      type: { type: 'string', enum: ['Individual', 'Team'] },
      team: object({ id: str, name: str, path: str, unavailable: bool }),
      participants: array(ref('ApplicationParticipant')),
      ...applicationFields,
      status: { type: 'string', enum: statuses },
      createdAt: date,
      statusChangedAt: date,
      history: array(
        object(
          { status: { type: 'string', enum: statuses }, at: date, reason: str },
          ['status', 'at'],
        ),
      ),
      reason: str,
      isNew: bool,
      conversationId: str,
      actions: object({
        withdraw: bool,
        accept: bool,
        reject: { type: 'boolean', enum: [false] },
        rejectAvailableInStory: { type: 'string', enum: ['US46'] },
        openProject: bool,
        openConversation: bool,
      }),
    },
    [
      'id',
      'project',
      'client',
      'type',
      'participants',
      'coverMessage',
      'status',
      'createdAt',
      'statusChangedAt',
      'history',
      'isNew',
      'actions',
    ],
  ),
  ApplicationDetail: object({ application: ref('Application') }, [
    'application',
  ]),
  ApplicationSubmitted: object(
    {
      code: str,
      message: ref('BilingualMessage'),
      application: ref('Application'),
    },
    ['code', 'message', 'application'],
  ),
  ApplicationAction: object(
    {
      code: str,
      message: ref('BilingualMessage'),
      applicationId: str,
      projectId: str,
      conversationId: str,
    },
    ['code', 'message', 'applicationId'],
  ),
  ApplicationsList: object(
    {
      items: array(ref('Application')),
      counts: object(
        Object.fromEntries(['All', ...statuses].map((v) => [v, num])),
      ),
      total: num,
      page: num,
      limit: { type: 'integer', enum: [10] },
      filters: object({ status: str, type: str, sort: str, page: num }),
      counters: object({
        individual: object({
          pending: num,
          limit: { type: 'integer', enum: [5] },
        }),
        teams: array(
          object({
            teamId: str,
            name: str,
            pending: num,
            limit: { type: 'integer', enum: [3] },
          }),
        ),
      }),
      message: ref('BilingualMessage'),
    },
    ['items', 'counts', 'total', 'page', 'limit', 'filters', 'counters'],
  ),
  ApplicationEligibility: object(
    {
      project: object({ id: str, title: str }),
      individual: object({
        canApply: bool,
        pending: num,
        pendingLimit: num,
        runningProjects: num,
        runningLimit: num,
        blockedCode: str,
      }),
      teams: array(
        object({
          id: str,
          name: str,
          pending: num,
          pendingLimit: num,
          canApply: bool,
          blockedCode: str,
          members: array(
            object({
              id: str,
              fullName: str,
              photoUrl: { type: 'string', nullable: true },
              runningProjects: num,
              available: bool,
              selected: bool,
            }),
          ),
        }),
      ),
      defaultTeamId: { type: 'string', nullable: true },
    },
    ['project', 'individual', 'teams', 'defaultTeamId'],
  ),
  ConversationFoundation: object(
    {
      conversation: object({
        id: str,
        projectId: str,
        applicationId: str,
        createdAt: date,
        readOnly: bool,
        firstMessage: object({ senderId: str, text: str, createdAt: date }),
      }),
      messagingAvailable: { type: 'boolean', enum: [false] },
    },
    ['conversation', 'messagingAvailable'],
  ),
};

export const applicationResponses: Record<string, [number, string]> = {
  Applications_eligibility: [200, 'ApplicationEligibility'],
  Applications_individual: [201, 'ApplicationSubmitted'],
  Applications_team: [201, 'ApplicationSubmitted'],
  Applications_mine: [200, 'ApplicationsList'],
  Applications_projectList: [200, 'ApplicationsList'],
  Applications_get: [200, 'ApplicationDetail'],
  Applications_withdraw: [200, 'ApplicationAction'],
  Applications_accept: [200, 'ApplicationAction'],
  Applications_conversation: [200, 'ConversationFoundation'],
};
