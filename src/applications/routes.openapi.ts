import type { OpenAPIObject } from '@nestjs/swagger';

export function augmentRoutes(document: OpenAPIObject) {
  for (const path of ['/applications/me', '/projects/{id}/applications']) {
    const operation = document.paths[path]?.get;
    if (!operation) continue;
    const existing = (operation.parameters ?? []).filter(
      (p) => 'in' in p && p.in === 'path',
    );
    operation.parameters = [
      ...existing,
      {
        name: 'status',
        in: 'query',
        schema: {
          type: 'string',
          enum: [
            'All',
            'Pending',
            'Accepted',
            'Rejected',
            'Withdrawn',
            'Project Closed',
          ],
          default: path.includes('projects') ? 'Pending' : 'All',
        },
      },
      {
        name: 'type',
        in: 'query',
        schema: {
          type: 'string',
          enum: ['All', 'Individual', 'Team'],
          default: 'All',
        },
      },
      {
        name: 'sort',
        in: 'query',
        schema: {
          type: 'string',
          enum: [
            'newest',
            'oldest',
            'status-changed',
            'lowest-budget',
            'highest-budget',
          ],
          default: 'newest',
        },
      },
      {
        name: 'page',
        in: 'query',
        schema: { type: 'integer', minimum: 1, default: 1 },
      },
    ];
  }
}
