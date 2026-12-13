import { MessagingModule } from '../src/messaging/messaging.module.js';
import { apiError } from '../src/common/api-messages.js';
import { DirectInvitationsModule } from '../src/invitations/direct-invitations.module.js';
import { NotificationCenterModule } from '../src/notifications/notification-center.module.js';
import { ChatService } from '../src/messaging/chat.service.js';
import { ChatFilesService } from '../src/messaging/chat-files.service.js';
import { DirectInvitationsService } from '../src/invitations/direct-invitations.service.js';
import { NotificationCenterService } from '../src/notifications/notification-center.service.js';
import { ClamAvService } from '../src/projects/clamav.service.js';
import { storedZip } from './helpers/zip-fixture.js';
import { domainEvent } from '../src/teams/team-events.js';
import { io, type Socket } from 'socket.io-client';
import sharp from 'sharp';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import {
  MongooseModule,
  getModelToken,
  getConnectionToken,
} from '@nestjs/mongoose';
import { SchedulerRegistry } from '@nestjs/schedule';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Model, Types, type Connection } from 'mongoose';
import { hash } from 'bcrypt';
import request from 'supertest';
import { InMemoryDisk } from '@nestjs/storage';
import { ApplicationsModule } from '../src/applications/applications.module.js';
import { SavedSearchModule } from '../src/search/saved-search.module.js';
import { ApplicationsService } from '../src/applications/applications.service.js';
import {
  APPLICATION_MODEL,
  CONVERSATION_MODEL,
  type Application,
  type ProjectConversation,
} from '../src/applications/application.schema.js';
import { ActivityService } from '../src/activity/activity.service.js';
import { SavedSearchService } from '../src/search/saved-search.service.js';
import { TeamsService } from '../src/teams/teams.service.js';
import { ProjectsService } from '../src/projects/projects.service.js';
import { AssetCleanupService } from '../src/profiles/asset-cleanup.service.js';
import { SkillsRepository } from '../src/skills/skills.repository.js';
import {
  USER_MODEL,
  UserRole,
  UserStatus,
  type User,
} from '../src/users/user.schema.js';
import { TEAM_MODEL, type Team } from '../src/teams/team.schema.js';
import {
  PROJECT_CATALOG_MODEL,
  type ProjectCatalog,
} from '../src/projects/project.schema.js';
import { S3_DISK } from '../src/storage/s3.constants.js';
import { MailService } from '../src/mail/mail.service.js';
import { setupSwagger } from '../src/docs/swagger.js';

describe('US46-US55 invitations, real Socket.IO and private messaging', () => {
  let mongo: MongoMemoryReplSet,
    app: INestApplication,
    connection: Connection,
    users: Model<User>,
    teams: Model<Team>,
    catalogs: Model<ProjectCatalog>,
    applications: Model<Application>,
    conversations: Model<ProjectConversation>;
  let encoded: string,
    lead: Identity,
    member: Identity,
    third: Identity,
    client: Identity;
  type Identity = { id: string; token: string; email: string };
  const password = 'Application9';
  const mail = {
    enqueue: vi.fn(async (_kind: string, fn: () => Promise<void>) => {
      setImmediate(() => void fn().catch(() => {}));
    }),
    sendActivityEmail: vi.fn().mockResolvedValue(undefined),
    sendTeamInvitationEmail: vi.fn().mockResolvedValue(undefined),
    sendTeamMembershipEmail: vi.fn().mockResolvedValue(undefined),
    sendProjectUpdateEmail: vi.fn().mockResolvedValue(undefined),
    sendAccountDeletedEmail: vi.fn().mockResolvedValue(undefined),
  };
  const api = () => app.getHttpServer(),
    auth = (who: Identity = lead) => ({ Authorization: `Bearer ${who.token}` });
  async function identity(
    role = UserRole.Developer,
    complete = true,
    name = 'Test Developer',
  ): Promise<Identity> {
    const id = new Types.ObjectId(),
      email = `${String(id)}@example.com`;
    await users.create({
      _id: id,
      fullName: name,
      email,
      passwordHash: encoded,
      role,
      status: UserStatus.Active,
      provider: 'password',
      accountType: 'User',
      termsAcceptedAt: new Date(),
      ...(role === UserRole.Developer && complete
        ? {
            profileComplete: true,
            developerProfile: {
              headline: 'Backend Engineer',
              skills: ['nestjs'],
              yearsOfExperience: 2,
              links: [],
              availability: 'Available',
              appearInRecommendations: true,
              portfolio: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          }
        : {}),
    });
    const login = await request(api())
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    return { id: String(id), email, token: login.body.accessToken };
  }
  async function project(
    owner = client,
    engagementType = 'Either',
    title = 'Build a useful project',
  ) {
    const result = await request(api())
      .post('/projects/publish')
      .set(auth(owner))
      .send({
        title,
        description:
          'We need an application where developers collaborate and clients can hire suitable individuals or teams.',
        requiredSkills: ['nestjs'],
        engagementType,
        confirm: true,
        requestId: randomUUID(),
      })
      .expect(201);
    return result.body.project.id as string;
  }
  async function team(members = [lead.id, member.id, third.id]) {
    const id = randomUUID();
    await teams.create({
      _id: id,
      live: true,
      name: 'Builders Team',
      normalizedName: id,
      description: 'Building projects',
      leaderId: lead.id,
      leadSlot: 0,
      members,
      skills: ['nestjs'],
      status: members.length >= 2 ? 'Active' : 'Inactive',
      revision: 0,
      portfolio: [],
      runningProjectIds: [],
      invitations: [],
      events: [],
      domainEvents: [],
      cleanupTasks: [],
      appearInRecommendations: true,
    });
    return id;
  }
  const body = {
    coverMessage: 'I can build this project using NestJS and MongoDB.',
  };
  const submit = (
    id: string,
    who = lead,
    extra: Record<string, unknown> = {},
  ) =>
    request(api())
      .post(`/projects/${id}/applications/individual`)
      .set(auth(who))
      .send({ ...body, ...extra });
  const accept = (
    id: string,
    owner = client,
    extra: Record<string, unknown> = {},
  ) =>
    request(api())
      .post(`/applications/${id}/accept`)
      .set(auth(owner))
      .send({ confirm: true, ...extra });
  function submitTeam(
    projectId: string,
    teamId: string,
    participantIds = [lead.id, member.id],
  ) {
    return request(api())
      .post(`/projects/${projectId}/applications/team`)
      .set(auth())
      .send({ ...body, teamId, participantIds });
  }
  beforeAll(async () => {
    const cached = resolve(
      'node_modules/.cache/mongodb-memory-server/mongod-x64-win32-8.2.6.exe',
    );
    mongo = await MongoMemoryReplSet.create({
      binary: {
        version: '8.2.6',
        ...(existsSync(cached) ? { systemBinary: cached } : {}),
        downloadDir: resolve('.tmp/mongodb-binaries'),
      },
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              DB_URI: mongo.getUri(),
              EMAIL: 'test@example.com',
              PASSWORD: 'fake',
              APP_URL: 'https://api.example.com',
              FRONTEND_URL: 'http://localhost:4300',
              SALT_ROUND: 4,
              SIGNATURE_USER_TOKEN: 'fake-user-secret',
              SIGNATURE_ADMIN_TOKEN: 'fake-admin-secret',
              REFRESH_SIGNATURE_USER_TOKEN: 'fake-refresh',
              REFRESH_SIGNATURE_ADMIN_TOKEN: 'fake-admin-refresh',
              CHAT_FILES_PRIVATE: true,
              PROJECT_FILES_PRIVATE: true,
              CHAT_STORAGE_LIMIT_BYTES: 524288000,
              SAVED_SEARCH_ALERT_TIME: '09:00',
              SAVED_SEARCH_ALERT_TIMEZONE: 'Africa/Cairo',
            }),
          ],
        }),
        MongooseModule.forRoot(mongo.getUri()),
        ApplicationsModule,
        SavedSearchModule,
        MessagingModule,
        DirectInvitationsModule,
        NotificationCenterModule,
      ],
    })
      .overrideProvider(ClamAvService)
      .useValue({ scan: vi.fn().mockResolvedValue(undefined) })
      .overrideProvider(S3_DISK)
      .useValue(new InMemoryDisk({ publicUrl: 'https://media.example.com' }))
      .overrideProvider(MailService)
      .useValue(mail)
      .compile();
    app = module.createNestApplication();
    app.useLogger(false);
    setupSwagger(app);
    for (const service of [TeamsService, ProjectsService, AssetCleanupService])
      vi.spyOn(app.get(service), 'onApplicationBootstrap').mockImplementation(
        () => {},
      );
    await app.init();
    for (const name of app.get(SchedulerRegistry).getIntervals())
      app.get(SchedulerRegistry).deleteInterval(name);
    await app.listen(0, '127.0.0.1');
    connection = app.get(getConnectionToken());
    users = app.get(getModelToken(USER_MODEL));
    teams = app.get(getModelToken(TEAM_MODEL));
    catalogs = app.get(getModelToken(PROJECT_CATALOG_MODEL));
    applications = app.get(getModelToken(APPLICATION_MODEL));
    conversations = app.get(getModelToken(CONVERSATION_MODEL));
    await Promise.all(
      Object.values(connection.models).map((model) => model.init()),
    );
    encoded = await hash(password, 4);
  }, 180000);
  const sockets: Socket[] = [];
  beforeEach(async () => {
    for (const socket of sockets.splice(0)) socket.disconnect();
    await app.get(ChatService).beforeApplicationShutdown();
    await app.get(DirectInvitationsService).beforeApplicationShutdown();
    await app.get(NotificationCenterService).beforeApplicationShutdown();
    app.get<InMemoryDisk>(S3_DISK).clear();
    await app.get(ProjectsService).drain();
    await app.get(ApplicationsService).beforeApplicationShutdown();
    await app.get(SavedSearchService).beforeApplicationShutdown();
    await app.get(ActivityService).beforeApplicationShutdown();
    vi.restoreAllMocks();
    await Promise.all(
      Object.values(connection.models).map((model) =>
        model.deleteMany({}).exec(),
      ),
    );
    await app.get(SkillsRepository).onModuleInit();
    mail.sendActivityEmail.mockClear();
    lead = await identity();
    member = await identity();
    third = await identity();
    client = await identity(UserRole.Client);
  });
  afterAll(async () => {
    for (const socket of sockets) socket.disconnect();
    await app?.close();
    await mongo?.stop();
  }, 30000);
  const chat = () => app.get(ChatService);
  const direct = () => app.get(DirectInvitationsService);
  const reject = (id: string, who = client, reason = '') =>
    request(api())
      .post(`/applications/${id}/reject`)
      .set(auth(who))
      .send({ confirm: true, reason });
  const invite = (
    id: string,
    who = lead,
    extra: Record<string, unknown> = {},
  ) =>
    request(api())
      .post(`/projects/${id}/invitations`)
      .set(auth(client))
      .send({
        type: 'Individual',
        targetId: who.id,
        message: 'I would like you to build this project with us.',
        ...extra,
      });
  const respond = (
    id: string,
    who = lead,
    response = 'Accept',
    extra: Record<string, unknown> = {},
  ) =>
    request(api())
      .post(`/project-invitations/${id}/respond`)
      .set(auth(who))
      .send({ response, confirm: true, ...extra });
  const send = (
    id: string,
    who = lead,
    text = 'Hello from chat',
    requestId = randomUUID(),
  ) =>
    request(api())
      .post(`/conversations/${encodeURIComponent(id)}/messages`)
      .set(auth(who))
      .send({ requestId, text });
  const history = (id: string, who = lead, query = '') =>
    request(api())
      .get(`/conversations/${encodeURIComponent(id)}/messages${query}`)
      .set(auth(who));
  async function conversation(teamId?: string) {
    const id = await project(),
      application = teamId ? await submitTeam(id, teamId) : await submit(id);
    expect(application.status).toBe(201);
    const response = await accept(application.body.application.id).expect(200);
    return { id: response.body.conversationId as string, projectId: id };
  }
  async function connect(who = lead) {
    const address = api().address(),
      socket = io(`http://127.0.0.1:${address.port}/realtime`, {
        auth: { accessToken: who.token },
        transports: ['websocket'],
        reconnection: false,
      });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('session:ready', () => resolve());
      socket.once('connect_error', reject);
      setTimeout(() => reject(Error('socket timeout')), 5000).unref();
    });
    return socket;
  }
  const emit = (socket: Socket, event: string, data: unknown) =>
    new Promise<any>((resolve, reject) =>
      socket
        .timeout(5000)
        .emit(event, data, (error: unknown, result: unknown) =>
          error ? reject(error) : resolve(result),
        ),
    );
  async function removeMember(teamId: string, userId: string) {
    await teams.updateOne(
      { _id: teamId },
      {
        $pull: { members: userId },
        $push: {
          domainEvents: domainEvent(teamId, lead.id, 'member-departed', userId),
        },
        $inc: { revision: 1 },
      },
    );
  }

  it('US56 queues a rejection notification without exposing its private 500-character reason', async () => {
    const id = await project(),
      a = await submit(id).expect(201);
    await reject(a.body.application.id, client, 'x'.repeat(500)).expect(200);
    expect(
      (await applications.findById(a.body.application.id).lean())?.status,
    ).toBe('Rejected');
    const own = await request(api())
      .get(`/applications/${a.body.application.id}`)
      .set(auth())
      .expect(200);
    expect(own.body.application.reason).toHaveLength(500);
    await submit(id).expect(409);
    await reject(a.body.application.id).expect(409);
    await app.get(ActivityService).drain();
    const notices = await request(api())
      .get('/notifications')
      .set(auth())
      .expect(200);
    expect(notices.body.items[0].message.en).not.toContain('xxxx');
    await expect(
      app
        .get(ActivityService)
        .tasks.find({ kind: 'application-rejected', email: true })
        .countDocuments(),
    ).resolves.toBe(1);
  });
  it('validates rejection, ownership and confirm without changing Pending', async () => {
    const id = await project(),
      a = (await submit(id)).body.application.id;
    await reject(a, client, 'x'.repeat(501)).expect(400);
    await reject(a, client, 'https://example.com').expect(400);
    await reject(a, lead).expect(403);
    await request(api())
      .post(`/applications/${a}/reject`)
      .set(auth(client))
      .send({ confirm: false })
      .expect(400);
    expect((await applications.findById(a).lean())?.status).toBe('Pending');
  });
  it('commits one winner for reject versus withdraw', async () => {
    const id = await project(),
      a = (await submit(id)).body.application.id;
    const results = await Promise.all([
      reject(a),
      request(api())
        .post(`/applications/${a}/withdraw`)
        .set(auth())
        .send({ confirm: true }),
    ]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
  });
  it('sends a direct invitation, prevents duplicate and keeps received data private', async () => {
    const id = await project(),
      r = await invite(id).expect(201);
    expect(r.body.invitation.status).toBe('Pending');
    await invite(id).expect(409);
    await request(api())
      .get(`/project-invitations/${r.body.invitation.id}`)
      .set(auth(member))
      .expect(404);
    expect(
      (await request(api()).get('/project-invitations').set(auth()).expect(200))
        .body.pending,
    ).toBe(1);
  });
  it('validates invitation links, contacts, budget precision and duration', async () => {
    const id = await project();
    for (const extra of [
      { message: 'Contact me at person@example.com please' },
      { message: 'Please call me at +20 100 123 4567' },
      { message: 'Please open https://example.com to see' },
      { proposedBudget: { amount: 1.123, currency: 'USD' } },
      { estimatedDuration: { value: 0, unit: 'days' } },
    ])
      await invite(id, lead, extra).expect(400);
  });
  it('permits invitations after rejection; accepts without invented application', async () => {
    const id = await project(),
      a = (await submit(id)).body.application.id;
    await reject(a).expect(200);
    const invitation = (await invite(id).expect(201)).body.invitation.id;
    const accepted = await respond(invitation).expect(200);
    expect(accepted.body.conversationId).toBeTruthy();
    const convo = await conversations
      .findById(accepted.body.conversationId)
      .lean();
    expect(convo?.invitationId).toBe(invitation);
    expect(convo?.applicationId).toBeUndefined();
    expect(await applications.countDocuments({ status: 'Accepted' })).toBe(0);
    await history(accepted.body.conversationId).expect(200);
  });
  it('accepts direct invitation, withdraws own later application and rejects competitors', async () => {
    const id = await project(),
      i = (await invite(id)).body.invitation.id;
    const own = (await submit(id)).body.application.id,
      other = (await submit(id, member)).body.application.id,
      second = (await invite(id, third)).body.invitation.id;
    await respond(i).expect(200);
    expect((await applications.findById(own).lean())?.status).toBe('Withdrawn');
    expect((await applications.findById(other).lean())?.status).toBe(
      'Rejected',
    );
    expect((await direct().invitations.findById(second).lean())?.status).toBe(
      'Expired',
    );
    await respond(second, third).expect(409);
  });
  it('application acceptance expires outstanding direct invitations atomically', async () => {
    const id = await project(),
      i = (await invite(id)).body.invitation.id,
      a = (await submit(id, member)).body.application.id;
    await accept(a).expect(200);
    expect((await direct().invitations.findById(i).lean())?.status).toBe(
      'Expired',
    );
  });
  it('simultaneous invitation acceptances start only one assignment', async () => {
    const id = await project(),
      a = (await invite(id)).body.invitation.id,
      b = (await invite(id, member)).body.invitation.id;
    const results = await Promise.all([respond(a), respond(b, member)]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
    expect(await conversations.countDocuments({ projectId: id })).toBe(1);
  });
  it('expires after14 days and permits a new invitation after decline', async () => {
    const id = await project(),
      a = (await invite(id)).body.invitation.id;
    await respond(a, lead, 'Decline', { reason: 'I am busy' }).expect(200);
    const b = (await invite(id)).body.invitation.id;
    await direct().invitations.updateOne(
      { _id: b },
      { $set: { expiresAt: new Date(0) } },
    );
    await respond(b).expect(409);
    expect((await direct().invitations.findById(b).lean())?.status).toBe(
      'Expired',
    );
  });
  it('team current Lead chooses members and nonparticipating Lead cannot read project chat', async () => {
    const tid = await team(),
      id = await project(),
      i = (await invite(id, lead, { type: 'Team', targetId: tid })).body
        .invitation.id;
    await respond(i, member).expect(403);
    await respond(i, lead, 'Accept', {
      participantIds: [member.id, third.id],
    }).expect(200);
    const row = await conversations.findOne({ projectId: id }).lean();
    await history(row!._id, member).expect(200);
    await history(row!._id, lead).expect(404);
  });
  it('real Socket.IO sends to another authenticated participant and acknowledges delivery/read', async () => {
    const { id } = await conversation(),
      sender = await connect(),
      receiver = await connect(client);
    const received = new Promise<any>((resolve) =>
      receiver.once('message:new', resolve),
    );
    const result = await emit(sender, 'message:send', {
      conversationId: id,
      requestId: randomUUID(),
      text: 'Socket hello!',
    });
    expect(result.ok).toBe(true);
    expect((await received).messageId).toBe(result.data.message.id);
    const delivered = await emit(receiver, 'message:delivered', {
      conversationId: id,
      messageIds: [result.data.message.id],
    });
    expect(delivered.ok).toBe(true);
    expect((await history(id)).body.items[0].status).toBe('Delivered');
    await emit(receiver, 'message:read', {
      conversationId: id,
      messageIds: [result.data.message.id],
    });
    expect((await history(id)).body.items[0].status).toBe('Read');
  });
  it('Socket.IO refuses foreign conversation and invalid payload', async () => {
    const { id } = await conversation(),
      socket = await connect(member);
    expect(
      (await emit(socket, 'conversation:open', { conversationId: id })).ok,
    ).toBe(false);
    expect(
      (await emit(socket, 'message:send', { conversationId: id, text: 'x' }))
        .ok,
    ).toBe(false);
  });
  it('concurrent retries save one message and changed content conflicts', async () => {
    const { id } = await conversation(),
      rid = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        send(id, lead, 'A repeated request', rid),
      ),
    );
    expect(responses.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(responses.map((r) => r.body.message.id)).size).toBe(1);
    expect(await chat().messages.countDocuments({ roomId: id })).toBe(1);
    await send(id, lead, 'Different text', rid).expect(409);
  });
  it('validates text and enforces20 messages per rolling minute', async () => {
    const { id } = await conversation();
    await send(id, lead, ' ').expect(400);
    await send(id, lead, 'x'.repeat(2001)).expect(400);
    for (let i = 0; i < 20; i++)
      await send(id, lead, `Message ${i}`).expect(201);
    await send(id).expect(429);
    expect(await chat().messages.countDocuments({ roomId: id })).toBe(20);
  });
  it('maintains unread independently from hidden read receipts and preserves prior published receipts', async () => {
    const { id } = await conversation(),
      a = (await send(id)).body.message.id;
    await request(api())
      .put('/me/preferences/messaging')
      .set(auth(client))
      .send({ readReceipts: false })
      .expect(200);
    await request(api())
      .post(`/conversations/${id}/read`)
      .set(auth(client))
      .send({ messageIds: [a] })
      .expect(200);
    expect(
      (await request(api()).get('/conversations').set(auth(client))).body
        .totalUnread,
    ).toBe(0);
    expect((await history(id)).body.items[0].status).toBe('Delivered');
    await request(api())
      .put('/me/preferences/messaging')
      .set(auth(client))
      .send({ readReceipts: true });
    await request(api())
      .post(`/conversations/${id}/read`)
      .set(auth(client))
      .send({ messageIds: [a] });
    await request(api())
      .put('/me/preferences/messaging')
      .set(auth(client))
      .send({ readReceipts: false });
    expect((await history(id)).body.items[0].status).toBe('Read');
  });
  it('search normalizes Arabic prefixes, requires all words and never marks read', async () => {
    const { id } = await conversation();
    await send(id, lead, 'إنشاء التصميم الجديد رقم ١٢٣').expect(201);
    await send(id, lead, 'another unrelated message').expect(201);
    const result = await request(api())
      .get('/messages/search')
      .query({ keyword: 'انشا التص 123' })
      .set(auth(client))
      .expect(200);
    expect(result.body.total).toBe(1);
    expect(
      (await request(api()).get('/conversations').set(auth(client))).body
        .totalUnread,
    ).toBe(2);
    await request(api())
      .post(`/conversations/${id}/read`)
      .set(auth(client))
      .send({ messageIds: [result.body.items[0].messageId] });
    expect(
      (await request(api()).get('/conversations').set(auth(client))).body
        .totalUnread,
    ).toBe(1);
  });
  it('team join boundary hides past text/files/search and removal denies all team-chat history', async () => {
    const tid = await team([lead.id, member.id]),
      id = `team:${tid}`;
    await send(id, lead, 'Private before joining').expect(201);
    const joined = domainEvent(tid, third.id, 'member-joined', third.id);
    await teams.updateOne(
      { _id: tid },
      {
        $push: { members: third.id, domainEvents: joined },
        $inc: { revision: 1 },
      },
    );
    await send(id, lead, 'Visible after joining').expect(201);
    const result = await history(id, third).expect(200);
    expect(
      result.body.items.some((m: any) => m.text === 'Private before joining'),
    ).toBe(false);
    expect(
      result.body.items.some((m: any) => m.text === 'Visible after joining'),
    ).toBe(true);
    await request(api())
      .get('/messages/search')
      .query({ keyword: 'Private', conversationId: id })
      .set(auth(third))
      .expect(200)
      .expect((r) => expect(r.body.total).toBe(0));
    await removeMember(tid, third.id);
    await history(id, third).expect(404);
  });
  it('departed selected project member sees a frozen text history but not new messages', async () => {
    const tid = await team(),
      { id } = await conversation(tid);
    await send(id, member, 'Before departure').expect(201);
    await removeMember(tid, member.id);
    await send(id, client, 'After departure').expect(201);
    const result = await history(id, member).expect(200);
    expect(
      result.body.items.some((r: any) => r.text === 'Before departure'),
    ).toBe(true);
    expect(
      result.body.items.some((r: any) => r.text === 'After departure'),
    ).toBe(false);
    await send(id, member).expect(403);
  });
  it('Inactive team is read-only and disbanded members retain frozen chat', async () => {
    const tid = await team(),
      id = `team:${tid}`;
    await send(id).expect(201);
    const event = domainEvent(tid, lead.id, 'team-disbanded', undefined, [
      lead.id,
      member.id,
      third.id,
    ]);
    await teams.updateOne(
      { _id: tid },
      {
        $set: { live: false, status: 'Disbanded', members: [] },
        $push: { domainEvents: event },
        $inc: { revision: 1 },
      },
    );
    const result = await history(id).expect(200);
    expect(result.body.readOnly).toBe(true);
    await send(id).expect(403);
    await history(id, await identity()).expect(404);
  });
  it('Closed project retains history and forbids text or attachments', async () => {
    const { id, projectId } = await conversation();
    await send(id).expect(201);
    await request(api())
      .post(`/projects/${projectId}/close`)
      .set(auth(client))
      .send({ outcome: 'Completed', confirm: true })
      .expect(200);
    await history(id).expect(200);
    await send(id).expect(403);
    expect(
      (await request(api()).get('/conversations?tab=Closed').set(auth())).body
        .items[0].id,
    ).toBe(id);
  });
  it('safe files-only messages stream privately, count unread, and hide storage keys', async () => {
    const { id } = await conversation(),
      r = await request(api())
        .post(`/conversations/${id}/messages`)
        .set(auth())
        .field('requestId', randomUUID())
        .attach('files', Buffer.from('Project reference text'), {
          filename: 'notes.txt',
          contentType: 'text/plain',
        })
        .expect(201),
      file = r.body.message.files[0];
    expect(JSON.stringify(r.body)).not.toContain('private/chat');
    expect(file.filename).toBe('notes.txt');
    await request(api()).get(file.downloadPath).expect(401);
    await request(api()).get(file.downloadPath).set(auth(member)).expect(404);
    await request(api())
      .get(file.downloadPath)
      .set(auth(client))
      .expect(200)
      .expect('Cache-Control', 'private, no-store');
    expect(
      (
        await request(api()).get('/notifications').set(auth(client))
      ).body.items.some((n: any) => n.kind.startsWith('chat')),
    ).toBe(false);
    expect(
      (await request(api()).get('/conversations').set(auth(client))).body
        .totalUnread,
    ).toBe(1);
  });
  it('image preview is generated and original is downloadable without a public URL', async () => {
    const { id } = await conversation(),
      image = await sharp({
        create: { width: 20, height: 20, channels: 3, background: 'red' },
      })
        .png()
        .toBuffer();
    const r = await request(api())
      .post(`/conversations/${id}/messages`)
      .set(auth())
      .field('requestId', randomUUID())
      .attach('files', image, 'picture.png')
      .expect(201);
    await request(api())
      .get(r.body.message.files[0].previewPath)
      .set(auth(client))
      .expect(200)
      .expect('Content-Type', /image\/webp/);
  });
  it('scanner failure delivers no message or object and suspension denies downloads/search', async () => {
    const { id } = await conversation();
    vi.spyOn(app.get(ClamAvService), 'scan').mockRejectedValueOnce(
      apiError(503, 'PROJECT_SCAN_UNAVAILABLE'),
    );
    await request(api())
      .post(`/conversations/${id}/messages`)
      .set(auth())
      .field('requestId', randomUUID())
      .attach('files', Buffer.from('text'), 'note.txt')
      .expect(503);
    expect(await chat().messages.countDocuments({ roomId: id })).toBe(0);
    await users.updateOne(
      { _id: lead.id },
      { $set: { status: UserStatus.Suspended } },
    );
    await send(id).expect(403);
    await request(api())
      .get('/messages/search?keyword=text')
      .set(auth())
      .expect(403);
    await request(api()).get('/notifications').set(auth()).expect(200);
  });
  it('notification center combines sources, preserves language/read state, expires90 days and marks unloaded rows', async () => {
    const activity = app.get(ActivityService).notifications;
    for (let i = 0; i < 25; i++)
      await activity.create({
        _id: randomUUID(),
        userId: lead.id,
        kind: 'test',
        message: { en: 'Hello', ar: 'مرحبًا' },
        link: '/projects/missing',
        createdAt: new Date(),
      });
    await activity.create({
      _id: randomUUID(),
      userId: lead.id,
      kind: 'old',
      message: { en: 'Old', ar: 'قديم' },
      link: '/',
      createdAt: new Date(Date.now() - 91 * 86400000),
    });
    const r = await request(api())
      .get('/notifications?language=ar')
      .set(auth())
      .expect(200);
    expect(r.body.total).toBe(25);
    expect(r.body.items).toHaveLength(20);
    expect(r.body.items[0].text).toBe('مرحبًا');
    await request(api()).put('/notifications/read-all').set(auth()).expect(200);
    expect(
      (await request(api()).get('/notifications').set(auth())).body.unread,
    ).toBe(0);
    await request(api())
      .put(
        `/notifications/${encodeURIComponent(r.body.items[0].id)}/read-state`,
      )
      .set(auth())
      .send({ read: false })
      .expect(200);
    expect(
      (await request(api()).get('/notifications?filter=Unread').set(auth()))
        .body.total,
    ).toBe(1);
    await request(api())
      .put(
        `/notifications/${encodeURIComponent(r.body.items[0].id)}/read-state`,
      )
      .set(auth(member))
      .send({ read: true })
      .expect(404);
  });

  it('respects the ten Pending invitation limit under concurrency and lists disabled options', async () => {
    const id = await project();
    const targets = [];
    for (let n = 0; n < 11; n++) targets.push(await identity());
    const responses = await Promise.all(targets.map((who) => invite(id, who)));
    expect(responses.filter((r) => r.status === 201)).toHaveLength(10);
    expect(responses.filter((r) => r.status === 409)).toHaveLength(1);
    const options = await request(api())
      .get('/project-invitations/options')
      .query({ type: 'Individual', targetId: targets[0]!.id })
      .set(auth(client))
      .expect(200);
    expect(options.body.items[0].canInvite).toBe(false);
  });
  it('rechecks running capacity at acceptance but still permits declining', async () => {
    for (let n = 0; n < 3; n++) {
      const owner = await identity(UserRole.Client),
        id = await project(owner);
      const i = await request(api())
        .post(`/projects/${id}/invitations`)
        .set(auth(owner))
        .send({
          type: 'Individual',
          targetId: lead.id,
          message: 'Please work with us on this project.',
        })
        .expect(201);
      await respond(i.body.invitation.id).expect(200);
    }
    const id = await project(),
      i = (await invite(id).expect(201)).body.invitation.id;
    await respond(i).expect(409);
    await respond(i, lead, 'Decline').expect(200);
    expect((await direct().invitations.findById(i).lean())?.status).toBe(
      'Declined',
    );
    expect(
      (await catalogs.findOne({ 'projects.id': id }).lean())?.projects.find(
        (p) => p.id === id,
      )?.status,
    ).toBe('Open');
  });
  it('migrates the first acceptance message once and pages/reconnects deterministically', async () => {
    const projectId = await project(),
      a = (await submit(projectId)).body.application.id,
      r = await accept(a, client, { message: 'Welcome message' }).expect(200),
      id = r.body.conversationId;
    await history(id).expect(200);
    await history(id).expect(200);
    expect(await chat().messages.countDocuments({ roomId: id })).toBe(1);
    for (let n = 0; n < 35; n++)
      await chat().messages.create({
        _id: randomUUID(),
        roomId: id,
        senderId: lead.id,
        senderName: 'Test',
        text: `History ${n}`,
        seq: n + 2,
        createdAt: new Date(),
        requestId: randomUUID(),
        fingerprint: 'fixture',
        kind: 'Text',
        files: [],
        recipientIds: [client.id],
        pending: false,
        normalizedTokens: ['history'],
      });
    const latest = await history(id).expect(200);
    expect(latest.body.items).toHaveLength(30);
    expect(latest.body.items[0].sequence).toBe(7);
    const older = await history(id, lead, '?before=7').expect(200);
    expect(older.body.items).toHaveLength(6);
    expect(older.body.items[0].text).toBe('Welcome message');
    const after = await history(id, lead, '?after=32').expect(200);
    expect(after.body.items.map((m: any) => m.sequence)).toEqual([
      33, 34, 35, 36,
    ]);
  });
  it('group read status waits for every selected current recipient and info is sender-only', async () => {
    const tid = await team(),
      { id } = await conversation(tid),
      r = await send(id, client, 'Group read test').expect(201),
      mid = r.body.message.id;
    await request(api())
      .post(`/conversations/${id}/read`)
      .set(auth())
      .send({ messageIds: [mid] })
      .expect(200);
    expect((await history(id, client)).body.items[0].status).toBe('Sent');
    await request(api())
      .post(`/conversations/${id}/delivered`)
      .set(auth(member))
      .send({ messageIds: [mid] })
      .expect(200);
    expect((await history(id, client)).body.items[0].status).toBe('Delivered');
    await request(api())
      .post(`/conversations/${id}/read`)
      .set(auth(member))
      .send({ messageIds: [mid] })
      .expect(200);
    expect((await history(id, client)).body.items[0].status).toBe('Read');
    await request(api())
      .get(`/conversations/${id}/messages/${mid}/info`)
      .set(auth())
      .expect(403);
    const info = await request(api())
      .get(`/conversations/${id}/messages/${mid}/info`)
      .set(auth(client))
      .expect(200);
    expect(info.body.readBy).toBe(2);
    expect(info.body.total).toBe(2);
  });
  it('read acknowledgments cannot mark messages in another room', async () => {
    const first = await conversation(),
      second = await conversation(),
      mid = (await send(first.id)).body.message.id;
    await request(api())
      .post(`/conversations/${second.id}/read`)
      .set(auth(client))
      .send({ messageIds: [mid] })
      .expect(200);
    expect(
      await chat().receipts.countDocuments({
        messageId: mid,
        seenAt: { $exists: true },
      }),
    ).toBe(0);
  });
  it('search filters filename only, sender and dates with explicit private authorization', async () => {
    const { id } = await conversation();
    await request(api())
      .post(`/conversations/${id}/messages`)
      .set(auth())
      .field('requestId', randomUUID())
      .field('text', 'different caption')
      .attach('files', Buffer.from('text'), 'invoice-march.txt')
      .expect(201);
    const result = await request(api())
      .get('/messages/search')
      .query({
        keyword: 'invoice',
        filesOnly: true,
        conversationId: id,
        senderId: lead.id,
      })
      .set(auth(client))
      .expect(200);
    expect(result.body.total).toBe(1);
    await request(api())
      .get('/messages/search')
      .query({ keyword: 'different', filesOnly: true, conversationId: id })
      .set(auth(client))
      .expect(200)
      .expect((r) => expect(r.body.total).toBe(0));
    await request(api())
      .get('/messages/search')
      .query({ keyword: 'invoice', conversationId: id })
      .set(auth(member))
      .expect(404);
    await request(api())
      .get('/messages/search')
      .query({
        keyword: 'invoice',
        from: '2026-02-01T00:00:00Z',
        to: '2026-01-01T00:00:00Z',
      })
      .set(auth())
      .expect(400);
  });
  it('search applies30 per-minute limit independently of message limits', async () => {
    for (let n = 0; n < 30; n++)
      await request(api())
        .get('/messages/search?keyword=hello')
        .set(auth())
        .expect(200);
    await request(api())
      .get('/messages/search?keyword=hello')
      .set(auth())
      .expect(429);
  });
  it('inactive team chat returns Active after a second member joins', async () => {
    const tid = await team([lead.id]),
      id = `team:${tid}`;
    expect((await history(id).expect(200)).body.readOnly).toBe(true);
    await send(id).expect(403);
    await teams.updateOne(
      { _id: tid },
      {
        $set: { status: 'Active' },
        $push: {
          members: member.id,
          domainEvents: domainEvent(tid, member.id, 'member-joined', member.id),
        },
        $inc: { revision: 1 },
      },
    );
    await send(id).expect(201);
  });
  it('departed participant cannot download even an attachment they sent', async () => {
    const tid = await team(),
      { id } = await conversation(tid);
    const result = await request(api())
      .post(`/conversations/${id}/messages`)
      .set(auth(member))
      .field('requestId', randomUUID())
      .attach('files', Buffer.from('text'), 'my.txt')
      .expect(201);
    await removeMember(tid, member.id);
    await request(api())
      .get(result.body.message.files[0].downloadPath)
      .set(auth(member))
      .expect(403);
    await request(api())
      .get(result.body.message.files[0].downloadPath)
      .set(auth(client))
      .expect(200);
  });
  it('bounds storage quota and cleans uploaded bytes when a final send fails', async () => {
    const { id } = await conversation();
    await history(id);
    await chat().rooms.updateOne({ _id: id }, { $set: { bytes: 524287999 } });
    await request(api())
      .post(`/conversations/${id}/messages`)
      .set(auth())
      .field('requestId', randomUUID())
      .attach('files', Buffer.from('larger than one byte'), 'quota.txt')
      .expect(409);
    expect(await chat().messages.countDocuments({ roomId: id })).toBe(0);
    expect(
      (await app.get(S3_DISK).list({ prefix: 'private/chat/' })).entries,
    ).toHaveLength(0);
  });
  it('can upload privately to a team room whose external ID contains a colon', async () => {
    const id = `team:${await team()}`;
    const result = await request(api())
      .post(`/conversations/${encodeURIComponent(id)}/messages`)
      .set(auth())
      .field('requestId', randomUUID())
      .attach('files', Buffer.from('team file'), 'team.txt')
      .expect(201);
    await request(api())
      .get(result.body.message.files[0].downloadPath)
      .set(auth(member))
      .expect(200);
  });
  it('revoking a session prevents further socket writes on an existing connection', async () => {
    const { id } = await conversation(),
      socket = await connect();
    const disconnected = new Promise<void>((resolve) =>
      socket.once('disconnect', () => resolve()),
    );
    await request(api()).post('/auth/logout').set(auth()).send({}).expect(200);
    await disconnected;
    expect(socket.connected).toBe(false);
    expect(await chat().messages.countDocuments({ roomId: id })).toBe(0);
  });
  it('opening a missing or forbidden notification target preserves its record', async () => {
    await app.get(ActivityService).notifications.create({
      _id: 'missing',
      userId: lead.id,
      kind: 'project-test',
      message: { en: 'Changed', ar: 'تحديث' },
      link: '/projects/no-such-project',
      createdAt: new Date(),
    });
    const r = await request(api())
      .post('/notifications/activity%3Amissing/open')
      .set(auth())
      .expect(200);
    expect(r.body.available).toBe(false);
    expect(
      (await request(api()).get('/notifications').set(auth())).body.total,
    ).toBe(1);
  });
  it('a real project publication appears in the owner center and opening its list does not read it', async () => {
    await project();
    const first = await request(api())
      .get('/notifications')
      .set(auth(client))
      .expect(200);
    expect(
      first.body.items.some((n: any) => n.kind === 'project-published'),
    ).toBe(true);
    const second = await request(api()).get('/notifications').set(auth(client));
    expect(second.body.unread).toBe(first.body.unread);
  });
  it('documents every new HTTP request and keeps Socket.IO transport outside OpenAPI routes', async () => {
    const doc = (await request(api()).get('/api/docs-json').expect(200)).body;
    expect(
      doc.paths['/applications/{id}/reject'].post.requestBody.content[
        'application/json'
      ].schema.$ref,
    ).toContain('RejectApplicationRequest');
    expect(
      doc.paths['/conversations/{id}/messages'].post.requestBody.content[
        'multipart/form-data'
      ].schema.properties.files.maxItems,
    ).toBe(5);
    expect(
      doc.paths['/messages/search'].get.parameters.some(
        (p: any) => p.name === 'keyword',
      ),
    ).toBe(true);
    expect(
      doc.paths['/project-invitations/{id}/respond'].post.requestBody.content[
        'application/json'
      ].schema.$ref,
    ).toContain('DirectInvitationResponseRequest');
  });

  it('accepts a bounded ZIP of allowed documents and refuses executable or nested archives', async () => {
    const files = app.get(ChatFilesService);
    await expect(
      files.validate({
        originalname: 'documents.zip',
        buffer: storedZip([
          { name: 'readme.txt', body: Buffer.from('safe text') },
        ]),
      }),
    ).resolves.toMatchObject({ contentType: 'application/zip' });
    for (const name of ['payload.exe', 'script.js', 'inner.zip'])
      await expect(
        files.validate({
          originalname: 'documents.zip',
          buffer: storedZip([{ name, body: Buffer.from('fake executable') }]),
        }),
      ).rejects.toThrow();
  });
  it('rejects an entire multi-file message when one scan fails, with no partial delivery', async () => {
    const { id } = await conversation();
    vi.spyOn(app.get(ClamAvService), 'scan')
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(apiError(400, 'PROJECT_FILE_UNSAFE'));
    await request(api())
      .post(`/conversations/${id}/messages`)
      .set(auth())
      .field('requestId', randomUUID())
      .attach('files', Buffer.from('first'), 'first.txt')
      .attach('files', Buffer.from('unsafe'), 'second.txt')
      .expect(400);
    expect(await chat().messages.countDocuments({ roomId: id })).toBe(0);
    expect(
      (await app.get(S3_DISK).list({ prefix: 'private/chat/' })).entries,
    ).toHaveLength(0);
  });
  it('leaving and immediately rejoining the team never restores a departed project assignment', async () => {
    const tid = await team(),
      { id } = await conversation(tid);
    await send(id, member, 'Before leaving').expect(201);
    await removeMember(tid, member.id);
    await teams.updateOne(
      { _id: tid },
      {
        $push: {
          members: member.id,
          domainEvents: domainEvent(tid, member.id, 'member-joined', member.id),
        },
        $inc: { revision: 1 },
      },
    );
    await send(id, client, 'After the departure').expect(201);
    await send(id, member, 'Cannot regain project chat').expect(403);
    const result = await history(id, member).expect(200);
    expect(
      result.body.items.some((m: any) => m.text === 'After the departure'),
    ).toBe(false);
  });
  it('a join on an identical timestamp never exposes a prior member-only message', async () => {
    const tid = await team([lead.id, member.id]),
      id = `team:${tid}`,
      sent = await send(id, lead, 'Secret from before joining').expect(201);
    const event = {
      ...domainEvent(tid, third.id, 'member-joined', third.id),
      createdAt: new Date(sent.body.message.createdAt),
    };
    await teams.updateOne(
      { _id: tid },
      {
        $push: { members: third.id, domainEvents: event },
        $inc: { revision: 1 },
      },
    );
    const result = await history(id, third).expect(200);
    expect(
      result.body.items.some((m: any) => m.id === sent.body.message.id),
    ).toBe(false);
  });
});
