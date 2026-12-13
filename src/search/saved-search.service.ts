import { GovernanceService } from '../governance/governance.service.js';
import { defaultLimits } from '../governance/governance.schemas.js';
import { Optional as OptionalLimit } from '@nestjs/common';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { Model, type ClientSession } from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  SAVED_SEARCH_MODEL,
  SEARCH_OBSERVATION_MODEL,
  type SavedSearch,
  type SearchObservation,
} from './saved-search.schema.js';
import {
  canonicalSearch,
  type SaveSearchInput,
} from './saved-search.schemas.js';
import { SearchService } from './search.service.js';
import { TransactionService } from '../activity/transaction.service.js';
import { ActivityService } from '../activity/activity.service.js';
import {
  USER_MODEL,
  UserStatus,
  type User,
  type IdentityUser,
} from '../users/user.schema.js';
import { AccountDeletionPolicy } from '../auth/account/account-deletion.policy.js';
import { apiError, messages } from '../common/api-messages.js';
@Injectable()
export class SavedSearchService {
  private logger = new Logger(SavedSearchService.name);
  private running?: Promise<void>;
  constructor(
    @InjectModel(SAVED_SEARCH_MODEL) readonly searches: Model<SavedSearch>,
    @InjectModel(SEARCH_OBSERVATION_MODEL)
    readonly observations: Model<SearchObservation>,
    @InjectModel(USER_MODEL) private users: Model<User>,
    @Inject(SearchService) private search: SearchService,
    @Inject(TransactionService) private transactions: TransactionService,
    @Inject(ActivityService) private activity: ActivityService,
    @Inject(ConfigService) private config: ConfigService,
    @Inject(AccountDeletionPolicy) private deletion: AccountDeletionPolicy,
    @OptionalLimit()
    @Inject(GovernanceService)
    private governance?: GovernanceService,
  ) {}
  private currentLimits = defaultLimits();
  private async limits() {
    return (this.currentLimits = this.governance
      ? await this.governance.limits()
      : defaultLimits());
  }

  onModuleInit() {
    this.activity.onNotified('saved-search-digest', async (task) => {
      await this.observations
        .updateMany(
          { searchId: task.searchId, pendingTaskId: task._id },
          { $set: { alerted: true }, $unset: { pendingTaskId: '' } },
        )
        .exec();
    });
    this.activity.validate('saved-search-digest', async (task) =>
      Boolean(
        await this.searches.exists({
          _id: task.searchId,
          userId: task.userId,
          alerts: true,
          generation: task.generation,
        }),
      ),
    );
    this.deletion.register({
      assertAllowed: async () => {},
      deleteOrAnonymize: async () => {},
      afterDeleted: async (user) => {
        const rows = await this.searches
          .find({ userId: user.id })
          .select('_id')
          .lean()
          .exec();
        await this.observations
          .deleteMany({ searchId: { $in: rows.map((v) => v._id) } })
          .exec();
        await this.searches.deleteMany({ userId: user.id }).exec();
        return true;
      },
    });
  }
  private assert(user: IdentityUser) {
    if (user.accountType !== 'User' || user.status !== UserStatus.Active)
      throw apiError(403, 'SESSION_INVALID');
  }
  private async touch(user: IdentityUser, session: ClientSession) {
    this.assert(user);
    const result = await this.users
      .updateOne(
        {
          _id: user.id,
          status: UserStatus.Active,
          accountType: 'User',
          $or: [
            { 'teamLease.until': { $exists: false } },
            { 'teamLease.until': { $lte: new Date() } },
          ],
        },
        { $inc: { profileRevision: 1 } },
        { session },
      )
      .exec();
    if (!result.modifiedCount) throw apiError(409, 'SAVED_SEARCH_FAILED');
  }
  private view(row: SavedSearch) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(row.query))
      if (value !== undefined && (!Array.isArray(value) || value.length))
        params.set(key, Array.isArray(value) ? value.join(',') : String(value));
    return {
      id: row._id,
      name: row.name,
      query: row.query,
      alerts: row.alerts,
      createdAt: row.createdAt,
      stateUrl: `/search?${params}`,
      openPath: `/saved-searches/${row._id}/open`,
    };
  }
  private async baseline(row: SavedSearch, session: ClientSession) {
    const ids =
      (await this.search.search(row.query, true, session)).matchingIds ?? [];
    for (let i = 0; i < ids.length; i += 500)
      await this.observations.bulkWrite(
        ids.slice(i, i + 500).map((itemId) => ({
          updateOne: {
            filter: { _id: `${row._id}:${itemId}` },
            update: {
              $set: { generation: row.generation },
              $setOnInsert: { searchId: row._id, itemId, alerted: false },
            },
            upsert: true,
          },
        })),
        { session },
      );
  }
  async save(user: IdentityUser, input: SaveSearchInput) {
    this.assert(user);
    const { query, fingerprint } = canonicalSearch(input.query);
    return this.transactions.run(async (session) => {
      await this.touch(user, session);
      if (
        await this.searches
          .exists({ userId: user.id, fingerprint })
          .session(session)
      )
        throw apiError(409, 'SAVED_SEARCH_DUPLICATE');
      if (
        (await this.searches
          .countDocuments({ userId: user.id })
          .session(session)) >= (await this.limits()).savedSearches
      )
        throw apiError(409, 'SAVED_SEARCH_LIMIT', {limit:(await this.limits()).savedSearches});
      const row: SavedSearch = {
        _id: randomUUID(),
        userId: user.id,
        name: input.name,
        query,
        fingerprint,
        alerts: input.alerts,
        generation: 0,
        createdAt: new Date(),
        baselineAt: new Date(),
        revision: 0,
      };
      await this.baseline(row, session);
      await this.searches.create([row], { session });
      return {
        code: 'SAVED_SEARCH_SAVED',
        message: messages.SAVED_SEARCH_SAVED,
        search: this.view(row),
      };
    }, 'SAVED_SEARCH_DUPLICATE');
  }
  async list(user: IdentityUser) {
    this.assert(user);
    const rows = await this.searches
      .find({ userId: user.id })
      .sort({ createdAt: -1, _id: 1 })
      .lean()
      .exec();
    return {
      items: rows.map((v) => this.view(v)),
      count: rows.length,
      limit: 10,
      canSave: rows.length < 10,
      ...(rows.length ? {} : { message: messages.SAVED_SEARCH_EMPTY }),
    };
  }
  private async owned(user: IdentityUser, id: string, session?: ClientSession) {
    this.assert(user);
    const row = await this.searches
      .findOne({ _id: id, userId: user.id })
      .session(session ?? null)
      .lean()
      .exec();
    if (!row) throw apiError(404, 'PAGE_UNAVAILABLE');
    return row;
  }
  async open(user: IdentityUser, id: string) {
    const row = await this.owned(user, id);
    return {
      search: this.view(row),
      results: await this.search.search(row.query),
    };
  }
  async toggle(user: IdentityUser, id: string, alerts: boolean) {
    return this.transactions.run(async (session) => {
      await this.touch(user, session);
      const row = await this.owned(user, id, session);
      if (row.alerts !== alerts) {
        row.alerts = alerts;
        row.generation++;
        row.revision++;
        row.baselineAt = new Date();
        if (alerts) await this.baseline(row, session);
        await this.searches
          .updateOne(
            { _id: id, userId: user.id },
            {
              $set: {
                alerts,
                generation: row.generation,
                baselineAt: row.baselineAt,
              },
              $inc: { revision: 1 },
            },
            { session },
          )
          .exec();
      }
      return { search: this.view(row) };
    });
  }
  async delete(user: IdentityUser, id: string) {
    return this.transactions.run(async (session) => {
      await this.touch(user, session);
      await this.owned(user, id, session);
      await this.searches
        .deleteOne({ _id: id, userId: user.id }, { session })
        .exec();
      await this.observations.deleteMany({ searchId: id }, { session }).exec();
      return {
        code: 'SAVED_SEARCH_DELETED',
        message: messages.SAVED_SEARCH_DELETED,
      };
    });
  }
  @Interval(60000)
  tick() {
    if (!this.running)
      this.running = this.runDue()
        .catch(() => this.logger.warn('Saved-search evaluation will retry.'))
        .finally(() => {
          this.running = undefined;
        });
  }
  async beforeApplicationShutdown() {
    await this.running;
  }
  private local(now: Date, timeZone?: string) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone:
        timeZone ??
        this.config.get<string>('SAVED_SEARCH_ALERT_TIMEZONE') ??
        'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const get = (type: string) => parts.find((p) => p.type === type)!.value;
    return {
      day: `${get('year')}-${get('month')}-${get('day')}`,
      minutes: Number(get('hour')) * 60 + Number(get('minute')),
    };
  }
  async runDue(now = new Date()) {
    if (!(await this.transactions.supported())) return;
    const [hour, minute] = (
        this.config.get<string>('SAVED_SEARCH_ALERT_TIME') ?? '09:00'
      )
        .split(':')
        .map(Number),
      scheduled = hour * 60 + minute;
    const cursor = this.searches.find({ alerts: true }).lean().cursor();
    for await (const candidate of cursor) {
      const owner = await this.users
        .findById(candidate.userId)
        .select('+notificationSettings')
        .lean();
      const timeZone = owner?.notificationSettings?.timeZone;
      const current = this.local(now, timeZone);
      if (
        current.minutes < scheduled ||
        candidate.lastCheckedDay === current.day
      )
        continue;
      const baseline = this.local(candidate.baselineAt, timeZone);
      if (baseline.day === current.day && baseline.minutes >= scheduled)
        continue;
      await this.transactions.run(async (session) => {
        const row = await this.searches
          .findOne({
            _id: candidate._id,
            alerts: true,
            generation: candidate.generation,
            lastCheckedDay: { $ne: current.day },
          })
          .session(session)
          .lean()
          .exec();
        if (
          !row ||
          !(await this.users
            .exists({ _id: row.userId, status: UserStatus.Active })
            .session(session))
        )
          return;
        const ids =
            (await this.search.search(row.query, true, session)).matchingIds ??
            [],
          seen = await this.observations
            .find({ searchId: row._id, itemId: { $in: ids } })
            .session(session)
            .lean()
            .exec();
        const fresh = ids.filter(
          (id) =>
            !seen.some(
              (v) =>
                v.itemId === id &&
                (v.alerted || v.generation === row.generation),
            ),
        );
        await this.searches
          .updateOne(
            { _id: row._id, revision: row.revision },
            { $set: { lastCheckedDay: current.day }, $inc: { revision: 1 } },
            { session },
          )
          .exec();
        if (fresh.length) {
          for (let i = 0; i < fresh.length; i += 500)
            await this.observations.bulkWrite(
              fresh.slice(i, i + 500).map((itemId) => ({
                updateOne: {
                  filter: { _id: `${row._id}:${itemId}` },
                  update: {
                    $set: {
                      generation: row.generation,
                      pendingTaskId: `saved-search:${row._id}:${current.day}`,
                    },
                    $setOnInsert: { searchId: row._id, itemId },
                  },
                  upsert: true,
                },
              })),
              { session },
            );
          await this.activity.add(
            {
              _id: `saved-search:${row._id}:${current.day}`,
              userId: row.userId,
              kind: 'saved-search-digest',
              searchId: row._id,
              generation: row.generation,
              message: {
                en: `${fresh.length} new results for your saved search ${row.name}`,
                ar: `${fresh.length} نتيجة جديدة لبحثك المحفوظ ${row.name}`,
              },
              link: `/saved-searches/${row._id}/open`,
              email: true,
              preference: 'savedSearchEmails',
            },
            session,
          );
        }
      }, 'SAVED_SEARCH_DUPLICATE');
    }
  }
}
