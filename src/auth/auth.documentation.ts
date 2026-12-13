import type { ModuleDocumentation } from '../common/openapi-documentation.js';
import {
  apiSchemas as authSchemas,
  requestSchemaNames as authRequestNames,
} from './auth.openapi.js';

export const authDocumentation: ModuleDocumentation = {
  schemas: { ...authSchemas },
  requestNames: new Map(authRequestNames),
  tags: [
    {
      name: 'Registration',
      description: 'Register and verify an email address',
      order: 1,
    },
    {
      name: 'Sessions',
      description: 'Login, refresh, logout, current user, and second factor',
      order: 2,
    },
    {
      name: 'Google',
      description: 'Google ID-token sign-in and registration completion',
      order: 3,
    },
    {
      name: 'Passwords',
      description: 'Forgot, reset, and change password',
      order: 4,
    },
    {
      name: 'Account',
      description: 'Resend verification and permanent account deletion',
      order: 5,
    },
  ],
};
