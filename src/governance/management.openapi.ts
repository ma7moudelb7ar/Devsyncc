import { z } from 'zod';
import type { OpenAPIObject, SchemaObject } from '@nestjs/swagger';
import { verificationSubmit } from './verification-requests.service.js';
import { verificationCancel } from './verification-requests.controller.js';

export function augmentMatchingSecurityDocs(document: OpenAPIObject) {
  const routes: [string, 'post' | 'put', z.ZodType][] = [
    ['/me/verification', 'post', verificationSubmit],
    ['/me/verification/{id}/cancel', 'post', verificationCancel],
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
