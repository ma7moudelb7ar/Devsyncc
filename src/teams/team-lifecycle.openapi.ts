import { projectFields } from '../projects/project.openapi-fields.js';
import type { SchemaObject } from '@nestjs/swagger';
import {
  confirmTeamActionSchema,
  transferLeadershipSchema,
  disbandTeamSchema,
  membershipPreferencesSchema,
} from './team.schemas.js';
import { publishDraftSchema } from '../projects/project.schemas.js';

export const lifecycleRequestNames = new Map<unknown, string>([
  [confirmTeamActionSchema, 'ConfirmTeamActionRequest'],
  [transferLeadershipSchema, 'TransferLeadershipRequest'],
  [disbandTeamSchema, 'DisbandTeamRequest'],
  [membershipPreferencesSchema, 'TeamMembershipPreferences'],
  [publishDraftSchema, 'PublishDraftRequest'],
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
  ConfirmTeamActionRequest: object(
    { confirm: { type: 'boolean', enum: [true] } },
    ['confirm'],
  ),
  TransferLeadershipRequest: object(
    {
      confirm: { type: 'boolean', enum: [true] },
      memberId: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' },
    },
    ['confirm', 'memberId'],
  ),
  DisbandTeamRequest: object(
    {
      confirm: { type: 'boolean', enum: [true] },
      teamName: {
        type: 'string',
        minLength: 1,
        description: 'Exact current team name, ignoring letter case.',
      },
    },
    ['confirm', 'teamName'],
  ),
  TeamMembershipPreferences: object(
    { teamMembershipEmails: { type: 'boolean', default: true } },
    ['teamMembershipEmails'],
  ),
  PublishDraftRequest: object(
    {
      ...projectFields,
      confirm: { type: 'boolean', enum: [true] },
      expectedRevision: integer,
    },
    ['confirm', 'expectedRevision'],
  ),
  TeamActionResponse: object(
    {
      code: str(),
      message: ref('BilingualMessage'),
      teamId: str(),
      memberId: str(),
      memberCount: integer,
      status: { type: 'string', enum: ['Active', 'Inactive'] },
      nextAction: str(),
      cleanupPending: bool,
    },
    ['code', 'message', 'teamId'],
  ),
  LeadershipTransferredResponse: object(
    {
      code: str(),
      message: ref('BilingualMessage'),
      teamId: str(),
      leaderId: str(),
      previousLeadRole: { type: 'string', enum: ['Member'] },
    },
    ['code', 'message', 'teamId', 'leaderId'],
  ),
  TeamManagementEligibility: object({
    teamId: str(),
    memberCount: integer,
    canLeave: bool,
    canRemoveMembers: bool,
    canTransfer: bool,
    transferCandidates: {
      type: 'array',
      items: object({ id: str(), fullName: str(), canLead: bool }),
    },
    canDisband: bool,
    disbandBlockedByProject: bool,
    wouldBecomeInactiveOnDeparture: bool,
    message: ref('BilingualMessage'),
  }),
  PublicTeamMember: object(
    {
      id: str(),
      fullName: str(),
      headline: str(),
      photo: ref('ProfileImage'),
      isLead: bool,
      path: str(),
    },
    ['id', 'fullName', 'headline', 'isLead', 'path'],
  ),
  PublicTeamProfile: object(
    {
      team: object({
        id: str(),
        name: str(),
        status: { type: 'string', enum: ['Active', 'Inactive'] },
        memberCount: integer,
        about: str(),
        skills: { type: 'array', items: str() },
        members: array('PublicTeamMember'),
        portfolio: array('PortfolioItem'),
        portfolioMessage: ref('BilingualMessage'),
        logo: object({ url: { type: 'string', format: 'uri' } }),
        defaultLogo: bool,
        createdAt: date,
      }),
      actions: object(
        Object.fromEntries(
          [
            'inviteToProject',
            'editTeam',
            'inviteDeveloper',
            'addPortfolioItem',
            'leaveTeam',
            'report',
            'loginHint',
          ].map((name) => [name, bool]),
        ),
      ),
      robots: { type: 'string', enum: ['noindex, nofollow'] },
    },
    ['team', 'actions', 'robots'],
  ),
};

export const lifecycleResponses: Record<string, [number, string]> = {
  TeamLifecycle_eligibility: [200, 'TeamManagementEligibility'],
  TeamLifecycle_remove: [200, 'TeamActionResponse'],
  TeamLifecycle_leave: [200, 'TeamActionResponse'],
  TeamLifecycle_transfer: [200, 'LeadershipTransferredResponse'],
  TeamLifecycle_disband: [200, 'TeamActionResponse'],
  TeamLifecycle_list: [200, 'PortfolioListResponse'],
  TeamLifecycle_add: [201, 'PortfolioAddedResponse'],
  TeamLifecycle_item: [200, 'PortfolioItemResponse'],
  TeamLifecycle_edit: [200, 'PortfolioEditedResponse'],
  TeamLifecycle_deleteItem: [200, 'PortfolioDeletedResponse'],
  TeamLifecycle_preferences: [200, 'TeamMembershipPreferences'],
  TeamLifecycle_setPreferences: [200, 'TeamMembershipPreferences'],
  TeamPublic_profile: [200, 'PublicTeamProfile'],
  TeamPublic_item: [200, 'PortfolioItemResponse'],
};
