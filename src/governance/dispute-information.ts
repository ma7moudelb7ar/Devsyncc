import type {
  ModerationCase,
  DisputeInformationRound,
  DisputeInformationRequest,
} from './moderation.schema.js';

/** Settling one round is pure; the caller commits its archive and SLA change atomically. */
export function completedInformationRound(
  row: ModerationCase,
  requests: DisputeInformationRequest[],
  now: Date,
): { round: DisputeInformationRound; dueAt: Date } | undefined {
  if (row.status !== 'Waiting For Information' || !requests.length) return;
  if (requests.some((request) => !request.reply && request.dueAt > now)) return;
  const requestedAt = new Date(
    Math.min(...requests.map((request) => +request.requestedAt)),
  );
  const deadline = new Date(
    Math.max(...requests.map((request) => +request.dueAt)),
  );
  const closedAt = new Date(
    Math.max(
      ...requests.map((request) =>
        request.reply
          ? Math.min(+(request.repliedAt ?? now), +request.dueAt)
          : +request.dueAt,
      ),
    ),
  );
  return {
    round: {
      id: row.informationRoundId ?? `legacy:${row._id}:${+requestedAt}`,
      adminId: row.informationRequestedBy ?? row.adminId,
      requestedAt,
      dueAt: deadline,
      closedAt,
      outcome: requests.every((request) => request.reply)
        ? 'Answered'
        : 'Expired',
      requests: structuredClone(requests),
    },
    dueAt: new Date(+row.dueAt + Math.max(0, +closedAt - +requestedAt)),
  };
}
