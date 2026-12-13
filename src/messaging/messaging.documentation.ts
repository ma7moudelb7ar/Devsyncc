import type { ModuleDocumentation } from '../common/openapi-documentation.js';
import {
  messagingApiSchemas as messagingSchemas,
  messagingRequestNames,
  augmentMessagingDocs as messagingAugment,
} from './messaging.openapi.js';

export const messagingDocumentation: ModuleDocumentation = {
  schemas: { ...messagingSchemas },
  requestNames: new Map(messagingRequestNames),
  augment(document) {
    messagingAugment(document);
  },
  tags: [],
};
