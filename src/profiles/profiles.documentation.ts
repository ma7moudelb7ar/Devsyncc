import type { ModuleDocumentation } from '../common/openapi-documentation.js';
import {
  profileApiSchemas as profileSchemas,
  profileRequestNames,
} from './profile.openapi.js';
import {
  collaborationApiSchemas as clientPortfolioSchemas,
  collaborationRequestNames as clientPortfolioRequestNames,
  collaborationResponses as clientPortfolioResponses,
} from './client-portfolio.openapi.js';
import { augmentRoutes } from './routes.openapi.js';

export const profilesDocumentation: ModuleDocumentation = {
  schemas: { ...profileSchemas, ...clientPortfolioSchemas },
  requestNames: new Map([
    ...profileRequestNames,
    ...clientPortfolioRequestNames,
  ]),
  responses: { ...clientPortfolioResponses },
  augment(document) {
    augmentRoutes(document);
  },
  tags: [
    {
      name: 'Developer profiles',
      description: 'Developer profile, availability and portfolio US10–16',
      order: 6,
    },
    {
      name: 'Client profiles',
      description: 'Client profile editing and authenticated detail views',
      order: 8,
    },
  ],
};
