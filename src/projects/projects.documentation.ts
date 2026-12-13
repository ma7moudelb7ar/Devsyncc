import type { ModuleDocumentation } from '../common/openapi-documentation.js';
import {
  lifecycleApiSchemas as projectSchemas,
  lifecycleRequestNames as projectRequestNames,
  lifecycleResponses as projectResponses,
} from './project.openapi.js';
import {
  projectSearchApiSchemas as projectFilesSchemas,
  projectSearchRequestNames as projectFilesRequestNames,
  projectSearchResponses as projectFilesResponses,
} from './project-files.openapi.js';
import { augmentRoutes } from './routes.openapi.js';

export const projectsDocumentation: ModuleDocumentation = {
  schemas: { ...projectSchemas, ...projectFilesSchemas },
  requestNames: new Map([...projectRequestNames, ...projectFilesRequestNames]),
  responses: { ...projectResponses, ...projectFilesResponses },
  augment(document) {
    augmentRoutes(document);
  },
  tags: [
    {
      name: 'Projects',
      description: 'Private Client drafts and atomic project publication',
      order: 12,
    },
  ],
};
