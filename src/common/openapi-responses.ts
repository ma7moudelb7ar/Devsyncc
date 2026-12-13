import type { OpenAPIObject } from '@nestjs/swagger';
import { schemaRef } from './api.openapi.js';
export function applyResponseContracts(
  document: OpenAPIObject,
  contracts: Record<string, [number, string]>,
) {
  for (const path of Object.values(document.paths))
    for (const verb of ['get', 'post', 'put', 'patch', 'delete'] as const) {
      const operation = path[verb];
      if (!operation) continue;
      const contract = contracts[operation.operationId ?? ''];
      if (!contract) continue;
      const [status, name] = contract;
      operation.responses ??= {};
      operation.responses[status] = {
        description: 'Successful response',
        content: { 'application/json': { schema: schemaRef(name) } },
      };
      for (const error of [400, 401, 403, 404, 409, 410, 429, 503])
        operation.responses[error] = {
          description:
            error === 409
              ? 'Concurrent change, capacity, duplicate invitation or domain conflict. See bilingual code/message.'
              : 'Bilingual error with code, message and optional field errors.',
          content: { 'application/json': { schema: schemaRef('ApiError') } },
        };
    }
}
