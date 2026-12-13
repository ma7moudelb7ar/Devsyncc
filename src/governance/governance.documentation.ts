import type { ModuleDocumentation } from '../common/openapi-documentation.js';
import { augmentGovernanceDocs as governanceRequestsAugment } from './governance-requests.openapi.js';
import { augmentMatchingSecurityDocs as managementAugment } from './management.openapi.js';

export const governanceDocumentation: ModuleDocumentation = {
  augment(document) {
    governanceRequestsAugment(document);
    managementAugment(document);
  },
  tags: [
    {
      name: 'Administration review',
      description:
        'US60 / US62 / US63 — Verification, report and dispute reviews',
      order: 18,
    },
    {
      name: 'Content reports',
      description: 'US61 — Submit reports and track their outcomes',
      order: 19,
    },
    {
      name: 'Project disputes',
      description:
        'US63 — Open disputes, information rounds and final decisions',
      order: 20,
    },
    {
      name: 'My administrative decisions',
      description:
        'US60 / US62 / US71 — Verification status and public moderation decisions',
      order: 21,
    },
    {
      name: 'Administration users',
      description: 'US64 — Suspend/reactivate users and inspect impact',
      order: 22,
    },
    {
      name: 'Runtime configuration',
      description: 'US65 — Current public business limits',
      order: 23,
    },
    {
      name: 'Administration settings',
      description: 'US65 — Versioned settings, previews and audit history',
      order: 24,
    },
    {
      name: 'Profile verification',
      description:
        'US71 — Upload professional proof, submit and cancel verification requests',
      order: 26,
    },
  ],
};
