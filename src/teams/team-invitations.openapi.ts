import type { SchemaObject } from '@nestjs/swagger';
import {
  saveTeamSchema,
  inviteSchema,
  respondSchema,
  invitationPreferencesSchema,
} from './team.schemas.js';

export const collaborationRequestNames = new Map<unknown, string>([
  [saveTeamSchema, 'SaveTeamRequest'],
  [inviteSchema, 'TeamInvitationRequest'],
  [respondSchema, 'RespondInvitationRequest'],
  [invitationPreferencesSchema, 'TeamInvitationPreferences'],
]);

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const str = (maxLength?: number): SchemaObject => ({
  type: 'string',
  ...(maxLength ? { maxLength } : {}),
});

const array = (
  items: SchemaObject | { $ref: string },
  maxItems?: number,
): SchemaObject => ({
  type: 'array',
  items,
  ...(maxItems ? { maxItems } : {}),
});

const object = (
  properties: SchemaObject['properties'],
  required: string[] = [],
): SchemaObject => ({ type: 'object', properties, required });

const date: SchemaObject = { type: 'string', format: 'date-time' };

const bool: SchemaObject = { type: 'boolean' };

const file: SchemaObject = {
  type: 'string',
  format: 'binary',
  description: 'JPEG/PNG/WebP, maximum 2 MiB; decoded and re-encoded as WebP.',
};

export const collaborationApiSchemas: Record<string, SchemaObject> = {
  SaveTeamRequest: object(
    {
      name: { ...str(60), minLength: 3, example: 'DevSync Builders' },
      description: str(1000),
      logo: file,
      removeLogo: { ...bool, default: false },
      appearInRecommendations: {
        ...bool,
        description: 'Defaults true on create, omitted retains value on edit.',
      },
    },
    ['name'],
  ),
  TeamInvitationRequest: object(
    {
      developerId: {
        ...str(),
        pattern: '^[a-fA-F0-9]{24}$',
        example: '507f1f77bcf86cd799439011',
      },
      message: str(300),
    },
    ['developerId'],
  ),
  RespondInvitationRequest: object(
    {
      response: {
        type: 'string',
        enum: ['Accept', 'Decline'],
        example: 'Accept',
      },
    },
    ['response'],
  ),
  TeamInvitationPreferences: object(
    { teamInvitationEmails: { ...bool, default: true } },
    ['teamInvitationEmails'],
  ),
  Team: object(
    {
      id: str(),
      name: str(60),
      description: str(1000),
      logo: ref('ProfileImage'),
      leaderId: str(),
      memberIds: array(str(), 10),
      memberCount: { type: 'integer', minimum: 1, maximum: 10 },
      memberLimit: { type: 'integer', enum: [10] },
      status: { type: 'string', enum: ['Active', 'Inactive'] },
      skills: array(str()),
      appearInRecommendations: bool,
      eligibleForRecommendations: bool,
      eligibleForProjects: bool,
      path: str(),
      createdAt: date,
      updatedAt: date,
    },
    [
      'id',
      'name',
      'leaderId',
      'memberIds',
      'memberCount',
      'status',
      'skills',
      'appearInRecommendations',
    ],
  ),
  TeamResponse: object({ team: ref('Team') }, ['team']),
  TeamSavedResponse: object(
    {
      code: str(),
      message: ref('BilingualMessage'),
      team: ref('Team'),
      cleanupPending: bool,
    },
    ['code', 'message', 'team'],
  ),
  MyTeamsResponse: object(
    {
      teams: array({
        allOf: [
          ref('Team'),
          object({ myTeamRole: { type: 'string', enum: ['Lead', 'Member'] } }),
        ],
      }),
      ledCount: { type: 'integer' },
      leadLimit: { type: 'integer', enum: [3] },
    },
    ['teams', 'ledCount', 'leadLimit'],
  ),
  TeamInvitation: object(
    {
      id: str(),
      teamId: str(),
      recipientId: str(),
      senderId: str(),
      message: str(300),
      status: {
        type: 'string',
        enum: ['Pending', 'Accepted', 'Declined', 'Expired'],
      },
      createdAt: date,
      expiresAt: date,
      respondedAt: date,
    },
    [
      'id',
      'teamId',
      'recipientId',
      'senderId',
      'message',
      'status',
      'createdAt',
      'expiresAt',
    ],
  ),
  TeamInvitationSentResponse: object(
    {
      code: str(),
      message: ref('BilingualMessage'),
      invitation: ref('TeamInvitation'),
    },
    ['code', 'message', 'invitation'],
  ),
  TeamInvitationsResponse: object(
    {
      invitations: array(ref('TeamInvitation')),
      pendingCount: { type: 'integer' },
      pendingLimit: { type: 'integer', enum: [10] },
    },
    ['invitations'],
  ),
  TeamInvitationDetailResponse: object(
    {
      invitation: ref('TeamInvitation'),
      team: ref('Team'),
      leader: object({ id: str(), fullName: str() }),
      canRespond: bool,
      path: str(),
    },
    ['invitation', 'team', 'canRespond', 'path'],
  ),
  TeamInvitationRespondedResponse: object(
    {
      code: str(),
      message: ref('BilingualMessage'),
      invitation: ref('TeamInvitation'),
      team: ref('Team'),
    },
    ['code', 'message', 'invitation', 'team'],
  ),
  InviteCandidatesResponse: object(
    {
      developers: array(
        object({
          id: str(),
          fullName: str(),
          headline: str(),
          photo: ref('ProfileImage'),
        }),
        20,
      ),
    },
    ['developers'],
  ),
  TeamNotificationsResponse: object(
    {
      notifications: array(
        object({
          id: str(),
          teamId: str(),
          invitationId: str(),
          kind: {
            type: 'string',
            enum: [
              'invited',
              'accepted',
              'declined',
              'member-removed',
              'member-left',
              'leadership-transferred',
              'team-disbanded',
            ],
          },
          message: ref('BilingualMessage'),
          createdAt: date,
          readAt: date,
          path: str(),
        }),
        100,
      ),
    },
    ['notifications'],
  ),
  NotificationReadResponse: object({ read: bool }, ['read']),
};

export const collaborationResponses: Record<string, [number, string]> = {
  Teams_mine: [200, 'MyTeamsResponse'],
  Teams_create: [201, 'TeamSavedResponse'],
  Teams_team: [200, 'TeamResponse'],
  Teams_edit: [200, 'TeamSavedResponse'],
  Teams_search: [200, 'InviteCandidatesResponse'],
  Teams_invite: [201, 'TeamInvitationSentResponse'],
  Teams_history: [200, 'TeamInvitationsResponse'],
  Teams_pending: [200, 'TeamInvitationsResponse'],
  Teams_detail: [200, 'TeamInvitationDetailResponse'],
  Teams_respond: [200, 'TeamInvitationRespondedResponse'],
  Teams_notifications: [200, 'TeamNotificationsResponse'],
  Teams_read: [200, 'NotificationReadResponse'],
  Teams_preferences: [200, 'TeamInvitationPreferences'],
  Teams_savePreferences: [200, 'TeamInvitationPreferences'],
};
