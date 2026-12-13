import type { OpenAPIObject, DocumentBuilder } from '@nestjs/swagger';
import { applyResponseContracts } from '../common/openapi-responses.js';
import { commonDocumentation } from '../common/common.documentation.js';
import { authDocumentation } from '../auth/auth.documentation.js';
import { profilesDocumentation } from '../profiles/profiles.documentation.js';
import { teamsDocumentation } from '../teams/teams.documentation.js';
import { projectsDocumentation } from '../projects/projects.documentation.js';
import { skillsDocumentation } from '../skills/skills.documentation.js';
import { searchDocumentation } from '../search/search.documentation.js';
import { applicationsDocumentation } from '../applications/applications.documentation.js';
import { activityDocumentation } from '../activity/activity.documentation.js';
import { invitationsDocumentation } from '../invitations/invitations.documentation.js';
import { messagingDocumentation } from '../messaging/messaging.documentation.js';
import { notificationsDocumentation } from '../notifications/notifications.documentation.js';
import { governanceDocumentation } from '../governance/governance.documentation.js';
import { matchingDocumentation } from '../matching/matching.documentation.js';
import { authSecurityDocumentation } from '../auth/security/security.documentation.js';

export const moduleDocuments = [
  commonDocumentation,
  authDocumentation,
  profilesDocumentation,
  teamsDocumentation,
  projectsDocumentation,
  skillsDocumentation,
  searchDocumentation,
  applicationsDocumentation,
  activityDocumentation,
  invitationsDocumentation,
  messagingDocumentation,
  notificationsDocumentation,
  governanceDocumentation,
  matchingDocumentation,
  authSecurityDocumentation,
];
export const moduleRequestNames = new Map(
  moduleDocuments.flatMap((module) => [...(module.requestNames ?? [])]),
);

export function addModuleTags(builder: DocumentBuilder) {
  const tags = moduleDocuments
    .flatMap((module) => module.tags)
    .sort((a, b) => a.order - b.order);
  for (const tag of tags) builder.addTag(tag.name, tag.description);
  return builder;
}

export function applyModuleDocuments(document: OpenAPIObject) {
  document.components ??= {};
  document.components.schemas = {
    ...document.components.schemas,
    ...Object.assign({}, ...moduleDocuments.map((module) => module.schemas)),
  };
  applyResponseContracts(
    document,
    Object.assign({}, ...moduleDocuments.map((module) => module.responses)),
  );
  for (const module of moduleDocuments) module.augment?.(document);
}
