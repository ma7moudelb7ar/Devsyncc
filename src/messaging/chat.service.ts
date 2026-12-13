import { GovernanceService } from '../governance/governance.service.js';
import { defaultLimits } from '../governance/governance.schemas.js';
import { Optional as OptionalLimit } from '@nestjs/common';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { PushService } from '../notifications/push.service.js';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { Model, type ClientSession } from 'mongoose';
import { randomUUID, createHash } from 'node:crypto';
import {
  CHAT_ROOM,
  CHAT_MEMBER,
  CHAT_MESSAGE,
  CHAT_RECEIPT,
  CHAT_RATE,
  CHAT_PREF,
  type ChatRoom,
  type ChatMembership,
  type ChatMessage,
  type ChatReceipt,
  type ChatRate,
  type ChatPreferences,
  type ChatSearch,
} from './chat.schema.js';
import { ChatFilesService } from './chat-files.service.js';
import type { ReferenceUpload } from '../projects/project-files.service.js';
import { ApplicationsService } from '../applications/applications.service.js';
import {
  USER_MODEL,
  UserRole,
  UserStatus,
  type User,
  type IdentityUser,
} from '../users/user.schema.js';
import {
  TEAM_MODEL,
  TEAM_DOMAIN_EVENT_MODEL,
  type Team,
  type TeamDomainEvent,
} from '../teams/team.schema.js';
import { TeamIntegrationService } from '../teams/team-integration.service.js';
import {
  PROJECT_CATALOG_MODEL,
  type ProjectCatalog,
  type Project,
} from '../projects/project.schema.js';
import {
  CONVERSATION_MODEL,
  type ProjectConversation,
} from '../applications/application.schema.js';
import { RealtimeBus } from '../realtime/realtime.module.js';
import { apiError } from '../common/api-messages.js';
import { normalizeSearch } from '../search/search-normalization.js';
import { chatSnippet } from './chat-snippet.js';
import { AccountDeletionPolicy } from '../auth/account/account-deletion.policy.js';
export const chatTokens = (text: string) =>
  normalizeSearch(text).match(/[\p{L}\p{N}]+/gu) ?? [];
type Access = {
  room: ChatRoom;
  members: ChatMembership[];
  current: boolean;
  readOnly: boolean;
  project?: Project;
  team?: Team | null;
};
@Injectable()
export class ChatService {
  private running?: Promise<void>;
  private logger = new Logger(ChatService.name);
  constructor(
    @InjectModel(CHAT_ROOM) readonly rooms: Model<ChatRoom>,
    @InjectModel(CHAT_MEMBER) readonly members: Model<ChatMembership>,
    @InjectModel(CHAT_MESSAGE) readonly messages: Model<ChatMessage>,
    @InjectModel(CHAT_RECEIPT) readonly receipts: Model<ChatReceipt>,
    @InjectModel(CHAT_RATE) private rates: Model<ChatRate>,
    @InjectModel(CHAT_PREF) private preferences: Model<ChatPreferences>,
    @InjectModel(USER_MODEL) private users: Model<User>,
    @InjectModel(TEAM_MODEL) private teams: Model<Team>,
    @InjectModel(TEAM_DOMAIN_EVENT_MODEL)
    private teamHistory: Model<TeamDomainEvent>,
    @InjectModel(PROJECT_CATALOG_MODEL) private catalogs: Model<ProjectCatalog>,
    @InjectModel(CONVERSATION_MODEL)
    private conversations: Model<ProjectConversation>,
    @Inject(ApplicationsService) private applications: ApplicationsService,
    @Inject(TeamIntegrationService) private teamEvents: TeamIntegrationService,
    @Inject(ChatFilesService) readonly files: ChatFilesService,
    @Inject(ConfigService) private config: ConfigService,
    @Inject(RealtimeBus) readonly realtime: RealtimeBus,
    @Inject(AccountDeletionPolicy) private deletion: AccountDeletionPolicy,
    @Optional() @Inject(PushService) private push?: PushService,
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

  async onModuleInit() {
    for (const model of [
      this.rooms,
      this.members,
      this.messages,
      this.receipts,
      this.rates,
    ])
      await model.init();
    this.applications.registerConversationReader((user, id) =>
      this.detail(user, id),
    );
    this.teamEvents.register({
      name: 'chat-v1',
      handle: async (event) => {
        await this.syncRoom(`team:${event.teamId}`);
      },
    });
    this.deletion.register({
      assertAllowed: async () => {},
      deleteOrAnonymize: async () => {},
      afterDeleted: async (user) => {
        await this.members.updateMany(
          { userId: user.id, active: true },
          { $set: { active: false, leftAt: new Date() } },
        );
        await this.messages.updateMany(
          { senderId: user.id },
          { $set: { senderName: 'Deleted user' } },
        );
        await this.receipts.deleteMany({ userId: user.id });
        await this.preferences.deleteOne({ _id: user.id });
        return true;
      },
    });
  }
  @Interval(1000) tick() {
    if (!this.running)
      this.running = this.drain()
        .catch(() => this.logger.warn('Chat delivery will retry.'))
        .finally(() => {
          this.running = undefined;
        });
  }
  async beforeApplicationShutdown() {
    await this.running;
  }
  private regular(user: IdentityUser) {
    if (
      user.accountType !== 'User' ||
      ![UserStatus.Active, UserStatus.Suspended].includes(user.status)
    )
      throw apiError(403, 'CHAT_UNAVAILABLE');
  }
  private async eventRows(team: Team, session?: ClientSession) {
    const archived = await this.teamHistory
      .find({ teamId: team._id })
      .session(session ?? null)
      .lean();
    return [
      ...new Map(
        [...archived, ...(team.domainEvents ?? [])].map((e) => [e._id, e]),
      ).values(),
    ].sort((a, b) => +a.createdAt - +b.createdAt || a._id.localeCompare(b._id));
  }
  async syncRoom(
    id: string,
    session?: ClientSession,
  ): Promise<{ room: ChatRoom; project?: Project; team?: Team | null }> {
    const now = new Date();
    let room = await this.rooms
      .findById(id)
      .session(session ?? null)
      .lean();
    let project: Project | undefined,
      team: Team | null = null,
      conversation: ProjectConversation | null = null;
    if (id.startsWith('team:'))
      team = await this.teams
        .findById(id.slice(5))
        .session(session ?? null)
        .lean();
    else {
      conversation = await this.conversations
        .findById(id)
        .session(session ?? null)
        .lean();
      if (conversation) {
        try {
          project = (
            await this.applications.locate(conversation.projectId, session)
          ).project;
        } catch {}
        if (conversation.teamId || project?.assignedTeamId)
          team = await this.teams
            .findById(conversation.teamId ?? project!.assignedTeamId)
            .session(session ?? null)
            .lean();
      }
    }
    if (!team && !conversation && !room)
      throw apiError(404, 'CHAT_UNAVAILABLE');
    const kind = id.startsWith('team:') ? 'Team' : 'Project';
    const events = team ? await this.eventRows(team, session) : [];
    const disband = events.find((e) => e.kind === 'team-disbanded');
    const createdAt =
      room?.createdAt ?? conversation?.createdAt ?? team?.createdAt ?? now;
    const title =
      kind === 'Team'
        ? (team?.name ?? 'Disbanded team')
        : (project?.title ?? room?.title ?? 'Project unavailable');
    if (!room) {
      room = await this.rooms
        .findOneAndUpdate(
          { _id: id },
          {
            $setOnInsert: {
              _id: id,
              kind,
              projectId: conversation?.projectId,
              teamId:
                kind === 'Team'
                  ? team?._id
                  : (conversation?.teamId ?? project?.assignedTeamId),
              clientId: conversation?.clientId,
              title,
              createdAt,
              lastAt: createdAt,
              lastSeq: 0,
              bytes: 0,
              revision: 0,
            },
          },
          { upsert: true, returnDocument: 'after', session },
        )
        .lean();
    }
    if (!room) throw apiError(404, 'CHAT_UNAVAILABLE');
    let currentIds: string[];
    if (kind === 'Team')
      currentIds = team?.live ? team.members : (disband?.memberIds ?? []);
    else
      currentIds = [
        ...(conversation ? [conversation.clientId] : []),
        ...(project?.activeParticipantIds ?? []),
      ].filter(
        (v) =>
          v === conversation?.clientId ||
          ((!team || team.members.includes(v)) &&
            !events.some(
              (event) =>
                event.kind === 'member-departed' &&
                event.memberId === v &&
                +event.createdAt >= +createdAt,
            )),
      );
    const original =
      kind === 'Team'
        ? currentIds
        : conversation
          ? [conversation.clientId, ...conversation.originalParticipantIds]
          : [];
    for (const userId of new Set([...currentIds, ...original])) {
      const active = await this.members
        .findOne({ roomId: id, userId, active: true })
        .session(session ?? null)
        .lean();
      if (active) {
        if (
          kind === 'Team' &&
          !team?.live &&
          currentIds.includes(userId) &&
          !active.frozen
        )
          await this.members.updateOne(
            { _id: active._id },
            { $set: { frozen: true } },
            { session },
          );
        continue;
      }
      const previous = await this.members
        .exists({ roomId: id, userId })
        .session(session ?? null);
      if (!currentIds.includes(userId) && previous) continue;
      const latestJoin = events
        .filter((e) => e.kind === 'member-joined' && e.memberId === userId)
        .at(-1);
      const joinedAt =
        kind === 'Team' ? (latestJoin?.createdAt ?? createdAt) : createdAt;
      const departed = events
        .filter((e) => e.kind === 'member-departed' && e.memberId === userId)
        .at(-1);
      if (!currentIds.includes(userId) && kind === 'Team') continue;
      // Historical project readers get a cutoff; live authorization never depends on event delivery.
      await this.members.updateOne(
        { _id: `${id}:${userId}:${latestJoin?._id ?? 'initial'}` },
        {
          $setOnInsert: {
            roomId: id,
            userId,
            joinedAt,
            active: currentIds.includes(userId),
            ...(!currentIds.includes(userId)
              ? { leftAt: departed?.createdAt ?? now }
              : {}),
            frozen: kind === 'Team' && !team?.live,
          },
        },
        { upsert: true, session },
      );
    }
    const active = await this.members
      .find({ roomId: id, active: true })
      .session(session ?? null)
      .lean();
    for (const member of active) {
      if (currentIds.includes(member.userId)) continue;
      const departed = events
        .filter(
          (e) => e.kind === 'member-departed' && e.memberId === member.userId,
        )
        .at(-1);
      await this.members.updateOne(
        { _id: member._id, active: true },
        { $set: { active: false, leftAt: departed?.createdAt ?? now } },
        { session },
      );
    }
    if (title !== room.title) {
      await this.rooms.updateOne({ _id: id }, { $set: { title } }, { session });
      room.title = title;
    }
    if (conversation?.firstMessage) {
      const first = conversation.firstMessage;
      await this.insertSystemOrFirst(
        room,
        `first:${id}`,
        first.text,
        first.createdAt,
        first.senderId,
        session,
      );
    }
    if (kind === 'Team')
      for (const event of events) {
        if (
          ![
            'member-joined',
            'member-departed',
            'leadership-transferred',
            'team-disbanded',
          ].includes(event.kind)
        )
          continue;
        const who = await this.users
          .findById(event.memberId ?? event.actorId)
          .select('fullName')
          .session(session ?? null)
          .lean();
        const text =
          event.kind === 'member-joined'
            ? `${who?.fullName ?? 'Member'} joined the team`
            : event.kind === 'member-departed'
              ? `${who?.fullName ?? 'Member'} left the team`
              : event.kind === 'leadership-transferred'
                ? `${who?.fullName ?? 'Member'} is now the Team Lead`
                : 'This team was disbanded';
        await this.insertSystemOrFirst(
          room,
          `event:${event._id}`,
          text,
          event.createdAt,
          undefined,
          session,
        );
      }
    room = (await this.rooms
      .findById(id)
      .session(session ?? null)
      .lean())!;
    return { room, project, team };
  }
  private async insertSystemOrFirst(
    room: ChatRoom,
    eventKey: string,
    text: string,
    createdAt: Date,
    senderId?: string,
    session?: ClientSession,
  ) {
    if (
      await this.messages
        .exists({
          roomId: room._id,
          requestId: eventKey,
          senderId: senderId ?? 'system',
        })
        .session(session ?? null)
    )
      return;
    // Bootstrap/migration is serialized by the same room document as message sends.
    const next = await this.rooms
      .findOneAndUpdate(
        { _id: room._id },
        { $inc: { lastSeq: 1, revision: 1 }, $max: { lastAt: createdAt } },
        { returnDocument: 'after', session },
      )
      .lean();
    const who = senderId
      ? await this.users
          .findById(senderId)
          .select('fullName')
          .session(session ?? null)
          .lean()
      : null;
    const firstRecipients = senderId
      ? await this.members
          .find({
            roomId: room._id,
            joinedAt: { $lte: createdAt },
            $or: [
              { leftAt: { $exists: false } },
              { leftAt: { $gt: createdAt } },
            ],
          })
          .session(session ?? null)
          .lean()
      : [];
    await this.messages.create(
      [
        {
          _id: randomUUID(),
          roomId: room._id,
          senderId: senderId ?? 'system',
          senderName: who?.fullName ?? 'System',
          text,
          seq: next!.lastSeq,
          createdAt,
          requestId: eventKey,
          fingerprint: eventKey,
          kind: senderId ? 'Text' : 'System',
          files: [],
          recipientIds: [
            ...new Set(firstRecipients.map((member) => member.userId)),
          ].filter((id) => id !== senderId),
          pending: false,
          normalizedTokens: senderId ? chatTokens(text) : [],
          eventKey,
        },
      ],
      { session },
    );
  }
  async access(
    user: IdentityUser,
    id: string,
    session?: ClientSession,
    write = false,
  ): Promise<Access> {
    this.regular(user);
    const state = await this.syncRoom(id, session),
      { room, team, project } = state;
    const memberships = await this.members
      .find({ roomId: id, userId: user.id })
      .session(session ?? null)
      .lean();
    const canonical =
      room.kind === 'Team'
        ? !!(team?.live && team.members.includes(user.id))
        : room.clientId === user.id ||
          !!(
            project?.activeParticipantIds.includes(user.id) &&
            (!team || team.members.includes(user.id)) &&
            memberships.some((m) => m.active)
          );
    const frozen =
      room.kind === 'Team' &&
      !team?.live &&
      memberships.some((m) => m.active && m.frozen);
    if (!memberships.length || (room.kind === 'Team' && !canonical && !frozen))
      throw apiError(404, 'CHAT_UNAVAILABLE');
    const readOnly =
      user.status !== UserStatus.Active ||
      !canonical ||
      (room.kind === 'Team'
        ? team?.status !== 'Active'
        : project?.status !== 'In Progress');
    if (write) {
      if (readOnly) throw apiError(403, 'CHAT_READ_ONLY');
      await this.applications.touchUser(
        user.id,
        user.role as UserRole,
        session!,
      );
      if (team) {
        const touched = await this.teams.updateOne(
          { _id: team._id, revision: team.revision, live: true },
          { $inc: { revision: 1 } },
          { session },
        );
        if (!touched.modifiedCount) throw apiError(409, 'CHAT_READ_ONLY');
      }
      if (project) {
        const catalog = await this.catalogs
          .findOne({ 'projects.id': project.id })
          .session(session!)
          .lean();
        const touched = await this.catalogs.updateOne(
          {
            _id: catalog!._id,
            revision: catalog!.revision,
            'projects.status': 'In Progress',
          },
          { $inc: { revision: 1 } },
          { session },
        );
        if (!touched.modifiedCount) throw apiError(409, 'CHAT_READ_ONLY');
      }
    }
    return { ...state, members: memberships, current: canonical, readOnly };
  }
  private visibleQuery(access: Access) {
    return {
      roomId: access.room._id,
      ...(access.room.kind === 'Team'
        ? {
            $and: [
              {
                $or: [
                  { kind: 'System' as const },
                  { senderId: access.members[0]!.userId },
                  { recipientIds: access.members[0]!.userId },
                ],
              },
            ],
          }
        : {}),
      $or: access.members.map((m) => ({
        createdAt: { $gte: m.joinedAt, ...(m.leftAt ? { $lt: m.leftAt } : {}) },
      })),
    };
  }
  private async ensureMine(user: IdentityUser) {
    const teams = await this.teams
      .find({ live: true, members: user.id })
      .select('_id')
      .lean();
    for (const team of teams)
      await this.applications.transactions.run((s) =>
        this.syncRoom(`team:${team._id}`, s),
      );
    const conversations = await this.conversations
      .find({
        $or: [{ clientId: user.id }, { originalParticipantIds: user.id }],
      })
      .select('_id')
      .lean();
    for (const row of conversations)
      await this.applications.transactions.run((s) =>
        this.syncRoom(row._id, s),
      );
  }
  async detail(user: IdentityUser, id: string) {
    const access = await this.applications.transactions.run((s) =>
      this.access(user, id, s),
    );
    const ids = await this.members.distinct('userId', { roomId: id });
    const people = [];
    for (const memberId of ids) {
      const row = await this.users
        .findById(memberId)
        .select('fullName role developerProfile.photo clientProfile.photo')
        .lean();
      const member = await this.members
        .findOne({ roomId: id, userId: memberId, active: true })
        .lean();
      if (access.room.kind === 'Team' && !member) continue;
      people.push({
        id: memberId,
        fullName: row?.fullName ?? 'Deleted user',
        left: !member,
        role: access.team?.leaderId === memberId ? 'Lead' : 'Member',
        path: row
          ? `/${row.role === UserRole.Client ? 'clients' : 'developers'}/${memberId}/profile`
          : undefined,
      });
    }
    const unread = access.current ? await this.unread(user, access) : 0;
    return {
      conversation: {
        id,
        kind: access.room.kind,
        title: access.room.title,
        projectId: access.room.projectId,
        teamId: access.room.teamId,
        createdAt: access.room.createdAt,
        readOnly: access.readOnly,
        status:
          access.room.kind === 'Team'
            ? access.team?.status
            : access.project?.status,
        participants: people,
        unread,
        unreadLabel: unread > 99 ? '99+' : String(unread),
        lastSequence: access.room.lastSeq,
        storedBytes: access.room.bytes,
        fileQuotaBytes:
          this.config.get<number>('CHAT_STORAGE_LIMIT_BYTES') ?? 524288000,
      },
      messagingAvailable: true,
    };
  }
  private async unread(user: IdentityUser, access: Access) {
    const seen = await this.receipts.distinct('messageId', {
      roomId: access.room._id,
      userId: user.id,
      seenAt: { $exists: true },
    });
    return this.messages.countDocuments({
      ...this.visibleQuery(access),
      senderId: { $ne: user.id },
      kind: { $ne: 'System' },
      _id: { $nin: seen },
    });
  }
  async list(
    user: IdentityUser,
    input: { tab: 'Active' | 'Closed'; unread: boolean; page: number },
  ) {
    this.regular(user);
    await this.ensureMine(user);
    const ids = await this.members.distinct('roomId', { userId: user.id }),
      all = [];
    let totalUnread = 0,
      activeUnread = 0,
      closedUnread = 0;
    for (const id of ids) {
      try {
        const access = await this.applications.transactions.run((s) =>
          this.access(user, id, s),
        );
        const unread = access.current ? await this.unread(user, access) : 0;
        const closed =
          !access.current ||
          (access.room.kind === 'Project'
            ? access.project?.status === 'Closed' || !access.project
            : access.team?.status !== 'Active');
        totalUnread += unread;
        if (closed) closedUnread += unread;
        else activeUnread += unread;
        const last = await this.messages
          .findOne(this.visibleQuery(access))
          .sort({ seq: -1 })
          .lean();
        all.push({
          id,
          kind: access.room.kind,
          title: access.room.title,
          readOnly: access.readOnly,
          tab: closed ? 'Closed' : 'Active',
          unread,
          unreadLabel: unread > 99 ? '99+' : String(unread),
          lastAt: last?.createdAt ?? access.room.createdAt,
          preview: last
            ? last.files.length
              ? 'Attachment'
              : last.text.slice(0, 60)
            : 'No messages yet',
          lastSender: last?.senderName,
          projectId: access.room.projectId,
          teamId: access.room.teamId,
        });
      } catch (error) {
        if (!(error && typeof error === 'object' && 'getStatus' in error))
          throw error;
      }
    }
    const filtered = all
      .filter((x) => x.tab === input.tab && (!input.unread || x.unread > 0))
      .sort((a, b) => +b.lastAt - +a.lastAt || a.id.localeCompare(b.id));
    return {
      items: filtered.slice((input.page - 1) * 20, input.page * 20),
      total: filtered.length,
      page: input.page,
      pageSize: 20,
      totalUnread,
      activeUnread,
      closedUnread,
    };
  }
  async history(
    user: IdentityUser,
    id: string,
    input: { before?: number; after?: number; around?: string },
  ) {
    const access = await this.applications.transactions.run((s) =>
      this.access(user, id, s),
    );
    let query: Record<string, unknown> = { ...this.visibleQuery(access) };
    let items: ChatMessage[];
    if (input.around) {
      const target = await this.messages
        .findOne({ ...query, _id: input.around })
        .lean();
      if (!target) throw apiError(404, 'CHAT_UNAVAILABLE');
      const older = await this.messages
          .find({ ...query, seq: { $lt: target.seq } })
          .sort({ seq: -1 })
          .limit(15)
          .lean(),
        newer = await this.messages
          .find({ ...query, seq: { $gte: target.seq } })
          .sort({ seq: 1 })
          .limit(15)
          .lean();
      items = [...older.reverse(), ...newer];
    } else {
      query = {
        ...query,
        ...(input.before
          ? { seq: { $lt: input.before } }
          : input.after !== undefined
            ? { seq: { $gt: input.after } }
            : {}),
      };
      items = await this.messages
        .find(query)
        .sort({ seq: input.after !== undefined ? 1 : -1 })
        .limit(30)
        .lean();
      if (input.after === undefined) items.reverse();
    }
    const views = [];
    for (const item of items)
      views.push(await this.viewMessage(user, item, access));
    const firstUnread = access.current
      ? await this.firstUnread(user, access)
      : null;
    return {
      items: views,
      before: items[0]?.seq,
      after: items.at(-1)?.seq,
      hasOlder: items.length
        ? !!(await this.messages.exists({
            ...this.visibleQuery(access),
            seq: { $lt: items[0]!.seq },
          }))
        : false,
      hasNewer: items.length
        ? !!(await this.messages.exists({
            ...this.visibleQuery(access),
            seq: { $gt: items.at(-1)!.seq },
          }))
        : false,
      firstUnreadId: firstUnread?._id,
      readOnly: access.readOnly,
    };
  }
  private async firstUnread(user: IdentityUser, access: Access) {
    const seen = await this.receipts.distinct('messageId', {
      roomId: access.room._id,
      userId: user.id,
      seenAt: { $exists: true },
    });
    return this.messages
      .findOne({
        ...this.visibleQuery(access),
        senderId: { $ne: user.id },
        kind: { $ne: 'System' },
        _id: { $nin: seen },
      })
      .sort({ seq: 1 })
      .lean();
  }
  private async rate(id: string, limit: number, session: ClientSession) {
    const now = new Date(),
      row = await this.rates.findById(id).session(session).lean(),
      times = (row?.times ?? []).filter((t) => +t > +now - 60000);
    if (times.length >= limit)
      throw apiError(
        429,
        id.startsWith('search:') ? 'CHAT_SEARCH_RATE' : 'CHAT_RATE',
      );
    await this.rates.updateOne(
      { _id: id },
      { $set: { times: [...times, now], expiresAt: new Date(+now + 120000) } },
      { upsert: true, session },
    );
  }
  async send(
    user: IdentityUser,
    id: string,
    input: { requestId: string; text: string },
    uploads: ReferenceUpload[] = [],
  ) {
    const initial = await this.applications.transactions.run((s) =>
      this.access(user, id, s),
    );
    if (initial.readOnly) throw apiError(403, 'CHAT_READ_ONLY');
    if (!input.text && !uploads.length)
      throw apiError(400, 'CHAT_TEXT_INVALID');
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          text: input.text,
          files: uploads.map((f) => ({
            name: f.originalname,
            hash: createHash('sha256').update(f.buffer).digest('hex'),
          })),
        }),
      )
      .digest('hex');
    const prior = await this.messages
      .findOne({ roomId: id, senderId: user.id, requestId: input.requestId })
      .lean();
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        throw apiError(409, 'CHAT_ID_CONFLICT');
      return {
        message: await this.viewMessage(user, prior, initial),
        duplicate: true,
      };
    }
    const result = await this.files.write(id, uploads, (files) =>
      this.applications.transactions.run(async (session) => {
        const access = await this.access(user, id, session, true);
        const duplicate = await this.messages
          .findOne({
            roomId: id,
            senderId: user.id,
            requestId: input.requestId,
          })
          .session(session)
          .lean();
        if (duplicate) {
          if (duplicate.fingerprint !== fingerprint)
            throw apiError(409, 'CHAT_ID_CONFLICT');
          return {
            message: await this.viewMessage(user, duplicate, access),
            duplicate: true,
          };
        }
        await this.rate(
          `send:${user.id}:${id}`,
          (await this.limits()).chatMessagesPerMinute,
          session,
        );
        const size = files.reduce((n, f) => n + (f.storedBytes ?? f.size), 0),
          quota =
            this.config.get<number>('CHAT_STORAGE_LIMIT_BYTES') ?? 524288000;
        const room = await this.rooms
          .findOneAndUpdate(
            { _id: id, bytes: { $lte: quota - size } },
            {
              $inc: { lastSeq: 1, bytes: size, revision: 1 },
              $set: { lastAt: new Date() },
            },
            { returnDocument: 'after', session },
          )
          .lean();
        if (!room) throw apiError(409, 'CHAT_QUOTA');
        const activeMembers = await this.members
          .find({ roomId: id, active: true })
          .session(session)
          .lean();
        const row: ChatMessage = {
          _id: randomUUID(),
          roomId: id,
          senderId: user.id,
          senderName: user.fullName,
          text: input.text,
          seq: room.lastSeq,
          createdAt: new Date(),
          requestId: input.requestId,
          fingerprint,
          kind: files.length ? 'Files' : 'Text',
          files,
          recipientIds: [...new Set(activeMembers.map((m) => m.userId))].filter(
            (v) => v !== user.id,
          ),
          pending: true,
          normalizedTokens: [
            ...new Set(
              chatTokens(
                input.text + ' ' + files.map((f) => f.filename).join(' '),
              ),
            ),
          ],
          fileTokens: [
            ...new Set(chatTokens(files.map((f) => f.filename).join(' '))),
          ],
        };
        await this.messages.create([row], { session });
        return {
          message: await this.viewMessage(user, row, access),
          duplicate: false,
        };
      }, 'CHAT_ID_CONFLICT'),
    );
    this.tick();
    return result;
  }
  private async eligibleRecipients(message: ChatMessage) {
    const result: string[] = [];
    for (const id of message.recipientIds) {
      const user = await this.users.findById(id).lean();
      if (!user) continue;
      try {
        const access = await this.applications.transactions.run((s) =>
          this.access(
            { id, ...user } as unknown as IdentityUser,
            message.roomId,
            s,
          ),
        );
        if (
          access.current &&
          access.members.some(
            (m) =>
              +message.createdAt >= +m.joinedAt &&
              (!m.leftAt || +message.createdAt < +m.leftAt),
          )
        )
          result.push(id);
      } catch {}
    }
    return result;
  }
  async viewMessage(user: IdentityUser, row: ChatMessage, access: Access) {
    let status: 'Sent' | 'Delivered' | 'Read' | undefined;
    if (row.senderId === user.id) {
      const eligible = await this.members
        .find({
          roomId: row.roomId,
          active: true,
          userId: { $in: row.recipientIds },
          joinedAt: { $lte: row.createdAt },
        })
        .lean();
      const ids = eligible.map((m) => m.userId),
        receipts = await this.receipts
          .find({ messageId: row._id, userId: { $in: ids } })
          .lean();
      const own = await this.preference(user.id);
      const off = await this.preferences.exists({
        _id: {
          $in: ids.filter(
            (id) => !receipts.some((r) => r.userId === id && r.readAt),
          ),
        },
        readReceipts: false,
      });
      status =
        ids.length &&
        ids.every((id) =>
          receipts.some((r) => r.userId === id && r.deliveredAt),
        )
          ? 'Delivered'
          : 'Sent';
      if (
        ids.length &&
        own.readReceipts &&
        !off &&
        ids.every((id) => receipts.some((r) => r.userId === id && r.readAt))
      )
        status = 'Read';
    }
    return {
      id: row._id,
      conversationId: row.roomId,
      sender: { id: row.senderId, fullName: row.senderName },
      text: row.text,
      removed: Boolean(row.removedAt),
      sequence: row.seq,
      createdAt: row.createdAt,
      kind: row.kind,
      status,
      requestId: row.requestId,
      files: row.files.map((f) => ({
        id: f.id,
        filename: f.filename,
        contentType: f.contentType,
        size: f.size,
        canDownload: access.current && user.status === UserStatus.Active,
        downloadPath: `/conversations/${row.roomId}/messages/${row._id}/files/${f.id}`,
        previewPath: f.previewKey
          ? `/conversations/${row.roomId}/messages/${row._id}/files/${f.id}?preview=true`
          : undefined,
      })),
    };
  }
  async acknowledge(
    user: IdentityUser,
    id: string,
    messageIds: string[],
    read: boolean,
  ) {
    await this.applications.transactions.run(async (session) => {
      const access = await this.access(user, id, session),
        pref = await this.preference(user.id, session);
      const rows = await this.messages
        .find({
          ...this.visibleQuery(access),
          _id: { $in: messageIds },
          senderId: { $ne: user.id },
          kind: { $ne: 'System' },
        })
        .session(session)
        .lean();
      for (const row of rows) {
        const key = `${row._id}:${user.id}`,
          now = new Date();
        await this.receipts.updateOne(
          { _id: key },
          {
            $setOnInsert: {
              messageId: row._id,
              roomId: id,
              userId: user.id,
              deliveredAt: now,
            },
          },
          { upsert: true, session },
        );
        if (read) {
          await this.receipts.updateOne(
            { _id: key, seenAt: { $exists: false } },
            { $set: { seenAt: now } },
            { session },
          );
          if (pref.readReceipts)
            await this.receipts.updateOne(
              { _id: key, readAt: { $exists: false } },
              { $set: { readAt: now } },
              { session },
            );
        }
      }
    });
    const senders = await this.messages.distinct('senderId', {
      roomId: id,
      _id: { $in: messageIds },
    });
    for (const who of new Set([user.id, ...senders]))
      this.realtime.publish(who, 'receipts:changed', { conversationId: id });
    return { updated: true };
  }
  async info(user: IdentityUser, id: string, messageId: string) {
    const access = await this.applications.transactions.run((s) =>
        this.access(user, id, s),
      ),
      row = await this.messages
        .findOne({ ...this.visibleQuery(access), _id: messageId })
        .lean();
    if (!row) throw apiError(404, 'CHAT_UNAVAILABLE');
    if (row.senderId !== user.id) throw apiError(403, 'CHAT_INFO_OWNER');
    const own = await this.preference(user.id),
      items = [];
    const current = await this.members
      .find({
        roomId: id,
        active: true,
        userId: { $in: row.recipientIds },
        joinedAt: { $lte: row.createdAt },
      })
      .lean();
    for (const member of current) {
      const person = await this.users
          .findById(member.userId)
          .select('fullName')
          .lean(),
        receipt = await this.receipts
          .findById(`${messageId}:${member.userId}`)
          .lean(),
        pref = await this.preference(member.userId);
      items.push({
        userId: member.userId,
        fullName: person?.fullName ?? 'Deleted user',
        deliveredAt: receipt?.deliveredAt,
        readAt: own.readReceipts ? receipt?.readAt : undefined,
        readReceiptsOff:
          !own.readReceipts || (!pref.readReceipts && !receipt?.readAt),
      });
    }
    return {
      items,
      readBy: items.filter((i) => i.readAt).length,
      total: items.length,
    };
  }
  async preference(userId: string, session?: ClientSession) {
    const row = await this.preferences
      .findById(userId)
      .session(session ?? null)
      .lean();
    return { readReceipts: row?.readReceipts !== false };
  }
  async setPreference(user: IdentityUser, input: { readReceipts: boolean }) {
    this.regular(user);
    await this.preferences.updateOne(
      { _id: user.id },
      { $set: input },
      { upsert: true },
    );
    this.realtime.publish(user.id, 'preferences:changed', {});
    return input;
  }
  async search(user: IdentityUser, input: ChatSearch) {
    this.regular(user);
    if (user.status !== UserStatus.Active)
      throw apiError(403, 'CHAT_READ_ONLY');
    await this.applications.transactions.run((s) =>
      this.rate(`search:${user.id}`, 30, s),
    );
    await this.ensureMine(user);
    const ids = input.conversationId
        ? [input.conversationId]
        : await this.members.distinct('roomId', { userId: user.id }),
      words = chatTokens(input.keyword),
      clauses = [];
    if (!words.length)
      return { items: [], total: 0, page: input.page, pageSize: 20 };
    for (const id of ids) {
      try {
        const access = await this.applications.transactions.run((s) =>
          this.access(user, id, s),
        );
        clauses.push(this.visibleQuery(access));
      } catch {
        if (input.conversationId) throw apiError(404, 'CHAT_UNAVAILABLE');
      }
    }
    if (!clauses.length)
      return { items: [], total: 0, page: input.page, pageSize: 20 };
    const regex = (word: string) =>
      new RegExp('^' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const query: Record<string, unknown> = {
      $and: [
        { $or: clauses },
        ...words.map((w) => ({
          [input.filesOnly ? 'fileTokens' : 'normalizedTokens']: regex(w),
        })),
      ],
      kind: { $ne: 'System' },
      ...(input.senderId ? { senderId: input.senderId } : {}),
      ...(input.from || input.to
        ? {
            createdAt: {
              ...(input.from ? { $gte: new Date(input.from) } : {}),
              ...(input.to ? { $lte: new Date(input.to) } : {}),
            },
          }
        : {}),
      ...(input.filesOnly ? { 'files.0': { $exists: true } } : {}),
    };
    const total = await this.messages.countDocuments(query);
    const matching = await this.messages
      .find(query)
      .sort({ createdAt: -1, _id: 1 })
      .skip((input.page - 1) * 20)
      .limit(20)
      .lean();
    const items = [];
    for (const row of matching) {
      const room = await this.rooms.findById(row.roomId).lean();
      const source = input.filesOnly
        ? row.files.map((f) => f.filename).join(' ')
        : [row.text, ...row.files.map((f) => f.filename)].join('\n');
      items.push({
        messageId: row._id,
        conversationId: row.roomId,
        conversationTitle: room?.title,
        sender: { id: row.senderId, fullName: row.senderName },
        createdAt: row.createdAt,
        ...chatSnippet(source, words),
        query: input.keyword,
        files: row.files.map((f) => ({ id: f.id, filename: f.filename })),
        path: `/conversations/${row.roomId}/messages?around=${row._id}`,
      });
    }
    return { items, total, page: input.page, pageSize: 20 };
  }
  async download(
    user: IdentityUser,
    id: string,
    messageId: string,
    fileId: string,
    preview = false,
  ) {
    const access = await this.applications.transactions.run((s) =>
      this.access(user, id, s),
    );
    if (!access.current || user.status !== UserStatus.Active)
      throw apiError(403, 'CHAT_UNAVAILABLE');
    const row = await this.messages
        .findOne({ ...this.visibleQuery(access), _id: messageId })
        .lean(),
      file = row?.files.find((f) => f.id === fileId);
    if (!file) throw apiError(404, 'CHAT_UNAVAILABLE');
    if (preview && !file.previewKey) throw apiError(404, 'CHAT_UNAVAILABLE');
    return {
      stream: await this.files.s3.getFile(
        preview ? file.previewKey! : file.key,
      ),
      contentType: preview ? 'image/webp' : file.contentType,
      filename: file.filename,
      preview,
    };
  }
  async drain() {
    for await (const row of this.messages
      .find({ pending: true })
      .sort({ createdAt: 1 })
      .limit(100)
      .lean()
      .cursor()) {
      if (row.kind !== 'System')
        for (const userId of await this.eligibleRecipients(row))
          if (userId !== row.senderId)
            await this.push?.enqueue({
              _id: `chat:${row._id}:${userId}`,
              userId,
              category: 'messages',
              roomId: row.roomId,
              messageId: row._id,
              link: `/conversations/${row.roomId}`,
            });
      for (const id of new Set([
        row.senderId,
        ...(await this.eligibleRecipients(row)),
      ]))
        if (id !== 'system')
          this.realtime.publish(id, 'message:new', {
            conversationId: row.roomId,
            messageId: row._id,
            sequence: row.seq,
          });
      await this.messages.updateOne(
        { _id: row._id },
        { $set: { pending: false } },
      );
    }
    await this.files.sweep();
  }
}
