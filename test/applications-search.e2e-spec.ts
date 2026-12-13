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

describe('US38-US45 real transactions and HTTP', () => {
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
              SAVED_SEARCH_ALERT_TIME: '09:00',
              SAVED_SEARCH_ALERT_TIMEZONE: 'Africa/Cairo',
            }),
          ],
        }),
        MongooseModule.forRoot(mongo.getUri()),
        ApplicationsModule,
        SavedSearchModule,
      ],
    })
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
  beforeEach(async () => {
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
    await app?.close();
    await mongo?.stop();
  }, 30000);
  it('submits a private application, locks engagement, updates real counts and sends durable mail', async () => {
    const id = await project(),
      response = await submit(id).expect(201),
      applicationId = response.body.application.id;
    expect(response.body.application).toMatchObject({
      status: 'Pending',
      coverMessage: body.coverMessage,
    });
    const own = await request(api())
      .get(`/projects/${id}`)
      .set(auth(client))
      .expect(200);
    expect(own.body.project).toMatchObject({
      pendingApplicationCount: 1,
      engagementTypeLocked: true,
    });
    expect(
      (await request(api()).get(`/projects/${id}`)).body.project
        .pendingApplicationCount,
    ).toBeUndefined();
    await request(api())
      .get(`/applications/${applicationId}`)
      .set(auth(member))
      .expect(404);
    expect(
      (await request(api()).get('/applications/me').set(auth())).body.counters
        .individual.pending,
    ).toBe(1);
    await app.get(ActivityService).drain();
    expect(mail.sendActivityEmail).toHaveBeenCalledWith(
      client.email,
      'application',
      expect.any(String),
      expect.stringMatching(/^http:\/\/localhost:4300\/projects\//),
      'application-submitted',
    );
    await submit(id).expect(409);
  });
  it.each(['', 'short', 'a'.repeat(1501)])(
    'validates cover message length %s',
    async (coverMessage) => {
      await submit(await project(), lead, { coverMessage }).expect(400);
      expect(await applications.countDocuments()).toBe(0);
    },
  );
  it.each([
    { amount: 0, currency: 'USD' },
    { amount: -1, currency: 'EGP' },
    { amount: 10 },
    { amount: 'bad', currency: 'USD' },
  ])('validates proposed budget %j', async (proposedBudget) => {
    await submit(await project(), lead, { proposedBudget }).expect(400);
  });
  it('rejects Clients, incomplete Developers and mismatched engagement without data writes', async () => {
    const id = await project(client, 'Team'),
      incomplete = await identity(UserRole.Developer, false);
    await submit(id, client).expect(403);
    await submit(id, incomplete).expect(403);
    await submit(id).expect(409);
    expect(await applications.countDocuments()).toBe(0);
  });
  it('serializes six simultaneous individual submissions at the pending-five limit', async () => {
    const ids = [];
    for (let i = 0; i < 3; i++) {
      const owner = await identity(UserRole.Client);
      ids.push(await project(owner), await project(owner));
    }
    const results = await Promise.all(ids.map((id) => submit(id)));
    expect(results.filter((v) => v.status === 201)).toHaveLength(5);
    expect(results.filter((v) => v.status === 409)).toHaveLength(1);
    expect(await applications.countDocuments({ status: 'Pending' })).toBe(5);
  }, 30000);
  it('withdrawal keeps history, permits reapplication, and does not unlock engagement', async () => {
    const id = await project(),
      first = await submit(id).expect(201);
    await request(api())
      .post(`/applications/${first.body.application.id}/withdraw`)
      .set(auth())
      .send({ confirm: true, reason: 'My availability changed' })
      .expect(200);
    const next = await submit(id).expect(201);
    expect(next.body.application.id).not.toBe(first.body.application.id);
    expect(await applications.countDocuments({ projectId: id })).toBe(2);
    const old = await request(api())
      .get(`/applications/${first.body.application.id}`)
      .set(auth(client))
      .expect(200);
    expect(old.body.application.reason).toBe('My availability changed');
    expect(
      (await request(api()).get(`/projects/${id}`).set(auth(client))).body
        .project.engagementTypeLocked,
    ).toBe(true);
  });
  it.each(['https://example.com', '<b>Reason</b>', 'a'.repeat(301)])(
    'rejects unsafe/long withdrawal reason',
    async (reason) => {
      const submitted = await submit(await project()).expect(201);
      await request(api())
        .post(`/applications/${submitted.body.application.id}/withdraw`)
        .set(auth())
        .send({ confirm: true, reason })
        .expect(400);
      expect(
        (await applications.findById(submitted.body.application.id))?.status,
      ).toBe('Pending');
    },
  );
  it('accepts one applicant atomically, rejects competitors and creates the actual first conversation message', async () => {
    const id = await project(),
      first = await submit(id).expect(201),
      second = await submit(id, member).expect(201);
    const result = await accept(first.body.application.id, client, {
      message: 'Welcome aboard',
    }).expect(200);
    expect(
      (await applications.findById(second.body.application.id))?.status,
    ).toBe('Rejected');
    expect((await catalogs.findById(client.id))?.projects[0].status).toBe(
      'In Progress',
    );
    const conversation = await request(api())
      .get(`/conversations/${result.body.conversationId}`)
      .set(auth())
      .expect(200);
    expect(conversation.body).toMatchObject({
      messagingAvailable: false,
      conversation: {
        firstMessage: { text: 'Welcome aboard' },
        readOnly: false,
      },
    });
    await request(api())
      .get(`/conversations/${result.body.conversationId}`)
      .set(auth(member))
      .expect(404);
    await accept(second.body.application.id).expect(409);
  });
  it('allows individual and team submission together but accepts only one and counts chosen participants', async () => {
    const id = await project(),
      teamId = await team(),
      individual = await submit(id).expect(201),
      group = await submitTeam(id, teamId, [lead.id, member.id]).expect(201);
    await accept(group.body.application.id).expect(200);
    expect(
      (await applications.findById(individual.body.application.id))?.status,
    ).toBe('Rejected');
    const stored = (await catalogs.findById(client.id))!.projects[0];
    expect(stored.activeParticipantIds).toEqual([lead.id, member.id]);
    expect(stored.activeParticipantIds).not.toContain(third.id);
    expect((await teams.findById(teamId))?.runningProjectIds).toEqual([id]);
    await request(api())
      .get(`/applications/${group.body.application.id}`)
      .set(auth(third))
      .expect(404);
  });
  it('accept-versus-withdraw and accept-versus-accept races have one winner', async () => {
    const id = await project(),
      first = await submit(id).expect(201),
      second = await submit(id, member).expect(201);
    const results = await Promise.all([
      accept(first.body.application.id),
      accept(second.body.application.id),
    ]);
    expect(results.map((v) => v.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
    expect(await conversations.countDocuments({ projectId: id })).toBe(1);
    const owner = await identity(UserRole.Client),
      nextProject = await project(owner),
      pending = await submit(nextProject, third).expect(201);
    const competing = await Promise.all([
      accept(pending.body.application.id, owner),
      request(api())
        .post(`/applications/${pending.body.application.id}/withdraw`)
        .set(auth(third))
        .send({ confirm: true }),
    ]);
    expect(competing.map((v) => v.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
  });
  it('rolls every business write back when conversation persistence fails', async () => {
    const id = await project(),
      first = await submit(id).expect(201),
      second = await submit(id, member).expect(201);
    vi.spyOn(conversations, 'create').mockRejectedValueOnce(
      new Error('storage failure'),
    );
    await accept(first.body.application.id).expect(503);
    expect((await catalogs.findById(client.id))?.projects[0].status).toBe(
      'Open',
    );
    expect(
      await applications.countDocuments({ projectId: id, status: 'Pending' }),
    ).toBe(2);
    expect(await conversations.countDocuments()).toBe(0);
    expect(
      await app
        .get(ActivityService)
        .tasks.countDocuments({ kind: 'application-accepted' }),
    ).toBe(0);
    expect(second.body.application.id).toBeTruthy();
  });
  it('counts multiple running projects from one Client and prevents overbooking the last slot across Clients', async () => {
    const owner = await identity(UserRole.Client),
      one = await project(owner),
      two = await project(owner);
    await catalogs.updateOne(
      { _id: owner.id },
      {
        $set: {
          'projects.0.status': 'In Progress',
          'projects.0.historicalParticipantIds': [lead.id],
          'projects.1.status': 'In Progress',
          'projects.1.historicalParticipantIds': [lead.id],
        },
      },
    );
    const other = await identity(UserRole.Client),
      a = await project(client),
      b = await project(other),
      appA = await submit(a).expect(201),
      appB = await submit(b).expect(201);
    const results = await Promise.all([
      accept(appA.body.application.id),
      accept(appB.body.application.id, other),
    ]);
    expect(results.map((v) => v.status).sort((x, y) => x - y)).toEqual([
      200, 409,
    ]);
    expect(one).not.toBe(two);
    const eligibility = await request(api())
      .get(
        `/projects/${results[0].status === 200 ? b : a}/application-eligibility`,
      )
      .set(auth())
      .expect(200);
    expect(eligibility.body.individual.runningProjects).toBe(3);
  });
  it('US64 retains suspended participants and withdraws only after actual departures leave fewer than two', async () => {
    const id = await project(),
      teamId = await team(),
      submitted = await submitTeam(id, teamId, [
        lead.id,
        member.id,
        third.id,
      ]).expect(201);
    await users.updateOne(
      { _id: third.id },
      { $set: { status: UserStatus.Suspended } },
    );
    await app.get(ApplicationsService).reconcile();
    expect(
      (await applications.findById(submitted.body.application.id))
        ?.participantIds,
    ).toEqual([lead.id, member.id, third.id]);
    await teams.updateOne({ _id: teamId }, { $pull: { members: member.id } });
    await app.get(ApplicationsService).reconcile();
    expect(
      (await applications.findById(submitted.body.application.id))?.status,
    ).toBe('Pending');
    await teams.updateOne({ _id: teamId }, { $pull: { members: third.id } });
    await app.get(ApplicationsService).reconcile();
    expect(
      (await applications.findById(submitted.body.application.id))?.status,
    ).toBe('Withdrawn');
    expect(
      (await request(api()).get('/applications/me').set(auth())).body.counters
        .teams[0].pending,
    ).toBe(0);
  });
  it('owner review marks seen, hides all contact fields, and supports budget currency groups', async () => {
    const id = await project(),
      a = await submit(id, lead, {
        proposedBudget: { amount: 300, currency: 'USD' },
      }).expect(201);
    await submit(id, member, {
      proposedBudget: { amount: 20, currency: 'EGP' },
    }).expect(201);
    await submit(id, third).expect(201);
    let list = await request(api())
      .get(`/projects/${id}/applications`)
      .set(auth(client))
      .query({ sort: 'lowest-budget' })
      .expect(200);
    expect(list.body.items[0]).toMatchObject({
      isNew: true,
      proposedBudget: { currency: 'USD' },
    });
    expect(list.body.items[2].proposedBudget).toBeUndefined();
    expect(JSON.stringify(list.body)).not.toMatch(
      /@example.com|passwordHash|actorKey|originalParticipantIds/,
    );
    await request(api())
      .get(`/applications/${a.body.application.id}`)
      .set(auth(client))
      .expect(200);
    list = await request(api())
      .get(`/projects/${id}/applications`)
      .set(auth(client))
      .expect(200);
    expect(
      list.body.items.find(
        (v: { id: string }) => v.id === a.body.application.id,
      ).isNew,
    ).toBe(false);
    await request(api())
      .get(`/projects/${id}/applications`)
      .set(auth())
      .expect(403);
  });
  it('project closure changes Pending applications to Project Closed and frees limits without duplicate notices', async () => {
    const id = await project(),
      a = await submit(id).expect(201);
    await request(api())
      .post(`/projects/${id}/close`)
      .set(auth(client))
      .send({ confirm: true, outcome: 'Cancelled' })
      .expect(200);
    await app.get(ProjectsService).drain();
    expect((await applications.findById(a.body.application.id))?.status).toBe(
      'Project Closed',
    );
    expect(
      (await request(api()).get('/applications/me').set(auth())).body.counters
        .individual.pending,
    ).toBe(0);
    expect(
      await app.get(ActivityService).tasks.countDocuments({
        kind: 'application-project-closed',
        userId: lead.id,
      }),
    ).toBe(1);
  });
  it('typeahead matches normalized name word prefixes, groups three each and hides ineligible entities', async () => {
    await users.updateOne(
      { _id: lead.id },
      { $set: { fullName: 'أَحْمـد حسن' } },
    );
    await users.updateOne(
      { _id: member.id },
      { $set: { fullName: 'Ahmed Hassan' } },
    );
    await users.updateOne(
      { _id: third.id },
      { $set: { fullName: 'Hassan Suspended', status: UserStatus.Suspended } },
    );
    await project(client, 'Either', 'Hassan public project');
    let results = await request(api())
      .get('/search/suggestions')
      .query({ keyword: 'has' })
      .expect(200);
    expect(
      results.body.groups.Developers.map((v: { id: string }) => v.id),
    ).toEqual([member.id]);
    expect(results.body.groups.Projects).toHaveLength(1);
    results = await request(api())
      .get('/search/suggestions')
      .query({ keyword: 'احمد' })
      .expect(200);
    expect(results.body.groups.Developers[0].id).toBe(lead.id);
    expect(
      (
        await request(api())
          .get('/search/suggestions')
          .query({ keyword: 'assan' })
      ).body.groups.Developers,
    ).toEqual([]);
    await request(api())
      .get('/search/suggestions')
      .query({ keyword: 'a' })
      .expect(400);
    const rateTime = Date.now(),
      clock = vi.spyOn(Date, 'now').mockReturnValue(rateTime);
    try {
      const responses = [];
      for (let i = 0; i < 15; i++)
        responses.push(
          await request(api())
            .get('/search/suggestions')
            .query({ keyword: 'ah' }),
        );
      expect(responses.some((v) => v.status === 429)).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });
  const query = {
    type: 'Developers',
    keyword: '',
    skills: ['nestjs'],
    sort: 'most-experienced',
  };
  const save = (
    who = client,
    name = 'Backend search',
    extra: Record<string, unknown> = {},
  ) =>
    request(api())
      .post('/saved-searches')
      .set(auth(who))
      .send({ name, query, alerts: true, ...extra });
  it('saves canonical search state, rejects duplicates and enforces ten even under concurrency', async () => {
    const result = await save().expect(201),
      id = result.body.search.id;
    expect(
      (await request(api()).get(`/saved-searches/${id}/open`).set(auth(client)))
        .body.results.sort,
    ).toBe('most-experienced');
    await save(client, 'Different label', {
      query: { ...query, page: 2, skills: ['nestjs'] },
    }).expect(409);
    await request(api())
      .get(`/saved-searches/${id}/open`)
      .set(auth())
      .expect(404);
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        save(client, `Search ${i}`, {
          query: { ...query, keyword: `word${i}` },
        }),
      ),
    );
    expect(responses.filter((v) => v.status === 201)).toHaveLength(9);
    expect(
      (await request(api()).get('/saved-searches').set(auth(client))).body
        .count,
    ).toBe(10);
  }, 30000);
  it('daily digest excludes initial matches and counts old profiles that newly match, once per day', async () => {
    await users.updateOne(
      { _id: member.id },
      { $set: { 'developerProfile.skills': ['mongodb'] } },
    );
    const saved = await save().expect(201),
      service = app.get(SavedSearchService),
      id = saved.body.search.id;
    await service.searches.updateOne(
      { _id: id },
      {
        $set: {
          createdAt: new Date('2026-01-01'),
          baselineAt: new Date('2026-01-01'),
        },
      },
    );
    await users.updateOne(
      { _id: member.id },
      { $set: { 'developerProfile.skills': ['nestjs'] } },
    );
    await Promise.all([
      service.runDue(new Date('2026-11-08T07:00:00Z')),
      service.runDue(new Date('2026-11-08T07:00:00Z')),
    ]);
    const task = await app
      .get(ActivityService)
      .tasks.findOne({ kind: 'saved-search-digest' })
      .lean();
    expect(task?.message.en).toContain('1 new results');
    expect(
      await app
        .get(ActivityService)
        .tasks.countDocuments({ kind: 'saved-search-digest' }),
    ).toBe(1);
    await service.runDue(new Date('2026-11-09T07:00:00Z'));
    expect(
      await app
        .get(ActivityService)
        .tasks.countDocuments({ kind: 'saved-search-digest' }),
    ).toBe(1);
    await app.get(ActivityService).drain();
    expect(mail.sendActivityEmail).toHaveBeenCalledWith(
      client.email,
      'saved-search',
      expect.any(String),
      expect.stringContaining('/saved-searches/'),
      'saved-search-digest',
    );
  });
  it('alerts off/re-enable resets baseline and cancels queued obsolete digests', async () => {
    const saved = await save().expect(201),
      id = saved.body.search.id,
      service = app.get(SavedSearchService);
    await service.searches.updateOne(
      { _id: id },
      { $set: { baselineAt: new Date('2026-01-01') } },
    );
    await identity();
    await service.runDue(new Date('2026-11-08T07:00:00Z'));
    await request(api())
      .patch(`/saved-searches/${id}/alerts`)
      .set(auth(client))
      .send({ alerts: false })
      .expect(200);
    await app.get(ActivityService).drain();
    expect(mail.sendActivityEmail).not.toHaveBeenCalled();
    await identity();
    await request(api())
      .patch(`/saved-searches/${id}/alerts`)
      .set(auth(client))
      .send({ alerts: true })
      .expect(200);
    await service.searches.updateOne(
      { _id: id },
      { $set: { baselineAt: new Date('2026-01-01') } },
    );
    await service.runDue(new Date('2026-11-09T07:00:00Z'));
    expect(
      await app
        .get(ActivityService)
        .tasks.countDocuments({ kind: 'saved-search-digest' }),
    ).toBe(1);
    await request(api())
      .delete(`/saved-searches/${id}`)
      .set(auth(client))
      .send({ confirm: true })
      .expect(200);
    expect(await service.observations.countDocuments({ searchId: id })).toBe(0);
  });
  it('US41 serializes the team pending-three limit without consuming individual slots', async () => {
    const teamId = await team(),
      ids = [];
    for (let i = 0; i < 2; i++) {
      const owner = await identity(UserRole.Client);
      ids.push(await project(owner), await project(owner));
    }
    const results = await Promise.all(ids.map((id) => submitTeam(id, teamId)));
    expect(results.filter((v) => v.status === 201)).toHaveLength(3);
    expect(results.filter((v) => v.status === 409)).toHaveLength(1);
    const mine = await request(api())
      .get('/applications/me')
      .set(auth(member))
      .expect(200);
    expect(mine.body.counters.individual.pending).toBe(0);
    expect(mine.body.items).toHaveLength(3);
  }, 30000);
  it('US41 permits a nonparticipating Lead but excludes them from the conversation', async () => {
    const teamId = await team(),
      id = await project(),
      submitted = await submitTeam(id, teamId, [member.id, third.id]).expect(
        201,
      );
    const accepted = await accept(submitted.body.application.id).expect(200);
    await request(api())
      .get(`/applications/${submitted.body.application.id}`)
      .set(auth())
      .expect(200);
    await request(api())
      .get(`/conversations/${accepted.body.conversationId}`)
      .set(auth())
      .expect(404);
    await request(api())
      .get(`/conversations/${accepted.body.conversationId}`)
      .set(auth(member))
      .expect(200);
  });
  it('US41-US42 applies current leadership immediately for application visibility and withdrawal', async () => {
    const teamId = await team(),
      id = await project(),
      submitted = await submitTeam(id, teamId, [member.id, third.id]).expect(
        201,
      );
    await request(api())
      .post(`/teams/${teamId}/leadership`)
      .set(auth())
      .send({ memberId: member.id, confirm: true })
      .expect(200);
    await request(api())
      .post(`/applications/${submitted.body.application.id}/withdraw`)
      .set(auth())
      .send({ confirm: true })
      .expect(403);
    await request(api())
      .post(`/applications/${submitted.body.application.id}/withdraw`)
      .set(auth(member))
      .send({ confirm: true })
      .expect(200);
  });
  it('US43 keeps Accepted history after departure but makes conversation read-only immediately', async () => {
    const teamId = await team(),
      id = await project(),
      submitted = await submitTeam(id, teamId, [lead.id, member.id]).expect(
        201,
      ),
      accepted = await accept(submitted.body.application.id).expect(200);
    await request(api())
      .post(`/teams/${teamId}/leave`)
      .set(auth(member))
      .send({ confirm: true })
      .expect(200);
    await request(api())
      .get(`/applications/${submitted.body.application.id}`)
      .set(auth(member))
      .expect(200);
    const conversation = await request(api())
      .get(`/conversations/${accepted.body.conversationId}`)
      .set(auth(member))
      .expect(200);
    expect(conversation.body.conversation.readOnly).toBe(true);
    await app.get(TeamsService).drain();
    expect((await catalogs.findById(client.id))?.projects[0].status).toBe(
      'In Progress',
    );
  });
  it('US45 rechecks every member capacity and blocks a foreign Client', async () => {
    const teamId = await team(),
      id = await project(),
      submitted = await submitTeam(id, teamId, [lead.id, member.id]).expect(
        201,
      ),
      foreign = await identity(UserRole.Client);
    await accept(submitted.body.application.id, foreign).expect(403);
    for (let i = 0; i < 3; i++) {
      const owner = await identity(UserRole.Client),
        running = await project(owner);
      await catalogs.updateOne(
        { _id: owner.id, 'projects.id': running },
        {
          $set: {
            'projects.$.status': 'In Progress',
            'projects.$.historicalParticipantIds': [member.id],
          },
        },
      );
    }
    await accept(submitted.body.application.id).expect(409);
    expect(
      (await applications.findById(submitted.body.application.id))?.status,
    ).toBe('Pending');
  });
  it('US39 account deletion removes saved searches/observations and cancels pending individual applications', async () => {
    const saved = await save(lead).expect(201),
      submitted = await submit(await project()).expect(201);
    await request(api())
      .delete('/auth/account')
      .set(auth())
      .send({ currentPassword: password, confirmDeletion: true })
      .expect(200);
    expect(
      await app
        .get(SavedSearchService)
        .searches.countDocuments({ userId: lead.id }),
    ).toBe(0);
    expect(
      await app
        .get(SavedSearchService)
        .observations.countDocuments({ searchId: saved.body.search.id }),
    ).toBe(0);
    const row = await applications.findById(submitted.body.application.id);
    expect(row?.status).toBe('Withdrawn');
    expect(row?.coverMessage).toBe('[deleted]');
    expect(row?.developerId).toBeUndefined();
  });
  it('US39 runs at Cairo nine, honours email opt-out and never resends already-notified IDs', async () => {
    const saved = await save().expect(201),
      service = app.get(SavedSearchService),
      id = saved.body.search.id;
    await service.searches.updateOne(
      { _id: id },
      { $set: { baselineAt: new Date('2026-01-01') } },
    );
    const newDeveloper = await identity();
    await service.runDue(new Date('2026-11-08T06:59:00Z'));
    expect(
      await app
        .get(ActivityService)
        .tasks.countDocuments({ kind: 'saved-search-digest' }),
    ).toBe(0);
    await request(api())
      .put('/me/preferences/discovery-applications')
      .set(auth(client))
      .send({ applicationEmails: true, savedSearchEmails: false })
      .expect(200);
    await service.runDue(new Date('2026-11-08T07:00:00Z'));
    await app.get(ActivityService).drain();
    expect(mail.sendActivityEmail).not.toHaveBeenCalled();
    expect(
      await app
        .get(ActivityService)
        .notifications.countDocuments({ userId: client.id }),
    ).toBe(1);
    await users.updateOne(
      { _id: newDeveloper.id },
      { $set: { profileComplete: false } },
    );
    await service.runDue(new Date('2026-11-09T07:00:00Z'));
    await users.updateOne(
      { _id: newDeveloper.id },
      { $set: { profileComplete: true } },
    );
    await service.runDue(new Date('2026-11-10T07:00:00Z'));
    expect(
      await app
        .get(ActivityService)
        .tasks.countDocuments({ kind: 'saved-search-digest' }),
    ).toBe(1);
  });
  it('US38 returns at most three per group and does not suggest headline/skill matches', async () => {
    for (let i = 0; i < 4; i++)
      await identity(UserRole.Developer, true, `Prefix Name ${i}`);
    const results = await request(api())
      .get('/search/suggestions')
      .query({ keyword: 'prefix' })
      .expect(200);
    expect(results.body.groups.Developers).toHaveLength(3);
    const headline = await request(api())
      .get('/search/suggestions')
      .query({ keyword: 'Backend' })
      .expect(200);
    expect(headline.body.groups.Developers).toHaveLength(0);
  });
  it('US43-US44 returns unavailable historical projects read-only and paginates before exposing only own applications', async () => {
    const id = await project(),
      submitted = await submit(id).expect(201);
    await catalogs.updateOne(
      { _id: client.id },
      { $pull: { projects: { id } } },
    );
    const view = await request(api())
      .get(`/applications/${submitted.body.application.id}`)
      .set(auth())
      .expect(200);
    expect(view.body.application.project.unavailable).toBe(true);
    expect(view.body.application.actions.withdraw).toBe(false);
    const prototype = (await applications
      .findById(submitted.body.application.id)
      .lean())!;
    await applications.deleteMany({});
    await applications.insertMany(
      Array.from({ length: 12 }, (_, index) => ({
        ...prototype,
        _id: randomUUID(),
        status: 'Withdrawn',
        createdAt: new Date(Date.now() + index * 1000),
      })),
    );
    const page = await request(api())
      .get('/applications/me')
      .set(auth())
      .query({ page: 2 })
      .expect(200);
    expect(page.body).toMatchObject({ total: 12, page: 2, limit: 10 });
    expect(page.body.items).toHaveLength(2);
  });
  it('documents every new operation with resolvable schemas and proper private security', async () => {
    const doc = (await request(api()).get('/api/docs-json').expect(200)).body;
    expect(
      doc.paths['/applications/{id}/accept'].post.requestBody.content[
        'application/json'
      ].schema.$ref,
    ).toContain('AcceptApplicationRequest');
    expect(
      doc.paths['/saved-searches'].post.requestBody.content['application/json']
        .schema.$ref,
    ).toContain('SaveSearchRequest');
    for (const match of JSON.stringify(doc).matchAll(
      /"\$ref":"#\/components\/schemas\/([^"]+)"/g,
    ))
      expect(
        doc.components.schemas[match[1]],
        `Unresolved ${match[1]}`,
      ).toBeDefined();
    expect(doc.paths['/applications/me'].get.security).toEqual([
      { 'access-token': [] },
    ]);
    expect(doc.paths['/search/suggestions'].get.security ?? []).toEqual([]);
  });
});
