import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { type Connection, Types } from 'mongoose';
import { createHash } from 'node:crypto';
import type { IdentityUser } from '../users/user.schema.js';
import { NotificationPreferencesService } from './notification-preferences.service.js';
import { governanceError } from '../governance/governance.service.js';
import { S3Service } from '../storage/s3.service.js';
@Injectable()
export class ProfileViewsService {
  constructor(
    @InjectConnection() private connection: Connection,
    @Inject(NotificationPreferencesService)
    private preferences: NotificationPreferencesService,
    @Inject(S3Service) private s3: S3Service,
  ) {}
  async onModuleInit() {
    await this.connection
      .db!.collection('profileviewdedup')
      .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.connection
      .db!.collection('profileviewdays')
      .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  }
  async record(
    kind: 'Developer' | 'Team',
    targetId: string,
    viewer?: IdentityUser,
  ) {
    if (
      !viewer ||
      viewer.accountType !== 'User' ||
      viewer.role !== 'Client' ||
      viewer.status !== 'Active' ||
      viewer.id === targetId
    )
      return;
    const db = this.connection.db!;
    const target =
      kind === 'Developer'
        ? await db.collection('users').findOne({
            _id: new Types.ObjectId(targetId),
            status: 'Active',
            role: 'Developer',
            profileComplete: true,
          })
        : await db.collection('teams').findOne({
            _id: targetId as never,
            live: true,
            status: 'Active',
            members: { $ne: viewer.id },
          });
    if (!target) return;
    const ownerId = kind === 'Developer' ? targetId : String(target.leaderId);
    if (
      !(await db
        .collection('users')
        .findOne({ _id: new Types.ObjectId(ownerId), status: 'Active' }))
    )
      return;
    const pref = await this.preferences.get(ownerId);
    if (!pref.profileViews) return;
    const relationship = {
      ownerId: viewer.id,
      status: { $in: ['Pending', 'Accepted'] },
      ...(kind === 'Developer'
        ? { $or: [{ developerId: targetId }, { participantIds: targetId }] }
        : { teamId: targetId }),
    };
    if (
      (await db.collection('applications').findOne(relationship)) ||
      (await db.collection('projectdirectinvitations').findOne({
        ownerId: viewer.id,
        status: { $in: ['Pending', 'Accepted'] },
        targetId,
      }))
    )
      return;
    const now = new Date();
    const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: pref.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
    const dedupId = createHash('sha256')
        .update(`${viewer.id}:${kind}:${targetId}`)
        .digest('hex'),
      dayId = `${kind}:${targetId}:${day}`;
    try {
      await this.connection.transaction(async (session) => {
        // Serialize preference changes, repeated views and five-view conversion.
        const owner = await db.collection('users').findOneAndUpdate(
          {
            _id: new Types.ObjectId(ownerId),
            status: 'Active',
            'notificationSettings.profileViews': { $ne: false },
          },
          { $inc: { profileRevision: 1 } },
          { session },
        );
        if (!owner) return;
        const prior = await db
          .collection('profileviewdedup')
          .findOne({ _id: dedupId as never }, { session });
        if (prior?.expiresAt > now) return;
        await db
          .collection('profileviewdedup')
          .updateOne(
            { _id: dedupId as never },
            { $set: { expiresAt: new Date(+now + 7 * 86400000) } },
            { upsert: true, session },
          );
        const current = await db
          .collection('profileviewdays')
          .findOne({ _id: dayId as never }, { session });
        const viewers = [
          ...(current?.viewers ?? []).filter(
            (v: { id: string }) => v.id !== viewer.id,
          ),
          { id: viewer.id },
        ].slice(-20);
        const viewerCount =
          (current?.viewerCount ?? current?.viewers?.length ?? 0) + 1;
        const expiresAt = current?.expiresAt ?? new Date(+now + 30 * 86400000);
        await db.collection('profileviewdays').updateOne(
          { _id: dayId as never },
          {
            $set: {
              ownerId,
              targetId,
              kind,
              day,
              viewers,
              viewerCount,
              expiresAt,
            },
          },
          { upsert: true, session },
        );
        const prefix = `profile-view:${dayId}:`,
          summary = viewerCount >= 5;
        if (summary)
          await db.collection('activitynotifications').deleteMany(
            {
              userId: ownerId,
              kind: 'profile-view',
              profileViewDayId: dayId,
            },
            { session },
          );
        const message = summary
          ? {
              en: `${viewerCount} Clients viewed your profile today`,
              ar: `زار ملفك اليوم ${viewerCount} عملاء`,
            }
          : {
              en: `${viewer.fullName} viewed your profile`,
              ar: `زار ${viewer.fullName} ملفك الشخصي`,
            };
        await db.collection('activitynotifications').updateOne(
          { _id: `${prefix}${summary ? 'summary' : viewer.id}` as never },
          {
            $set: {
              userId: ownerId,
              kind: summary ? 'profile-view-summary' : 'profile-view',
              message,
              link: `/profile-views/${encodeURIComponent(dayId)}`,
              profileViewDayId: dayId,
              createdAt: new Date(`${day}T00:00:00Z`),
              expiresAt,
            },
            ...(summary ? { $unset: { readAt: '' } } : {}),
          },
          { upsert: true, session },
        );
      });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
    }
  }
  async detail(userId: string, id: string) {
    const db = this.connection.db!;
    const row = await db.collection('profileviewdays').findOne({
      _id: id as never,
      ownerId: userId,
      expiresAt: { $gt: new Date() },
    });
    if (!row)
      throw governanceError(
        404,
        'PROFILE_VIEWS_UNAVAILABLE',
        'Profile views unavailable',
        'زيارات الملف غير متاحة',
      );
    const ids = (row.viewers as { id: string }[])
      .slice(-20)
      .reverse()
      .map((v) => v.id);
    const clients = await db
      .collection('users')
      .find(
        {
          _id: { $in: ids.map((id) => new Types.ObjectId(id)) },
          status: 'Active',
          role: 'Client',
        },
        { projection: { fullName: 1, 'clientProfile.photo.key': 1 } },
      )
      .toArray();
    return {
      day: row.day,
      count: row.viewerCount ?? row.viewers.length,
      clients: await Promise.all(
        ids.map(async (id) => {
          const client = clients.find((c) => String(c._id) === id);
          if (!client) return { unavailable: true };
          const catalog = await db
            .collection('projectcatalogs')
            .findOne(
              { _id: id as never },
              { projection: { 'projects.status': 1 } },
            );
          return {
            id,
            fullName: client.fullName,
            photoUrl: client.clientProfile?.photo?.key
              ? this.s3.getPublicUrl(client.clientProfile.photo.key)
              : null,
            path: `/clients/${id}/profile`,
            openProjectCount:
              catalog?.projects?.filter(
                (p: { status: string }) => p.status === 'Open',
              ).length ?? 0,
          };
        }),
      ),
    };
  }
}
