import { z } from 'zod';
import type { OpenAPIObject, SchemaObject } from '@nestjs/swagger';
import {
  factorChange,
  factorIdentity,
  setupFinish,
  setupVerify,
} from './two-factor-management.service.js';

export function augmentMatchingSecurityDocs(document: OpenAPIObject) {
  const routes: [string, 'post' | 'put', z.ZodType][] = [
    ['/me/security/two-factor/setup', 'post', factorIdentity],
    ['/me/security/two-factor/verify-setup', 'post', setupVerify],
    ['/me/security/two-factor/complete-setup', 'post', setupFinish],
    ['/me/security/two-factor/disable', 'post', factorChange],
    ['/me/security/two-factor/recovery-codes', 'post', factorChange],
  ];
  for (const [path, method, validator] of routes) {
    const operation = document.paths[path]?.[method];
    if (!operation) continue;
    const schema = z.toJSONSchema(validator, {
      io: 'input',
      unrepresentable: 'any',
    });
    delete schema.$schema;
    operation.requestBody = {
      required: true,
      content: {
        'application/json': { schema: schema as unknown as SchemaObject },
      },
    };
    for (const status of [400, 401, 403, 404, 409, 429, 503])
      operation.responses[status] = {
        description:
          'Bilingual validation, permission, state conflict, rate limit or unavailable dependency',
      };
  }
}
