import { randomUUID } from 'node:crypto';
import type {
  Team,
  TeamEvent,
  MembershipEventKind,
  PendingTeamDomainEvent,
} from './team.schema.js';
import type { IdentityUser } from '../users/user.schema.js';
export function membershipEvents(
  kind: MembershipEventKind,
  team: Team,
  actor: IdentityUser,
  subject?: { id: string; fullName: string },
): TeamEvent[] {
  const operation = randomUUID();
  const recipients =
    kind === 'member-left'
      ? team.members.filter((id) => id !== actor.id)
      : team.members;
  return recipients.map((id) => {
    const personal = kind === 'member-removed' && id === subject?.id;
    const message =
      kind === 'team-disbanded'
        ? {
            en: `${team.name} was disbanded by the Team Lead`,
            ar: `قام قائد الفريق بفك فريق ${team.name}`,
          }
        : kind === 'leadership-transferred'
          ? id === subject?.id
            ? {
                en: `You are now the Team Lead of ${team.name}`,
                ar: `أصبحت قائد فريق ${team.name}`,
              }
            : {
                en: `${subject?.fullName} is now the Team Lead of ${team.name}`,
                ar: `أصبح ${subject?.fullName} قائد فريق ${team.name}`,
              }
          : kind === 'member-left'
            ? {
                en: `${actor.fullName} left ${team.name}`,
                ar: `غادر ${actor.fullName} فريق ${team.name}`,
              }
            : personal
              ? {
                  en: `You were removed from ${team.name}`,
                  ar: `تمت إزالتك من فريق ${team.name}`,
                }
              : {
                  en: `${subject?.fullName} was removed from ${team.name}`,
                  ar: `تمت إزالة ${subject?.fullName} من فريق ${team.name}`,
                };
    const mailKind =
      kind === 'team-disbanded'
        ? 'disbanded'
        : kind === 'leadership-transferred' && id === subject?.id
          ? 'leadership'
          : personal
            ? 'removed'
            : undefined;
    return {
      id: `${operation}:${id}`,
      recipientId: id,
      actorId: actor.id,
      kind,
      message,
      teamName: team.name,
      actorName: actor.fullName,
      mailKind,
      createdAt: new Date(),
      leaseUntil: new Date(0),
      attempts: 0,
    };
  });
}
export function domainEvent(
  teamId: string,
  actorId: string,
  kind: PendingTeamDomainEvent['kind'],
  memberId?: string,
  memberIds?: string[],
): PendingTeamDomainEvent {
  return {
    _id: randomUUID(),
    teamId,
    actorId,
    kind,
    memberId,
    memberIds,
    createdAt: new Date(),
  };
}
