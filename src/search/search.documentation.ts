import type { ModuleDocumentation } from '../common/openapi-documentation.js';
import {
  projectSearchApiSchemas as directorySchemas,
  projectSearchRequestNames as directoryRequestNames,
  projectSearchResponses as directoryResponses,
} from './directory.openapi.js';
import {
  applicationApiSchemas as savedSearchSchemas,
  applicationRequestNames as savedSearchRequestNames,
  applicationResponses as savedSearchResponses,
} from './saved-search.openapi.js';
import { augmentRoutes } from './routes.openapi.js';

export const searchDocumentation: ModuleDocumentation = {
  schemas: { ...directorySchemas, ...savedSearchSchemas },
  requestNames: new Map([...directoryRequestNames, ...savedSearchRequestNames]),
  responses: { ...directoryResponses, ...savedSearchResponses },
  augment(document) {
    augmentRoutes(document);
  },
  tags: [
    {
      name: 'Search',
      description:
        'Public directory search, filters and deterministic sorting US35-US37',
      order: 13,
    },
  ],
};
