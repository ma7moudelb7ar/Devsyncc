import type { ModuleDocumentation } from '../common/openapi-documentation.js';
import {
  applicationApiSchemas as applicationSchemas,
  applicationRequestNames,
  applicationResponses,
} from './application.openapi.js';
import {
  messagingApiSchemas as applicationsSchemas,
  messagingRequestNames as applicationsRequestNames,
  augmentMessagingDocs as applicationsAugment,
} from './applications.openapi.js';
import { augmentRoutes } from './routes.openapi.js';

export const applicationsDocumentation: ModuleDocumentation = {
  schemas: { ...applicationSchemas, ...applicationsSchemas },
  requestNames: new Map([
    ...applicationRequestNames,
    ...applicationsRequestNames,
  ]),
  responses: { ...applicationResponses },
  augment(document) {
    augmentRoutes(document);
    applicationsAugment(document);
  },
  tags: [],
};
