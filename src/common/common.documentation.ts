import type { ModuleDocumentation } from '../common/openapi-documentation.js';
import { commonApiSchemas as apiSchemas } from './api.openapi.js';

export const commonDocumentation: ModuleDocumentation = {
  schemas: { ...apiSchemas },
  tags: [{ name: 'Health', description: 'Server availability', order: 0 }],
};
