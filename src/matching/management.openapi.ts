import { z } from 'zod';
import type { OpenAPIObject, SchemaObject } from '@nestjs/swagger';
import {
  feedbackInput,
  feedbackRemove,
  matchingDefaults,
  missingInput,
  resetWeights,
  weightChange,
} from './matching.schemas.js';

export function augmentMatchingSecurityDocs(document: OpenAPIObject) {
  const routes: [string, 'post' | 'put', z.ZodType][] = [
    ['/projects/{id}/matching-weights', 'put', weightChange],
    ['/projects/{id}/matching-weights/reset', 'post', resetWeights],
    ['/teams/{id}/missing-skills/analyze', 'post', missingInput],
    ['/matching/feedback', 'post', feedbackInput],
    ['/matching/feedback/{id}/remove', 'post', feedbackRemove],
    [
      '/matching/signals',
      'post',
      z
        .object({
          exposureId: z.uuid(),
          action: z.enum(['Opened', 'ApplicationStarted']),
        })
        .strict(),
    ],
    ['/admin/matching/defaults', 'put', matchingDefaults],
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
  for (const path of [
    '/projects/{id}/matches',
    '/me/recommended-projects',
    '/matching/hidden',
  ]) {
    const operation = document.paths[path]?.get;
    if (!operation) continue;
    operation.parameters = [
      ...(operation.parameters ?? []),
      {
        name: 'page',
        in: 'query',
        schema: { type: 'integer', minimum: 1, default: 1 },
      },
      ...(path.endsWith('/matches')
        ? [
            {
              name: 'type',
              in: 'query' as const,
              schema: {
                type: 'string' as const,
                enum: ['All', 'Developers', 'Teams'],
                default: 'All',
              },
            },
          ]
        : path === '/matching/hidden'
          ? [
              {
                name: 'scope',
                in: 'query' as const,
                required: true,
                schema: { type: 'string' as const },
                description:
                  'project:UUID, user:USER_ID:projects, team:UUID:projects or team:UUID:members',
              },
            ]
          : [
              {
                name: 'teamId',
                in: 'query' as const,
                schema: { type: 'string' as const, format: 'uuid' },
              },
            ]),
    ];
  }
}
