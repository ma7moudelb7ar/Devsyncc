import type { ModuleDocumentation } from '../common/openapi-documentation.js';
import {
  messagingApiSchemas as notificationsSchemas,
  messagingRequestNames as notificationsRequestNames,
  augmentMessagingDocs as notificationsAugment,
} from './notifications.openapi.js';
import { augmentGovernanceDocs as notificationsRequestsAugment } from './notifications-requests.openapi.js';

export const notificationsDocumentation: ModuleDocumentation = {
  schemas: { ...notificationsSchemas },
  requestNames: new Map(notificationsRequestNames),
  augment(document) {
    notificationsAugment(document);
    notificationsRequestsAugment(document);
  },
  tags: [
    {
      name: 'Notification email',
      description:
        'US56 — Email notification unsubscribe confirmation and preferences links',
      order: 14,
    },
    {
      name: 'Notification preferences',
      description:
        'US56 / US59 — Notification preferences, email status and delivery tests',
      order: 15,
    },
    {
      name: 'Mobile push',
      description:
        'US57 — Mobile push device registration and foreground presence',
      order: 16,
    },
    {
      name: 'Profile view notifications',
      description: 'US58 — Private profile view notifications',
      order: 17,
    },
  ],
};
