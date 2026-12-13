import type { ModuleDocumentation } from '../common/openapi-documentation.js';
import {
  collaborationApiSchemas as teamInvitationsSchemas,
  collaborationRequestNames as teamInvitationsRequestNames,
  collaborationResponses as teamInvitationsResponses,
} from './team-invitations.openapi.js';
import {
  lifecycleApiSchemas as teamLifecycleSchemas,
  lifecycleRequestNames as teamLifecycleRequestNames,
  lifecycleResponses as teamLifecycleResponses,
} from './team-lifecycle.openapi.js';
import { augmentRoutes } from './routes.openapi.js';

export const teamsDocumentation: ModuleDocumentation = {
  schemas: { ...teamInvitationsSchemas, ...teamLifecycleSchemas },
  requestNames: new Map([
    ...teamInvitationsRequestNames,
    ...teamLifecycleRequestNames,
  ]),
  responses: { ...teamInvitationsResponses, ...teamLifecycleResponses },
  augment(document) {
    augmentRoutes(document);
  },
  tags: [
    {
      name: 'Teams',
      description:
        'Team creation, Lead edits, invitations, responses and notifications',
      order: 9,
    },
    {
      name: 'Team membership and portfolio',
      description:
        'Remove/leave/transfer/disband and team portfolio management',
      order: 10,
    },
    {
      name: 'Team public profile',
      description: 'Public team profile and portfolio details',
      order: 11,
    },
  ],
};
