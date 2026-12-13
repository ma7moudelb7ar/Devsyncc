import type { OpenAPIObject } from '@nestjs/swagger';
import { searchQueryProperties } from './search.openapi-fields.js';

export function augmentRoutes(document: OpenAPIObject) {
  const suggestions = document.paths['/search/suggestions']?.get;
  if (suggestions)
    suggestions.parameters = [
      {
        name: 'keyword',
        in: 'query',
        required: true,
        schema: { type: 'string', minLength: 2, maxLength: 100 },
      },
    ];
  if (document.paths['/search']?.get)
    document.paths['/search'].get.parameters = Object.entries(
      searchQueryProperties,
    ).map(([name, schema]) => ({ name, in: 'query', required: false, schema }));
}
