import type { ModuleDocumentation } from '../common/openapi-documentation.js';
import { augmentMatchingSecurityDocs as managementAugment } from './management.openapi.js';

export const matchingDocumentation: ModuleDocumentation = {
  augment(document) {
    managementAugment(document);
  },
  tags: [
    {
      name: 'Matching and recommendations',
      description:
        'US66–US70 — Ranked matches, weights, project/member recommendations and private feedback',
      order: 25,
    },
  ],
};
