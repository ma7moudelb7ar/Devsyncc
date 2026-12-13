import type { ModuleDocumentation } from '../common/openapi-documentation.js';
import {
  applicationApiSchemas as activitySchemas,
  applicationRequestNames as activityRequestNames,
  applicationResponses as activityResponses,
} from './activity.openapi.js';

export const activityDocumentation: ModuleDocumentation = {
  schemas: { ...activitySchemas },
  requestNames: new Map(activityRequestNames),
  responses: { ...activityResponses },
  tags: [],
};
