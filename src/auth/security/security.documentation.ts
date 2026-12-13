import type { ModuleDocumentation } from '../../common/openapi-documentation.js';
import { augmentMatchingSecurityDocs as managementAugment } from './management.openapi.js';

export const authSecurityDocumentation: ModuleDocumentation = {
  augment(document) {
    managementAugment(document);
  },
  tags: [
    {
      name: 'Two-factor security',
      description:
        'US72 — QR enrollment, recovery codes and two-factor management',
      order: 27,
    },
  ],
};
