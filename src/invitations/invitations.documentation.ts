import type { ModuleDocumentation } from '../common/openapi-documentation.js';
import {
  messagingApiSchemas as invitationsSchemas,
  messagingRequestNames as invitationsRequestNames,
  augmentMessagingDocs as invitationsAugment,
} from './invitations.openapi.js';

export const invitationsDocumentation: ModuleDocumentation = {
  schemas: { ...invitationsSchemas },
  requestNames: new Map(invitationsRequestNames),
  augment(document) {
    invitationsAugment(document);
  },
  tags: [],
};
