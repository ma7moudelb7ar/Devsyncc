import type { ModuleDocumentation } from '../common/openapi-documentation.js';
import {
  projectSearchApiSchemas as catalogSchemas,
  projectSearchRequestNames as catalogRequestNames,
  projectSearchResponses as catalogResponses,
} from './catalog.openapi.js';

export const skillsDocumentation: ModuleDocumentation = {
  schemas: { ...catalogSchemas },
  requestNames: new Map(catalogRequestNames),
  responses: { ...catalogResponses },
  tags: [
    {
      name: 'Profile reference data',
      description: 'Active skills and countries',
      order: 7,
    },
  ],
};
