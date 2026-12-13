import type { Db, ClientSession } from 'mongodb';
import { governanceError } from '../governance/governance.service.js';
export async function assertMatchAttribution(
  db: Db,
  actorId: string,
  exposureId: string | undefined,
  scope: string,
  targetId: string,
  targetType: string,
  session?: ClientSession,
) {
  if (!exposureId) return;
  const row = await db.collection('matchexposures').findOne(
    {
      _id: exposureId as never,
      actorId,
      scope,
      targetId,
      targetType,
      expiresAt: { $gt: new Date() },
    },
    { session },
  );
  if (!row)
    throw governanceError(
      400,
      'MATCH_ATTRIBUTION_INVALID',
      'Matching source does not belong to this action',
      'مصدر الترشيح لا يطابق هذا الإجراء',
    );
}
