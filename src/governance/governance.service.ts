import { HttpException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Model, Types, type ClientSession, type Connection } from 'mongoose';
import { SETTING_LABELS } from './setting-labels.js';
import { normalizeSearch } from '../search/search-normalization.js';
import { randomUUID } from 'node:crypto';
import {
  AUDIT_MODEL,
  SETTINGS_MODEL,
  SETTING_DEFINITIONS,
  defaultLimits,
  type AuditEntry,
  type SettingsState,
  type SettingKey,
  type BusinessLimits,
} from './governance.schemas.js';

export function governanceError(
  status: number,
  code: string,
  en: string,
  ar: string,
  details: Record<string, unknown> = {},
) {
  return new HttpException(
    { statusCode: status, code, message: { en, ar }, ...details },
    status,
  );
}
@Injectable()
export class GovernanceService {
  constructor(
    @InjectModel(SETTINGS_MODEL) readonly settings: Model<SettingsState>,
    @InjectModel(AUDIT_MODEL) readonly audit: Model<AuditEntry>,
    @InjectConnection() private connection: Connection,
  ) {}
  async state(session?: ClientSession) {
    // Seed outside transactions; the first concurrent request may initialize it.
    await this.settings.updateOne(
      { _id: 'platform' },
      {
        $setOnInsert: {
          version: 0,
          values: defaultLimits(),
          changes: {},
          fence: 0,
        },
      },
      { upsert: true },
    );
    return (await this.settings
      .findById('platform')
      .session(session ?? null)
      .lean()
      .exec())!;
  }
  async limits(session?: ClientSession): Promise<BusinessLimits> {
    const row = await this.state(session);
    return { ...defaultLimits(), ...row.values };
  }
  async fencedLimits(session: ClientSession) {
    const row = await this.settings
      .findOneAndUpdate(
        { _id: 'platform' },
        { $inc: { fence: 1 } },
        { session, returnDocument: 'after' },
      )
      .lean();
    if (!row)
      throw governanceError(
        503,
        'SETTINGS_INITIALIZING',
        'Settings are initializing; retry',
        'الإعدادات قيد التهيئة، أعد المحاولة',
      );
    return { ...defaultLimits(), ...row.values };
  }
  key(value: string): SettingKey {
    if (!Object.hasOwn(SETTING_DEFINITIONS, value))
      throw governanceError(
        404,
        'SETTING_NOT_FOUND',
        'Setting not found',
        'الإعداد غير موجود',
      );
    return value as SettingKey;
  }
  validate(key: SettingKey, value: number, values: BusinessLimits) {
    const definition = SETTING_DEFINITIONS[key];
    if (
      !Number.isInteger(value) ||
      value < definition.min ||
      value > definition.max
    )
      throw governanceError(
        400,
        'SETTING_RANGE',
        `Value must be between ${definition.min} and ${definition.max}`,
        `القيمة يجب أن تكون بين ${definition.min} و${definition.max}`,
      );
    const next = { ...values, [key]: value };
    if (
      next.teamMinActiveMembers > next.teamMaxMembers ||
      next.teamPendingApplications >
        next.teamsLed * next.individualPendingApplications
    )
      throw governanceError(
        400,
        'SETTING_DEPENDENCY',
        'The value conflicts with a related setting',
        'القيمة تتعارض مع إعداد مرتبط',
      );
    return next;
  }
  async list(search = '', group?: string) {
    const row = await this.state();
    const changes = Object.fromEntries(
      await Promise.all(
        Object.entries(row.changes).map(async ([key, change]) => [
          key,
          {
            ...change,
            adminName:
              change.adminName ?? (await this.adminName(change.adminId)),
          },
        ]),
      ),
    );
    const keyword = normalizeSearch(search);
    return {
      version: row.version,
      items: Object.entries(SETTING_DEFINITIONS)
        .filter(
          ([key, d]) =>
            (!group || d.group === group) &&
            (search.trim().length < 2 ||
              normalizeSearch(
                `${key} ${SETTING_LABELS[key as SettingKey].en} ${SETTING_LABELS[key as SettingKey].ar}`,
              ).includes(keyword)),
        )
        .map(([key, d]) => ({
          key,
          ...d,
          name: SETTING_LABELS[key as SettingKey],
          value: row.values[key as SettingKey] ?? d.default,
          changed: (row.values[key as SettingKey] ?? d.default) !== d.default,
          lastChange: changes[key],
          editable: true,
        })),
      commission: { value: 10, editable: false, applied: false },
    };
  }
  private async adminName(id: string, session?: ClientSession) {
    if (!Types.ObjectId.isValid(id)) return 'Unavailable administrator';
    const user = await this.connection
      .db!.collection('users')
      .findOne(
        { _id: new Types.ObjectId(id) },
        { projection: { fullName: 1 }, session },
      );
    return String(user?.fullName ?? 'Unavailable administrator');
  }
  async history(key: SettingKey) {
    const rows = await this.audit
      .find({ action: 'setting.changed', targetId: key })
      .sort({ at: -1, _id: 1 })
      .limit(100)
      .lean();
    return Promise.all(
      rows.map(async (row) => ({
        ...row,
        adminName: row.detail.adminName ?? (await this.adminName(row.actorId)),
      })),
    );
  }
  async impact(key: SettingKey, value: number, session?: ClientSession) {
    const values = await this.limits(session);
    this.validate(key, value, values);
    const db = this.connection.db!;
    let affected = 0;
    if (value < values[key]) {
      const queries: Partial<Record<SettingKey, () => Promise<number>>> = {
        teamMaxMembers: () =>
          db
            .collection('teams')
            .countDocuments(
              { live: true, $expr: { $gt: [{ $size: '$members' }, value] } },
              { session },
            ),
        teamsLed: async () =>
          (
            await db
              .collection('teams')
              .aggregate(
                [
                  { $match: { live: true } },
                  { $group: { _id: '$leaderId', count: { $sum: 1 } } },
                  { $match: { count: { $gt: value } } },
                ],
                { session },
              )
              .toArray()
          ).length,
        projectDrafts: () =>
          db.collection('projectcatalogs').countDocuments(
            {
              $expr: {
                $gt: [
                  {
                    $size: {
                      $filter: {
                        input: '$projects',
                        as: 'p',
                        cond: { $eq: ['$$p.status', 'Draft'] },
                      },
                    },
                  },
                  value,
                ],
              },
            },
            { session },
          ),
        freePostings: () =>
          db
            .collection('projectcatalogs')
            .countDocuments({ publishedCount: { $gt: value } }, { session }),
      };
      if (queries[key]) affected = await queries[key]!();
      else {
        const grouped = async (
          collection: string,
          match: Record<string, unknown>,
          by: string,
        ) =>
          (
            await db
              .collection(collection)
              .aggregate(
                [
                  { $match: match },
                  { $group: { _id: by, count: { $sum: 1 } } },
                  { $match: { count: { $gt: value } } },
                ],
                { session },
              )
              .toArray()
          ).length;
        if (key === 'savedSearches')
          affected = await grouped('savedsearches', {}, '$userId');
        else if (
          key === 'individualPendingApplications' ||
          key === 'teamPendingApplications'
        )
          affected = await grouped(
            'applications',
            {
              status: 'Pending',
              type:
                key === 'individualPendingApplications' ? 'Individual' : 'Team',
            },
            '$actorKey',
          );
        else if (key === 'projectPendingInvitations')
          affected = await grouped(
            'projectdirectinvitations',
            { status: 'Pending' },
            '$projectId',
          );
        else if (key === 'chatFiles')
          affected = await db.collection('chatmessages').countDocuments(
            {
              $expr: { $gt: [{ $size: { $ifNull: ['$files', []] } }, value] },
            },
            { session },
          );
        else if (key === 'chatFileMiB')
          affected = await db
            .collection('chatmessages')
            .countDocuments(
              { 'files.size': { $gt: value * 1048576 } },
              { session },
            );
        else if (key === 'projectFiles' || key === 'projectFileMiB')
          affected =
            (
              await db
                .collection('projectcatalogs')
                .aggregate(
                  [
                    { $unwind: '$projects' },
                    {
                      $match:
                        key === 'projectFiles'
                          ? {
                              $expr: {
                                $gt: [
                                  {
                                    $size: { $ifNull: ['$projects.files', []] },
                                  },
                                  value,
                                ],
                              },
                            }
                          : { 'projects.files.size': { $gt: value * 1048576 } },
                    },
                    { $count: 'count' },
                  ],
                  { session },
                )
                .toArray()
            )[0]?.count ?? 0;
        else if (key === 'notificationEmailsPerDay')
          affected = await db
            .collection('notificationemailquotas')
            .countDocuments(
              { count: { $gt: value }, expiresAt: { $gt: new Date() } },
              { session },
            );
        else if (key === 'reportsPerDay')
          affected = await db
            .collection('reportdailycounts')
            .countDocuments({ count: { $gt: value } }, { session });
        else if (key === 'developerRunningProjects')
          affected = (
            await db
              .collection('projectcatalogs')
              .aggregate(
                [
                  { $unwind: '$projects' },
                  { $match: { 'projects.status': 'In Progress' } },
                  {
                    $project: {
                      ids: {
                        $setUnion: [
                          {
                            $ifNull: ['$projects.historicalParticipantIds', []],
                          },
                          { $ifNull: ['$projects.activeParticipantIds', []] },
                          {
                            $cond: [
                              {
                                $ne: [
                                  {
                                    $ifNull: [
                                      '$projects.assignedDeveloperId',
                                      null,
                                    ],
                                  },
                                  null,
                                ],
                              },
                              ['$projects.assignedDeveloperId'],
                              [],
                            ],
                          },
                        ],
                      },
                    },
                  },
                  { $unwind: '$ids' },
                  { $group: { _id: '$ids', count: { $sum: 1 } } },
                  { $match: { count: { $gt: value } } },
                ],
                { session },
              )
              .toArray()
          ).length;
      }
    }
    return {
      lower: value < values[key],
      affected,
      existingDataPreserved: true,
    };
  }
  async record(
    actorId: string,
    action: string,
    targetId: string,
    detail: Record<string, unknown>,
    session?: ClientSession,
  ) {
    await this.audit.create(
      [
        {
          _id: randomUUID(),
          actorId,
          action,
          targetId,
          at: new Date(),
          detail,
        },
      ],
      { session },
    );
  }
  async change(
    actorId: string,
    key: SettingKey,
    input: { value: number; expectedVersion: number; reason: string },
  ) {
    await this.state();
    return this.connection.transaction(async (session) => {
      const row = (await this.settings
        .findById('platform')
        .session(session)
        .lean())!;
      if (row.version !== input.expectedVersion) {
        const latest = Object.values(row.changes).sort(
          (a, b) => (b.version ?? 0) - (a.version ?? 0) || +b.at - +a.at,
        )[0];
        throw governanceError(
          409,
          'SETTING_CHANGED',
          'Settings changed; reload before saving',
          'تم تغيير الإعدادات، أعد التحميل قبل الحفظ',
          {
            version: row.version,
            ...(latest
              ? {
                  changedBy: {
                    ...latest,
                    adminName:
                      latest.adminName ??
                      (await this.adminName(latest.adminId, session)),
                  },
                }
              : {}),
          },
        );
      }
      if (row.values[key] === input.value)
        throw governanceError(
          400,
          'SETTING_UNCHANGED',
          'The value is unchanged',
          'القيمة لم تتغير',
        );
      const next = this.validate(key, input.value, row.values);
      const effect = await this.impact(key, input.value, session);
      const at = new Date();
      const adminName = await this.adminName(actorId, session);
      const result = await this.settings.updateOne(
        { _id: 'platform', version: row.version },
        {
          $set: {
            values: next,
            [`changes.${key}`]: {
              at,
              adminId: actorId,
              adminName,
              version: row.version + 1,
            },
          },
          $inc: { version: 1 },
        },
        { session },
      );
      if (!result.modifiedCount)
        throw governanceError(
          409,
          'SETTING_CHANGED',
          'Settings changed; reload',
          'تم تغيير الإعدادات، أعد التحميل',
        );
      await this.record(
        actorId,
        'setting.changed',
        key,
        {
          oldValue: row.values[key],
          adminName,
          newValue: input.value,
          reason: input.reason,
          version: row.version + 1,
          effect,
        },
        session,
      );
      return { key, value: input.value, version: row.version + 1, effect };
    });
  }
}
