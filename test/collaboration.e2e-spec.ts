import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import {
  MongooseModule,
  getModelToken,
  getConnectionToken,
} from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Model, Types, type Connection } from 'mongoose';
import { hash } from 'bcrypt';
import { InMemoryDisk } from '@nestjs/storage';
import sharp from 'sharp';
import request from 'supertest';
import { TeamsModule } from '../src/teams/teams.module.js';
import { ProjectsModule } from '../src/projects/projects.module.js';
import { SearchModule } from '../src/search/search.module.js';
import { ClamAvService } from '../src/projects/clamav.service.js';
import { ProjectIntegrationService } from '../src/projects/project-integration.service.js';
import {
  PROJECT_EVENT_MODEL,
  PROJECT_NOTIFICATION_MODEL,
} from '../src/projects/project.schema.js';
import { ProjectsService } from '../src/projects/projects.service.js';
import {
  PROJECT_CATALOG_MODEL,
  type ProjectCatalog,
} from '../src/projects/project.schema.js';
import {
  TEAM_DOMAIN_EVENT_MODEL,
  type TeamDomainEvent,
} from '../src/teams/team.schema.js';
import { TeamAccessService } from '../src/teams/team-access.service.js';
import { TeamIntegrationService } from '../src/teams/team-integration.service.js';
import { TeamsService } from '../src/teams/teams.service.js';
import {
  TEAM_MODEL,
  INVITATION_ARCHIVE_MODEL,
  NOTIFICATION_MODEL,
  TEAM_DELETION_MODEL,
  type Team,
  type Invitation,
  type TeamNotification,
  type TeamDeletionJob,
} from '../src/teams/team.schema.js';
import {
  USER_MODEL,
  UserRole,
  UserStatus,
  type User,
} from '../src/users/user.schema.js';
import { S3_DISK } from '../src/storage/s3.constants.js';
import { S3Service } from '../src/storage/s3.service.js';
import { MailService } from '../src/mail/mail.service.js';
import { SkillsRepository } from '../src/skills/skills.repository.js';
import { ProfilesRepository } from '../src/profiles/profiles.repository.js';
import { UsersRepository } from '../src/users/users.repository.js';
import { AssetCleanupService } from '../src/profiles/asset-cleanup.service.js';
import { setupSwagger } from '../src/docs/swagger.js';
import { AppController } from '../src/app.controller.js';
import { AppService } from '../src/app.service.js';
import { UserOperationService } from '../src/users/user-operation.service.js';

describe('US13–20 real HTTP with standalone MongoDB and fake S3/mail', () => {
  let mongo: MongoMemoryServer,
    app: INestApplication,
    connection: Connection,
    users: Model<User>,
    teams: Model<Team>,
    archive: Model<Invitation & { _id: string }>,
    notifications: Model<TeamNotification>,
    deletions: Model<TeamDeletionJob>,
    disk: InMemoryDisk;
  let encoded: string,
    png: Buffer,
    lead: { id: string; token: string },
    member: { id: string; token: string },
    client: { id: string; token: string };
  const mail = {
    enqueue: vi.fn(async (_kind: string, op: () => Promise<void>) => {
      setImmediate(() => {
        void op().catch(() => {});
      });
    }),
    sendTeamInvitationEmail: vi.fn().mockResolvedValue(undefined),
    sendAccountDeletedEmail: vi.fn().mockResolvedValue(undefined),
    sendTeamMembershipEmail: vi.fn().mockResolvedValue(undefined),
    sendProjectUpdateEmail: vi.fn().mockResolvedValue(undefined),
  };
  const password = 'Collaboration9';
  const api = () => app.getHttpServer();
  const auth = (token = lead.token) => ({ Authorization: `Bearer ${token}` });
  async function identity(
    role: UserRole = UserRole.Developer,
    complete = true,
  ) {
    const id = new Types.ObjectId();
    const email = `${String(id)}@example.com`;
    await users.create({
      _id: id,
      fullName: `Developer ${String(id)}`,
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
              headline: 'Backend Developer',
              skills: ['nestjs'],
              yearsOfExperience: 0,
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
    return { id: String(id), token: login.body.accessToken as string };
  }
  async function create(name = 'Builders Team') {
    const result = await request(api())
      .post('/teams')
      .set(auth())
      .send({ name })
      .expect(201);
    return result.body.team.id as string;
  }
  async function invite(teamId: string, developerId = member.id) {
    const result = await request(api())
      .post(`/teams/${teamId}/invitations`)
      .set(auth())
      .send({ developerId, message: 'Join us!' })
      .expect(201);
    return result.body.invitation.id as string;
  }
  const respond = (id: string, response = 'Accept', token = member.token) =>
    request(api())
      .post(`/team-invitations/${id}/respond`)
      .set(auth(token))
      .send({ response });
  const itemBody = (title = 'Initial item') => ({
    title,
    technologies: ['nestjs'],
  });
  async function itemWithImages() {
    return request(api())
      .post('/developers/me/portfolio')
      .set(auth())
      .field('title', 'Initial item')
      .field('technologies', '["nestjs"]')
      .attach('images', png, 'one.png')
      .attach('images', png, 'two.png')
      .expect(201);
  }
  beforeAll(async () => {
    const cached = resolve(
      'node_modules/.cache/mongodb-memory-server/mongod-x64-win32-8.2.6.exe',
    );
    const use = process.platform === 'win32' && existsSync(cached);
    mongo = await MongoMemoryServer.create({
      binary: {
        version: use ? '8.2.6' : '8.0.18',
        ...(use ? { systemBinary: cached } : {}),
        downloadDir: resolve('.tmp/mongodb-binaries'),
      },
    });
    disk = new InMemoryDisk({ publicUrl: 'https://media.example.com/devsync' });
    const module = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService],
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              DB_URI: mongo.getUri(),
              EMAIL: 'test@example.com',
              PASSWORD: 'fake-not-used',
              APP_URL: 'https://api.example.com',
              FRONTEND_URL: 'http://localhost:4300',
              PROJECT_FILES_PRIVATE: true,
              SALT_ROUND: 4,
              SIGNATURE_USER_TOKEN: 'fake-user-secret',
              SIGNATURE_ADMIN_TOKEN: 'fake-admin-secret',
              REFRESH_SIGNATURE_USER_TOKEN: 'fake-user-refresh',
              REFRESH_SIGNATURE_ADMIN_TOKEN: 'fake-admin-refresh',
            }),
          ],
        }),
        MongooseModule.forRoot(mongo.getUri()),
        TeamsModule,
        ProjectsModule,
        SearchModule,
      ],
    })
      .overrideProvider(S3_DISK)
      .useValue(disk)
      .overrideProvider(MailService)
      .useValue(mail)
      .overrideProvider(ClamAvService)
      .useValue({ scan: vi.fn().mockResolvedValue(undefined) })
      .compile();
    app = module.createNestApplication();
    app.useLogger(false);
    setupSwagger(app);
    // Explicitly drain the durable worker in tests so background scheduling cannot race fixture resets.
    vi.spyOn(
      app.get(TeamsService),
      'onApplicationBootstrap',
    ).mockImplementation(() => {});
    vi.spyOn(
      app.get(ProjectsService),
      'onApplicationBootstrap',
    ).mockImplementation(() => {});
    await app.init();
    await app.listen(0, '127.0.0.1');
    connection = app.get(getConnectionToken());
    users = app.get(getModelToken(USER_MODEL));
    teams = app.get(getModelToken(TEAM_MODEL));
    archive = app.get(getModelToken(INVITATION_ARCHIVE_MODEL));
    notifications = app.get(getModelToken(NOTIFICATION_MODEL));
    deletions = app.get(getModelToken(TEAM_DELETION_MODEL));
    await Promise.all(
      Object.values(connection.models).map((model) => model.init()),
    );
    encoded = await hash(password, 4);
    png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: '#00aaff' },
    })
      .png()
      .toBuffer();
  }, 120_000);
  beforeEach(async () => {
    await app.get(ProjectsService).drain();
    vi.restoreAllMocks();
    disk.clear();
    mail.enqueue.mockClear();
    mail.sendTeamInvitationEmail.mockClear();
    mail.sendTeamMembershipEmail.mockClear();
    mail.sendProjectUpdateEmail.mockClear();
    await Promise.all(
      Object.values(connection.models).map((m) => m.deleteMany({}).exec()),
    );
    await app.get(SkillsRepository).onModuleInit();
    lead = await identity();
    member = await identity();
    client = await identity(UserRole.Client);
  });
  afterAll(async () => {
    await app?.close();
    await mongo?.stop();
  }, 30_000);

  it('edits fields with last save winning while preserving date and list position', async () => {
    const first = await request(api())
      .post('/developers/me/portfolio')
      .set(auth())
      .send(itemBody())
      .expect(201);
    const second = await request(api())
      .post('/developers/me/portfolio')
      .set(auth())
      .send(itemBody('Second'))
      .expect(201);
    for (const title of ['First save', 'Last save'])
      await request(api())
        .put(`/developers/me/portfolio/${first.body.item.id}`)
        .set(auth())
        .send(itemBody(title))
        .expect(200);
    const list = await request(api())
      .get('/developers/me/portfolio')
      .set(auth())
      .expect(200);
    expect(list.body.items.map((v: { id: string }) => v.id)).toEqual([
      second.body.item.id,
      first.body.item.id,
    ]);
    expect(list.body.items[1]).toMatchObject({
      title: 'Last save',
      createdAt: first.body.item.createdAt,
    });
  });
  it('retains/reorders images using opaque IDs, changes cover and deletes only removed files', async () => {
    const created = await itemWithImages();
    const [one, two] = created.body.item.images;
    expect(one.id).toMatch(/^[a-f0-9]{32}$/);
    const updated = await request(api())
      .put(`/developers/me/portfolio/${created.body.item.id}`)
      .set(auth())
      .send({
        ...itemBody('Updated'),
        retainedImageIds: [two.id, one.id],
        imageOrder: [two.id, one.id],
      })
      .expect(200);
    expect(updated.body.item.cover.id).toBe(two.id);
    expect(disk.keys()).toHaveLength(2);
    await request(api())
      .put(`/developers/me/portfolio/${created.body.item.id}`)
      .set(auth())
      .send({ ...itemBody(), retainedImageIds: [two.id] })
      .expect(200);
    expect(disk.keys()).toHaveLength(1);
    const stale = await request(api())
      .put(`/developers/me/portfolio/${created.body.item.id}`)
      .set(auth())
      .send({ ...itemBody('Stale'), retainedImageIds: [one.id, two.id] })
      .expect(409);
    expect(stale.body.code).toBe('PORTFOLIO_IMAGES_CHANGED');
  });
  it('merges new images and uses explicit order; enforces total five', async () => {
    const created = await itemWithImages();
    const ids = created.body.item.images.map((v: { id: string }) => v.id);
    const result = await request(api())
      .put(`/developers/me/portfolio/${created.body.item.id}`)
      .set(auth())
      .field('title', 'New cover')
      .field('technologies', '["nestjs"]')
      .field('retainedImageIds', JSON.stringify(ids))
      .field('imageOrder', JSON.stringify(['new:0', ...ids]))
      .attach('images', png, 'new.png')
      .expect(200);
    expect(result.body.item.images).toHaveLength(3);
    expect(result.body.item.cover.id).not.toBe(ids[0]);
    await request(api())
      .put(`/developers/me/portfolio/${created.body.item.id}`)
      .set(auth())
      .field('title', 'Too many')
      .field('technologies', '["nestjs"]')
      .field(
        'retainedImageIds',
        JSON.stringify(
          result.body.item.images.map((v: { id: string }) => v.id),
        ),
      )
      .attach('images', png, 'a.png')
      .attach('images', png, 'b.png')
      .attach('images', png, 'c.png')
      .expect(400);
    expect(disk.keys()).toHaveLength(3);
  });
  it('does not allow editing/deleting another owner or resurrecting deleted items', async () => {
    const created = await itemWithImages();
    const path = `/developers/me/portfolio/${created.body.item.id}`;
    await request(api())
      .put(path)
      .set(auth(member.token))
      .send(itemBody())
      .expect(404);
    await request(api())
      .delete(path)
      .set(auth(member.token))
      .send({ confirmDeletion: true })
      .expect(404);
    await request(api())
      .delete(path)
      .set(auth())
      .send({ confirmDeletion: false })
      .expect(400);
    await request(api())
      .delete(path)
      .set(auth())
      .send({ confirmDeletion: true })
      .expect(200);
    expect(disk.keys()).toHaveLength(0);
    await request(api()).put(path).set(auth()).send(itemBody()).expect(404);
    await request(api())
      .get(`/developers/${lead.id}/portfolio/${created.body.item.id}`)
      .expect(404);
    const list = await request(api())
      .get('/developers/me/portfolio')
      .set(auth());
    expect(list.body).toMatchObject({
      count: 0,
      canAdd: true,
      message: { en: 'No portfolio items yet' },
    });
    expect((await users.findById(lead.id))?.profileComplete).toBe(true);
  });
  it('preserves prior item/files on failed edit and retries S3 deletion after commit', async () => {
    const created = await itemWithImages();
    vi.spyOn(
      app.get(ProfilesRepository),
      'replacePortfolio',
    ).mockRejectedValueOnce(new Error('DB down'));
    await request(api())
      .put(`/developers/me/portfolio/${created.body.item.id}`)
      .set(auth())
      .field('title', 'Changed')
      .field('technologies', '["nestjs"]')
      .attach('images', png, 'new.png')
      .expect(503);
    expect(disk.keys()).toHaveLength(2);
    vi.spyOn(app.get(S3Service), 'deleteFiles').mockRejectedValueOnce(
      new Error('S3 down'),
    );
    const result = await request(api())
      .delete(`/developers/me/portfolio/${created.body.item.id}`)
      .set(auth())
      .send({ confirmDeletion: true })
      .expect(200);
    expect(result.body.cleanupPending).toBe(true);
    await connection.models.ProfileAssetCleanup.updateMany(
      {},
      { $set: { nextAt: new Date(0) } },
    );
    await app.get(AssetCleanupService).drain();
    expect(disk.keys()).toHaveLength(0);
  });

  it('Client baseline uses registration name and details require login', async () => {
    const mine = await request(api())
      .get('/clients/me/profile')
      .set(auth(client.token))
      .expect(200);
    expect(mine.body.profile).toMatchObject({
      fullName: expect.any(String),
      companyName: '',
      about: '',
    });
    await request(api()).get(`/clients/${client.id}/profile`).expect(401);
    const view = await request(api())
      .get(`/clients/${client.id}/profile`)
      .set(auth(member.token))
      .expect(200);
    expect(JSON.stringify(view.body)).not.toMatch(/email|password|authVersion/);
    await request(api())
      .put('/clients/me/profile')
      .set(auth())
      .send({ fullName: 'Developer' })
      .expect(403);
  });
  it('Client company drives displayName; clearing company falls back to updated fullName', async () => {
    const first = await request(api())
      .put('/clients/me/profile')
      .set(auth(client.token))
      .send({
        fullName: 'Client Name',
        companyName: 'Dev Company',
        country: 'EG',
        website: 'https://example.com',
      })
      .expect(200);
    expect(first.body.profile.displayName).toBe('Dev Company');
    const second = await request(api())
      .put('/clients/me/profile')
      .set(auth(client.token))
      .send({ fullName: 'Changed Name' })
      .expect(200);
    expect(second.body.profile.displayName).toBe('Changed Name');
  });
  it.each([
    { fullName: '' },
    { fullName: 'x'.repeat(101) },
    { fullName: 'Client', companyName: 'x'.repeat(101) },
    { fullName: 'Client', about: 'x'.repeat(1001) },
    { fullName: 'Client', website: 'javascript:alert(1)' },
    { fullName: 'Client', country: 'XX' },
  ])('validates Client fields %j', async (body) => {
    await request(api())
      .put('/clients/me/profile')
      .set(auth(client.token))
      .send(body)
      .expect(400);
  });
  it('Client logo uses signed download links, retains on omission and removes after save', async () => {
    vi.spyOn(app.get(S3Service), 'getSignedDownloadUrl').mockImplementation(
      async (key) => `https://private.example.com/${key}?signed=fake`,
    );
    const result = await request(api())
      .put('/clients/me/profile')
      .set(auth(client.token))
      .field('fullName', 'Client')
      .attach('photo', png, 'logo.png')
      .expect(200);
    expect(result.body.profile.photo.url).toBeTruthy();
    expect(disk.keys()).toHaveLength(1);
    await request(api())
      .put('/clients/me/profile')
      .set(auth(client.token))
      .send({ fullName: 'Retained' })
      .expect(200);
    expect(disk.keys()).toHaveLength(1);
    await request(api())
      .put('/clients/me/profile')
      .set(auth(client.token))
      .send({ fullName: 'Removed', removePhoto: true })
      .expect(200);
    expect(disk.keys()).toHaveLength(0);
  });

  it('public developer response uses independent Admin badge, viewer actions and noindex', async () => {
    const visitor = await request(api())
      .get(`/developers/${member.id}/profile`)
      .expect(200);
    expect(visitor.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(visitor.body.profile.verified).toBe(false);
    expect(visitor.body.actions).toMatchObject({
      loginHint: true,
      inviteToProject: false,
      report: false,
    });
    await users.updateOne(
      { _id: member.id },
      { $set: { developerVerified: true } },
    );
    const c = await request(api())
      .get(`/developers/${member.id}/profile`)
      .set(auth(client.token));
    expect(c.body.profile.verified).toBe(true);
    expect(c.body.actions).toMatchObject({
      inviteToProject: true,
      report: true,
      editProfile: false,
    });
    const owner = await request(api())
      .get(`/developers/${member.id}/profile`)
      .set(auth(member.token));
    expect(owner.body.actions).toMatchObject({
      editProfile: true,
      inviteToTeam: false,
      inviteToProject: false,
      report: false,
    });
  });
  it('public profile presents team links and only Leads may invite to a team', async () => {
    const id = await create();
    const inviteId = await invite(id);
    await respond(inviteId).expect(200);
    const result = await request(api())
      .get(`/developers/${member.id}/profile`)
      .set(auth());
    expect(result.body.teams).toEqual([
      { id, name: 'Builders Team', path: `/teams/${id}` },
    ]);
    expect(result.body.actions.inviteToTeam).toBe(true);
    const other = await identity();
    const regular = await request(api())
      .get(`/developers/${other.id}/profile`)
      .set(auth(member.token));
    expect(regular.body.actions.inviteToTeam).toBe(false);
  });

  it('creates Inactive team with Lead member and default recommendations', async () => {
    const id = await create();
    const team = await teams.findById(id);
    expect(team).toMatchObject({
      leaderId: lead.id,
      members: [lead.id],
      status: 'Inactive',
      appearInRecommendations: true,
      skills: ['nestjs'],
    });
    expect((await users.findById(lead.id))?.role).toBe('Developer');
    const mine = await request(api()).get('/teams/me').set(auth());
    expect(mine.body).toMatchObject({
      ledCount: 1,
      leadLimit: 3,
      teams: [
        {
          myTeamRole: 'Lead',
          memberCount: 1,
          eligibleForProjects: false,
          eligibleForRecommendations: false,
        },
      ],
    });
  });
  it('requires completed active Developer and rejects Client/Admin', async () => {
    const incomplete = await identity(UserRole.Developer, false);
    await request(api())
      .post('/teams')
      .set(auth(incomplete.token))
      .send({ name: 'Incomplete' })
      .expect(409);
    await request(api())
      .post('/teams')
      .set(auth(client.token))
      .send({ name: 'Client Team' })
      .expect(403);
    await users.updateOne(
      { _id: lead.id },
      { $set: { status: UserStatus.Suspended } },
    );
    await request(api())
      .post('/teams')
      .set(auth())
      .send({ name: 'Suspended' })
      .expect(403);
  });
  it.each(['ab', 'x'.repeat(61), '   '])(
    'validates team name %j',
    async (name) => {
      await request(api())
        .post('/teams')
        .set(auth())
        .send({ name })
        .expect(400);
    },
  );
  it('enforces case-insensitive global uniqueness and atomic maximum 3 led teams', async () => {
    await create('Unique Team');
    const duplicate = await request(api())
      .post('/teams')
      .set(auth(member.token))
      .send({ name: ' UNIQUE TEAM ' })
      .expect(409);
    expect(duplicate.body.code).toBe('TEAM_NAME_TAKEN');
    const results = await Promise.all(
      Array.from({ length: 7 }, (_, i) =>
        request(api())
          .post('/teams')
          .set(auth())
          .send({ name: `Concurrent Team ${i}` }),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(await teams.countDocuments({ leaderId: lead.id })).toBe(3);
    expect(results.filter((r) => r.status === 409)).toHaveLength(5);
  });
  it('team edits use last save, preserve server fields and recommendation switch', async () => {
    const id = await create();
    for (const name of ['Changed First', 'Changed Last'])
      await request(api())
        .put(`/teams/${id}`)
        .set(auth())
        .send({
          name,
          appearInRecommendations: false,
          members: [],
          status: 'Active',
          leaderId: member.id,
        })
        .expect(200);
    const team = await teams.findById(id);
    expect(team).toMatchObject({
      name: 'Changed Last',
      members: [lead.id],
      status: 'Inactive',
      leaderId: lead.id,
      appearInRecommendations: false,
    });
    await request(api())
      .put(`/teams/${id}`)
      .set(auth(member.token))
      .send({ name: 'Unauthorized' })
      .expect(403);
    await request(api())
      .get(`/teams/${id}`)
      .set(auth(member.token))
      .expect(404);
  });
  it('rechecks current Lead after uploading logo and safely removes replaced/removed assets', async () => {
    const id = await create();
    await request(api())
      .put(`/teams/${id}`)
      .set(auth())
      .field('name', 'Logo Team')
      .attach('logo', png, 'logo.png')
      .expect(200);
    expect(disk.keys()).toHaveLength(1);
    await request(api())
      .put(`/teams/${id}`)
      .set(auth())
      .send({ name: 'No Logo', removeLogo: true })
      .expect(200);
    expect(disk.keys()).toHaveLength(0);
    const s3 = app.get(S3Service),
      upload = s3.uploadImage.bind(s3);
    vi.spyOn(s3, 'uploadImage').mockImplementationOnce(async (...args) => {
      const result = await upload(...args);
      await teams.updateOne({ _id: id }, { $set: { leaderId: member.id } });
      return result;
    });
    await request(api())
      .put(`/teams/${id}`)
      .set(auth())
      .field('name', 'Stale Lead')
      .attach('logo', png, 'logo.png')
      .expect(403);
    expect(disk.keys()).toHaveLength(0);
  });
  it('searches eligible Developers including Not Available and recommendation opt-outs', async () => {
    const id = await create();
    await users.updateOne(
      { _id: member.id },
      {
        $set: {
          fullName: 'Sara Search',
          'developerProfile.availability': 'Not Available',
          'developerProfile.appearInRecommendations': false,
        },
      },
    );
    const result = await request(api())
      .get(`/teams/${id}/invite-candidates?search=Sara`)
      .set(auth())
      .expect(200);
    expect(result.body.developers.map((v: { id: string }) => v.id)).toContain(
      member.id,
    );
    await invite(id);
    await request(api())
      .get(`/teams/${id}/invite-candidates?search=.`)
      .set(auth())
      .expect(200);
  });
  it('stores invitation, rejects duplicates/self/current members and restricts recipient detail', async () => {
    const id = await create(),
      inviteId = await invite(id);
    const duplicate = await request(api())
      .post(`/teams/${id}/invitations`)
      .set(auth())
      .send({ developerId: member.id })
      .expect(409);
    expect(duplicate.body.code).toBe('INVITATION_PENDING');
    await request(api())
      .post(`/teams/${id}/invitations`)
      .set(auth())
      .send({ developerId: lead.id })
      .expect(409);
    await request(api())
      .get(`/team-invitations/${inviteId}`)
      .set(auth())
      .expect(404);
    const detail = await request(api())
      .get(`/team-invitations/${inviteId}`)
      .set(auth(member.token))
      .expect(200);
    expect(detail.body).toMatchObject({
      canRespond: true,
      team: { memberCount: 1 },
      leader: { id: lead.id },
      invitation: { message: 'Join us!', status: 'Pending' },
    });
  });
  it('rejects invitation message >300, nonexistent/incomplete/suspended/Client recipients', async () => {
    const id = await create();
    await request(api())
      .post(`/teams/${id}/invitations`)
      .set(auth())
      .send({ developerId: member.id, message: 'x'.repeat(301) })
      .expect(400);
    for (const developerId of [
      String(new Types.ObjectId()),
      client.id,
      (await identity(UserRole.Developer, false)).id,
    ])
      await request(api())
        .post(`/teams/${id}/invitations`)
        .set(auth())
        .send({ developerId })
        .expect(409);
    expect((await teams.findById(id))?.invitations).toHaveLength(0);
  });
  it('caps live pending invitations at ten without reserving seats', async () => {
    const id = await create();
    const identities = await Promise.all(
      Array.from({ length: 11 }, () => identity()),
    );
    const results = await Promise.all(
      identities.map((v) =>
        request(api())
          .post(`/teams/${id}/invitations`)
          .set(auth())
          .send({ developerId: v.id }),
      ),
    );
    expect(results.filter((v) => v.status === 201)).toHaveLength(10);
    expect(
      results.filter((v) => v.body.code === 'INVITATION_LIMIT'),
    ).toHaveLength(1);
    expect((await teams.findById(id))?.members).toHaveLength(1);
  });
  it('accepts once atomically, activates team, updates skills and records leader notification', async () => {
    const id = await create();
    await users.updateOne(
      { _id: member.id },
      { $set: { 'developerProfile.skills': ['mongodb'] } },
    );
    const inviteId = await invite(id);
    await respond(inviteId).expect(200);
    await respond(inviteId).expect(409);
    const team = await teams.findById(id);
    expect(team).toMatchObject({
      members: [lead.id, member.id],
      status: 'Active',
      skills: ['mongodb', 'nestjs'],
    });
    expect(team?.invitations[0].status).toBe('Accepted');
    await app.get(TeamsService).drain();
    expect(
      await notifications.countDocuments({
        _id: `${inviteId}:accepted`,
        userId: lead.id,
      }),
    ).toBe(1);
  });
  it('declines once and enforces seven-day pair cooldown; expiry frees pending slot', async () => {
    const id = await create(),
      inviteId = await invite(id);
    await respond(inviteId, 'Decline').expect(200);
    const retry = await request(api())
      .post(`/teams/${id}/invitations`)
      .set(auth())
      .send({ developerId: member.id })
      .expect(429);
    expect(retry.body.code).toBe('INVITATION_COOLDOWN');
    await teams.updateOne(
      { _id: id, 'invitations.id': inviteId },
      {
        $set: {
          'invitations.$.respondedAt': new Date(Date.now() - 8 * 86_400_000),
        },
      },
    );
    const next = await invite(id);
    await teams.updateOne(
      { _id: id, 'invitations.id': next },
      { $set: { 'invitations.$.expiresAt': new Date(Date.now() - 1) } },
    );
    await respond(next).expect(410);
    expect(
      (await request(api()).get('/team-invitations').set(auth(member.token)))
        .body.invitations,
    ).toHaveLength(0);
    const history = await request(api())
      .get(`/teams/${id}/invitations`)
      .set(auth());
    expect(
      history.body.invitations.map((v: { status: string }) => v.status),
    ).toContain('Expired');
    await invite(id);
  });
  it('only one concurrent acceptance wins the final seat; loser invitation expires', async () => {
    const id = await create();
    const other = await identity();
    const first = await invite(id);
    const second = await invite(id, other.id);
    const fillers = await Promise.all(
      Array.from({ length: 8 }, () => identity()),
    );
    await teams.updateOne(
      { _id: id },
      {
        $set: {
          members: [lead.id, ...fillers.map((v) => v.id)],
          status: 'Active',
        },
        $inc: { revision: 1 },
      },
    );
    const results = await Promise.all([
      respond(first),
      respond(second, 'Accept', other.token),
    ]);
    expect(results.map((v) => v.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
    expect(results.find((v) => v.status === 409)?.body.code).toBe('TEAM_FULL');
    const team = await teams.findById(id);
    expect(team?.members).toHaveLength(10);
    expect(
      team?.invitations.map((v) => v.status).sort((a, b) => a.localeCompare(b)),
    ).toEqual(['Accepted', 'Expired']);
  });
  it('joining teams has no three-team cap and team skills refresh after profile edits', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const leader = i < 3 ? lead : await identity();
      const result = await request(api())
        .post('/teams')
        .set(auth(leader.token))
        .send({ name: `Joining Team ${i}` })
        .expect(201);
      ids.push(result.body.team.id);
      const invitation = await request(api())
        .post(`/teams/${result.body.team.id}/invitations`)
        .set(auth(leader.token))
        .send({ developerId: member.id })
        .expect(201);
      await respond(invitation.body.invitation.id).expect(200);
    }
    expect(await teams.countDocuments({ members: member.id })).toBe(4);
    await request(api())
      .put('/developers/me/profile')
      .set(auth(member.token))
      .send({
        fullName: 'Member',
        headline: 'Database Developer',
        skills: ['mongodb'],
        yearsOfExperience: 1,
      })
      .expect(200);
    for (const id of ids)
      expect((await teams.findById(id))?.skills).toEqual(['mongodb', 'nestjs']);
  });
  it('blocks Lead deletion and removes ordinary member, invitations and notifications on deletion', async () => {
    const id = await create(),
      inviteId = await invite(id);
    await request(api())
      .delete('/auth/account')
      .set(auth())
      .send({ currentPassword: password, confirmDeletion: true })
      .expect(409);
    await respond(inviteId).expect(200);
    await request(api())
      .delete('/auth/account')
      .set(auth(member.token))
      .send({ currentPassword: password, confirmDeletion: true })
      .expect(200);
    const team = await teams.findById(id);
    expect(team?.members).toEqual([lead.id]);
    expect(team?.status).toBe('Inactive');
    expect(team?.invitations[0].recipientId).toBe('[deleted]');
    expect(await notifications.countDocuments({ userId: member.id })).toBe(0);
  });
  it('final deletion CAS refuses an acquired team lease and durable deletion jobs retry', async () => {
    const repository = app.get(UsersRepository);
    const user = await repository.findIdentityById(member.id);
    await users.updateOne(
      { _id: member.id },
      {
        $set: {
          teamLease: { id: 'in-flight', until: new Date(Date.now() + 120_000) },
        },
      },
    );
    expect(
      await repository.deleteIdentityIfUnchanged(
        member.id,
        user!.authVersion,
        user!.profileRevision,
      ),
    ).toBe(false);
    await users.updateOne({ _id: member.id }, { $unset: { teamLease: '' } });
    const id = await create(),
      inv = await invite(id);
    await respond(inv).expect(200);
    await deletions.create({ _id: member.id });
    await users.deleteOne({ _id: member.id });
    await app.get(TeamsService).drain();
    expect((await teams.findById(id))?.members).toEqual([lead.id]);
    expect(await deletions.countDocuments()).toBe(0);
  });
  it('durably emits email with Angular URL and deduplicates notifications across retries', async () => {
    const id = await create();
    const inviteId = await invite(id);
    await app.get(TeamsService).drain();
    await vi.waitFor(
      () => expect(mail.sendTeamInvitationEmail).toHaveBeenCalled(),
      { timeout: 3000 },
    );
    expect(mail.sendTeamInvitationEmail.mock.calls[0][3]).toBe(
      `http://localhost:4300/team-invitations/${inviteId}`,
    );
    await app.get(TeamsService).drain();
    expect(
      await notifications.countDocuments({ _id: `${inviteId}:invited` }),
    ).toBe(1);
    const list = await request(api())
      .get('/notifications/team-invitations')
      .set(auth(member.token))
      .expect(200);
    expect(list.body.notifications).toHaveLength(1);
    await request(api())
      .put(
        `/notifications/team-invitations/${encodeURIComponent(`${inviteId}:invited`)}/read`,
      )
      .set(auth())
      .expect(404);
    await request(api())
      .put(
        `/notifications/team-invitations/${encodeURIComponent(`${inviteId}:invited`)}/read`,
      )
      .set(auth(member.token))
      .expect(200);
  });
  it('email opt-out retains in-app notification and durable events survive enqueue failure', async () => {
    const id = await create();
    await request(api())
      .put('/me/preferences/team-invitations')
      .set(auth(member.token))
      .send({ teamInvitationEmails: false })
      .expect(200);
    const inv = await invite(id);
    await app.get(TeamsService).drain();
    expect(await notifications.countDocuments({ _id: `${inv}:invited` })).toBe(
      1,
    );
    expect(mail.sendTeamInvitationEmail).not.toHaveBeenCalled();
    const other = await identity();
    mail.enqueue.mockRejectedValueOnce(new Error('queue down'));
    const next = await invite(id, other.id);
    await app.get(TeamsService).drain();
    expect(
      (await teams.findById(id))?.events.some(
        (v) => v.id === `${next}:invited`,
      ),
    ).toBe(true);
    await teams.updateOne(
      { _id: id, 'events.id': `${next}:invited` },
      { $set: { 'events.$.leaseUntil': new Date(0) } },
    );
    await app.get(TeamsService).drain();
    await vi.waitFor(
      () => expect(mail.sendTeamInvitationEmail).toHaveBeenCalled(),
      { timeout: 3000 },
    );
    expect(await notifications.countDocuments({ _id: `${next}:invited` })).toBe(
      1,
    );
  });
  it('archives closed history without deleting expiry/cooldown or losing invitation detail', async () => {
    const id = await create();
    const invitation: Invitation = {
      id: randomUUID(),
      teamId: id,
      recipientId: member.id,
      senderId: lead.id,
      message: 'Declined',
      status: 'Declined',
      createdAt: new Date(Date.now() - 10000),
      respondedAt: new Date(),
      expiresAt: new Date(Date.now() + 100000),
    };
    const closed = Array.from({ length: 60 }, (_, i) => ({
      ...invitation,
      id: i === 0 ? invitation.id : randomUUID(),
      recipientId: i === 0 ? member.id : String(new Types.ObjectId()),
    }));
    await teams.updateOne({ _id: id }, { $set: { invitations: closed } });
    await app.get(TeamsService).drain();
    expect(await archive.countDocuments({ teamId: id })).toBe(40);
    const history = await request(api())
      .get(`/teams/${id}/invitations`)
      .set(auth())
      .expect(200);
    expect(history.body.invitations).toHaveLength(60);
    await request(api())
      .get(`/team-invitations/${invitation.id}`)
      .set(auth(member.token))
      .expect(200);
    await request(api())
      .post(`/teams/${id}/invitations`)
      .set(auth())
      .send({ developerId: member.id })
      .expect(429);
  });
  it('keeps the original item and images when deletion persistence fails', async () => {
    const created = await itemWithImages();
    vi.spyOn(
      app.get(ProfilesRepository),
      'removePortfolio',
    ).mockRejectedValueOnce(new Error('Database unavailable'));
    await request(api())
      .delete(`/developers/me/portfolio/${created.body.item.id}`)
      .set(auth())
      .send({ confirmDeletion: true })
      .expect(503);
    expect(disk.keys()).toHaveLength(2);
    const current = await request(api())
      .get(`/developers/me/portfolio/${created.body.item.id}`)
      .set(auth())
      .expect(200);
    expect(current.body.item.images).toHaveLength(2);
  });
  it('revalidates cached team IDs for search/project eligibility and recommendation opt-outs', async () => {
    const id = await create(),
      service = app.get(TeamsService);
    expect(await service.candidates([id])).toEqual([]);
    const invitationId = await invite(id);
    await respond(invitationId).expect(200);
    await request(api())
      .put(`/teams/${id}`)
      .set(auth())
      .send({ name: 'Opted Out Team', appearInRecommendations: false })
      .expect(200);
    expect(await service.candidates([id])).toHaveLength(1);
    expect(await service.candidates([id], true)).toEqual([]);
    await request(api())
      .put(`/teams/${id}`)
      .set(auth())
      .send({ name: 'Opted In Team', appearInRecommendations: true })
      .expect(200);
    expect(await service.candidates([id], true)).toHaveLength(1);
  });
  it('failed invitation persistence creates neither invitation nor notification event', async () => {
    const id = await create();
    vi.spyOn(teams, 'updateOne').mockImplementationOnce(() => {
      throw new Error('Database unavailable');
    });
    await request(api())
      .post(`/teams/${id}/invitations`)
      .set(auth())
      .send({ developerId: member.id })
      .expect(503);
    const team = await teams.findById(id);
    expect(team?.invitations).toHaveLength(0);
    expect(team?.events).toHaveLength(0);
    expect(await notifications.countDocuments()).toBe(0);
    expect((await users.findById(member.id))?.teamLease?.id).toBeUndefined();
  });
  it('failed acceptance persistence leaves Pending invitation and original membership', async () => {
    const id = await create(),
      invitationId = await invite(id);
    await app.get(TeamsService).drain();
    // Only the response write is faulted; outbox delivery has already been processed.
    vi.spyOn(teams, 'updateOne').mockImplementationOnce(() => {
      throw new Error('Database unavailable');
    });
    await respond(invitationId).expect(503);
    const team = await teams.findById(id);
    expect(team?.members).toEqual([lead.id]);
    expect(team?.invitations[0].status).toBe('Pending');
    expect(team?.status).toBe('Inactive');
  });
  it('rejects foreign responses and unavailable/deleted teams without leaking details', async () => {
    const id = await create(),
      invitationId = await invite(id);
    await respond(invitationId, 'Accept', lead.token).expect(404);
    await teams.deleteOne({ _id: id });
    await request(api())
      .get(`/team-invitations/${invitationId}`)
      .set(auth(member.token))
      .expect(404);
    await respond(invitationId).expect(404);
  });
  it('refuses final account deletion when team creation commits after blocker checks', async () => {
    const repository = app.get(UsersRepository),
      actual = repository.deleteIdentityIfUnchanged.bind(repository);
    vi.spyOn(repository, 'deleteIdentityIfUnchanged').mockImplementationOnce(
      async (id, version, revision) => {
        await create('Racing Team');
        return actual(id, version, revision);
      },
    );
    await request(api())
      .delete('/auth/account')
      .set(auth())
      .send({ currentPassword: password, confirmDeletion: true })
      .expect(409);
    expect(await users.exists({ _id: lead.id })).toBeTruthy();
    expect(await teams.countDocuments({ leaderId: lead.id })).toBe(1);
  });
  async function joinedTeam() {
    const id = await create();
    const invitationId = await invite(id);
    await respond(invitationId).expect(200);
    await app.get(TeamsService).drain();
    return id;
  }
  const catalogModel = () =>
    app.get<Model<ProjectCatalog>>(getModelToken(PROJECT_CATALOG_MODEL));
  const projectFields = (extra: Record<string, unknown> = {}) => ({
    title: 'Build a collaboration platform',
    description:
      'Build a useful collaboration platform where clients can hire developers and teams for software projects.',
    requiredSkills: ['nestjs', 'mongodb'],
    engagementType: 'Team',
    ...extra,
  });
  const draft = (
    body: Record<string, unknown> = { title: 'A private project draft' },
  ) =>
    request(api()).post('/projects/drafts').set(auth(client.token)).send(body);
  const publishNew = (body: Record<string, unknown> = projectFields()) =>
    request(api())
      .post('/projects/publish')
      .set(auth(client.token))
      .send({ requestId: randomUUID(), confirm: true, ...body });
  const disband = (id: string, name = 'Builders Team', token = lead.token) =>
    request(api())
      .delete(`/teams/${id}`)
      .set(auth(token))
      .send({ confirm: true, teamName: name });
  it('US21 removes a member, updates status/skills and notifies everyone without invitation cooldown', async () => {
    const id = await joinedTeam();
    await users.updateOne(
      { _id: member.id },
      { $set: { 'developerProfile.skills': ['mongodb'] } },
    );
    await request(api())
      .delete(`/teams/${id}/members/${member.id}`)
      .set(auth())
      .send({ confirm: true })
      .expect(200);
    const team = await teams.findById(id);
    expect(team?.members).toEqual([lead.id]);
    expect(team?.status).toBe('Inactive');
    expect(team?.skills).toEqual(['nestjs']);
    const profile = await request(api()).get(
      `/developers/${member.id}/profile`,
    );
    expect(profile.body.teams).toEqual([]);
    await app.get(TeamsService).drain();
    expect(
      await notifications.countDocuments({
        kind: 'member-removed',
        teamId: id,
      }),
    ).toBe(2);
    await vi.waitFor(() =>
      expect(mail.sendTeamMembershipEmail).toHaveBeenCalledWith(
        `${member.id}@example.com`,
        'removed',
        'Builders Team',
        expect.any(String),
      ),
    );
    await invite(id);
  });
  it('US21 rejects removing Lead, foreign actors, missing confirmation and replay', async () => {
    const id = await joinedTeam();
    await request(api())
      .delete(`/teams/${id}/members/${lead.id}`)
      .set(auth())
      .send({ confirm: true })
      .expect(409);
    await request(api())
      .delete(`/teams/${id}/members/${lead.id}`)
      .set(auth(member.token))
      .send({ confirm: true })
      .expect(403);
    await request(api())
      .delete(`/teams/${id}/members/${member.id}`)
      .set(auth())
      .send({ confirm: false })
      .expect(400);
    await request(api())
      .delete(`/teams/${id}/members/${member.id}`)
      .set(auth())
      .send({ confirm: true })
      .expect(200);
    await request(api())
      .delete(`/teams/${id}/members/${member.id}`)
      .set(auth())
      .send({ confirm: true })
      .expect(409);
  });
  it('US22 lets a member leave, sends in-app notices only and blocks Lead leaving', async () => {
    const id = await joinedTeam();
    await request(api())
      .post(`/teams/${id}/leave`)
      .set(auth())
      .send({ confirm: true })
      .expect(409);
    await request(api())
      .post(`/teams/${id}/leave`)
      .set(auth(member.token))
      .send({ confirm: true })
      .expect(200);
    await request(api())
      .get(`/teams/${id}`)
      .set(auth(member.token))
      .expect(404);
    await app.get(TeamsService).drain();
    expect(
      await notifications.countDocuments({
        kind: 'member-left',
        teamId: id,
        userId: lead.id,
      }),
    ).toBe(1);
    expect(mail.sendTeamMembershipEmail).not.toHaveBeenCalled();
    await invite(id);
  });
  it('membership failure leaves member, skills, status and notification events unchanged', async () => {
    const id = await joinedTeam();
    vi.spyOn(teams, 'updateOne').mockImplementationOnce(() => {
      throw new Error('database unavailable');
    });
    await request(api())
      .post(`/teams/${id}/leave`)
      .set(auth(member.token))
      .send({ confirm: true })
      .expect(503);
    expect((await teams.findById(id))?.members).toContain(member.id);
    expect(await notifications.countDocuments({ kind: 'member-left' })).toBe(0);
  });
  it('US25 transfers management immediately, preserves invites, frees prior leadership slot and permits prior Lead leaving', async () => {
    const id = await joinedTeam(),
      other = await identity();
    const pendingId = await invite(id, other.id);
    await request(api())
      .post(`/teams/${id}/leadership`)
      .set(auth())
      .send({ memberId: member.id, confirm: true })
      .expect(200);
    await request(api())
      .put(`/teams/${id}`)
      .set(auth())
      .send({ name: 'Old Lead' })
      .expect(403);
    await request(api())
      .put(`/teams/${id}`)
      .set(auth(member.token))
      .send({ name: 'New Lead' })
      .expect(200);
    const history = await request(api())
      .get(`/teams/${id}/invitations`)
      .set(auth(member.token))
      .expect(200);
    expect(
      history.body.invitations.some(
        (v: { id: string; status: string }) =>
          v.id === pendingId && v.status === 'Pending',
      ),
    ).toBe(true);
    await respond(pendingId, 'Accept', other.token).expect(200);
    await request(api())
      .post(`/teams/${id}/leave`)
      .set(auth())
      .send({ confirm: true })
      .expect(200);
    expect((await teams.findById(id))?.leaderId).toBe(member.id);
    expect((await users.findById(member.id))?.role).toBe('Developer');
  });
  it('US25 enforces target eligibility and max3 led teams even while another creation races', async () => {
    const id = await joinedTeam();
    for (let i = 0; i < 2; i++)
      await request(api())
        .post('/teams')
        .set(auth(member.token))
        .send({ name: `Target Team ${i}` })
        .expect(201);
    const results = await Promise.all([
      request(api())
        .post(`/teams/${id}/leadership`)
        .set(auth())
        .send({ memberId: member.id, confirm: true }),
      request(api())
        .post('/teams')
        .set(auth(member.token))
        .send({ name: 'Racing Fourth Team' }),
    ]);
    expect(results.filter((v) => [200, 201].includes(v.status))).toHaveLength(
      1,
    );
    expect(
      await teams.countDocuments({ live: true, leaderId: member.id }),
    ).toBe(3);
  });
  it('US25 rejects self, non-member and stale previous Lead', async () => {
    const id = await joinedTeam(),
      other = await identity();
    await request(api())
      .post(`/teams/${id}/leadership`)
      .set(auth())
      .send({ memberId: lead.id, confirm: true })
      .expect(400);
    await request(api())
      .post(`/teams/${id}/leadership`)
      .set(auth())
      .send({ memberId: other.id, confirm: true })
      .expect(409);
    await request(api())
      .post(`/teams/${id}/leadership`)
      .set(auth())
      .send({ memberId: member.id, confirm: true })
      .expect(200);
    await request(api())
      .post(`/teams/${id}/leadership`)
      .set(auth())
      .send({ memberId: other.id, confirm: true })
      .expect(403);
  });
  it('US23 shows Inactive teams publicly with safe fields and role-specific actions', async () => {
    const id = await create();
    const visitor = await request(api())
      .get(`/teams/${id}/profile`)
      .expect(200);
    expect(visitor.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(visitor.body).toMatchObject({
      team: {
        status: 'Inactive',
        defaultLogo: true,
        members: [{ id: lead.id, isLead: true }],
      },
      actions: { loginHint: true },
    });
    expect(JSON.stringify(visitor.body)).not.toMatch(
      /email|invitations|normalizedName|leadSlot|cleanupTasks|events|appearInRecommendations/,
    );
    const clientView = await request(api())
      .get(`/teams/${id}/profile`)
      .set(auth(client.token));
    expect(clientView.status).toBe(404);
    await respond(await invite(id)).expect(200);
    const active = await request(api())
      .get(`/teams/${id}/profile`)
      .set(auth(client.token));
    expect(active.body.actions.inviteToProject).toBe(true);
    const owner = await request(api()).get(`/teams/${id}/profile`).set(auth());
    expect(owner.body.actions).toMatchObject({
      editTeam: true,
      inviteDeveloper: true,
      leaveTeam: false,
      report: false,
    });
    const memberView = await request(api())
      .get(`/teams/${id}/profile`)
      .set(auth(member.token));
    expect(memberView.body.actions).toMatchObject({
      leaveTeam: true,
      editTeam: false,
    });
  });
  it('US23 hides suspended/deleted members and keeps unknown/disbanded team responses generic', async () => {
    const id = await joinedTeam();
    await users.updateOne(
      { _id: member.id },
      { $set: { status: UserStatus.Suspended } },
    );
    const view = await request(api()).get(`/teams/${id}/profile`);
    expect(view.body.team.members.map((v: { id: string }) => v.id)).toEqual([
      lead.id,
    ]);
    await disband(id).expect(200);
    const gone = await request(api()).get(`/teams/${id}/profile`).expect(404),
      missing = await request(api())
        .get(`/teams/${randomUUID()}/profile`)
        .expect(404);
    expect(gone.body).toEqual(missing.body);
  });
  it('US24 adds independent public team items, edits/reorders images, deletes and frees capacity', async () => {
    const id = await create();
    const added = await request(api())
      .post(`/teams/${id}/portfolio`)
      .set(auth())
      .field('title', 'Team Work')
      .field('technologies', '["nestjs"]')
      .attach('images', png, 'one.png')
      .attach('images', png, 'two.png')
      .expect(201);
    const itemId = added.body.item.id,
      ids = added.body.item.images.map((v: { id: string }) => v.id);
    const edited = await request(api())
      .put(`/teams/${id}/portfolio/${itemId}`)
      .set(auth())
      .send({ ...itemBody('Team edit'), retainedImageIds: [ids[1], ids[0]] })
      .expect(200);
    expect(edited.body.item.cover.id).toBe(ids[1]);
    expect(edited.body.item.createdAt).toBe(added.body.item.createdAt);
    await request(api())
      .get(`/teams/${id}/profile/portfolio/${itemId}`)
      .expect(200);
    const personal = await request(api())
      .get('/developers/me/portfolio')
      .set(auth());
    expect(personal.body.items).toEqual([]);
    await request(api())
      .delete(`/teams/${id}/portfolio/${itemId}`)
      .set(auth())
      .send({ confirmDeletion: true })
      .expect(200);
    expect(disk.keys()).toHaveLength(0);
    await request(api())
      .put(`/teams/${id}/portfolio/${itemId}`)
      .set(auth())
      .send(itemBody())
      .expect(404);
    expect((await teams.findById(id))?.status).toBe('Inactive');
  });
  it('team portfolio respects current Lead, stale removed images and maximum20 under concurrency', async () => {
    const id = await create();
    await request(api())
      .post(`/teams/${id}/portfolio`)
      .set(auth(member.token))
      .send(itemBody())
      .expect(403);
    const items = Array.from({ length: 19 }, () => ({
      id: randomUUID(),
      ...itemBody(),
      images: [],
      createdAt: new Date(),
    }));
    await teams.updateOne({ _id: id }, { $set: { portfolio: items } });
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(api())
          .post(`/teams/${id}/portfolio`)
          .set(auth())
          .send(itemBody()),
      ),
    );
    expect(results.filter((v) => v.status === 201)).toHaveLength(1);
    expect((await teams.findById(id))?.portfolio).toHaveLength(20);
  });
  it('US26 checks confirmation/name/blockers and releases name/lead slot after disband', async () => {
    const id = await joinedTeam();
    await disband(id, 'Wrong Team').expect(400);
    await teams.updateOne(
      { _id: id },
      { $set: { runningProjectIds: ['running'] } },
    );
    await disband(id).expect(409);
    await teams.updateOne({ _id: id }, { $set: { runningProjectIds: [] } });
    await disband(id, 'builders team').expect(200);
    expect((await teams.findById(id))?.members).toEqual([]);
    const mine = await request(api()).get('/teams/me').set(auth());
    expect(mine.body.teams).toEqual([]);
    await create('Builders Team');
    await request(api())
      .get('/auth/delete-account/eligibility')
      .set(auth(member.token))
      .expect(200);
  });
  it('US26 expires old invitations, hides team immediately and retains reliable notifications/cleanup after S3 failure', async () => {
    const id = await joinedTeam(),
      other = await identity();
    const invitationId = await invite(id, other.id);
    await request(api())
      .post(`/teams/${id}/portfolio`)
      .set(auth())
      .field('title', 'Team Work')
      .field('technologies', '["nestjs"]')
      .attach('images', png, 'team.png')
      .expect(201);
    vi.spyOn(app.get(S3Service), 'deleteFiles').mockRejectedValueOnce(
      new Error('cloud unavailable'),
    );
    await disband(id).expect(200);
    await app.get(TeamsService).drain();
    await request(api())
      .get(`/team-invitations/${invitationId}`)
      .set(auth(other.token))
      .expect(404);
    await respond(invitationId, 'Accept', other.token).expect(404);
    expect(
      await notifications.countDocuments({
        teamId: id,
        kind: 'team-disbanded',
      }),
    ).toBe(2);
    await vi.waitFor(() =>
      expect(mail.sendTeamMembershipEmail).toHaveBeenCalled(),
    );
    await connection.models.ProfileAssetCleanup.updateMany(
      {},
      { $set: { nextAt: new Date(0) } },
    );
    await app.get(AssetCleanupService).drain();
    await app.get(TeamsService).drain();
    expect(disk.keys()).toHaveLength(0);
    expect((await teams.findById(id))?.cleanupTasks).toEqual([]);
  });
  it('disband failure preserves team, members, pending invitations and portfolio', async () => {
    const id = await joinedTeam();
    vi.spyOn(teams, 'updateOne').mockImplementationOnce(() => {
      throw new Error('DB unavailable');
    });
    await disband(id).expect(503);
    expect((await teams.findById(id))?.live).toBe(true);
    expect((await teams.findById(id))?.members).toHaveLength(2);
  });
  it('membership email opt-out is independent from invitation preference', async () => {
    const id = await joinedTeam();
    await request(api())
      .put('/me/preferences/team-membership')
      .set(auth(member.token))
      .send({ teamMembershipEmails: false })
      .expect(200);
    await request(api())
      .delete(`/teams/${id}/members/${member.id}`)
      .set(auth())
      .send({ confirm: true })
      .expect(200);
    await app.get(TeamsService).drain();
    expect(
      await notifications.countDocuments({
        userId: member.id,
        kind: 'member-removed',
      }),
    ).toBe(1);
    expect(mail.sendTeamMembershipEmail).not.toHaveBeenCalled();
    expect(
      (
        await request(api())
          .get('/me/preferences/team-invitations')
          .set(auth(member.token))
      ).body.teamInvitationEmails,
    ).toBe(true);
  });
  it('durably stores departure events for future Chat/Applications and retries registered adapters', async () => {
    const id = await joinedTeam();
    await request(api())
      .post(`/teams/${id}/leave`)
      .set(auth(member.token))
      .send({ confirm: true })
      .expect(200);
    await app.get(TeamsService).drain();
    const events = app.get<Model<TeamDomainEvent>>(
      getModelToken(TEAM_DOMAIN_EVENT_MODEL),
    );
    expect(
      await events.countDocuments({ teamId: id, kind: 'member-departed' }),
    ).toBe(1);
    const integration = app.get(TeamIntegrationService);
    const adapter = {
      name: 'test-chat',
      handle: vi
        .fn()
        .mockRejectedValueOnce(new Error('chat offline'))
        .mockResolvedValue(undefined),
    };
    const unregister = integration.register(adapter);
    await expect(integration.drain()).rejects.toThrow('chat offline');
    await integration.drain();
    const eventCount = await events.countDocuments({ teamId: id });
    expect(adapter.handle).toHaveBeenCalledTimes(eventCount + 1);
    expect(
      new Set(
        adapter.handle.mock.calls.map(
          (call) => (call[0] as TeamDomainEvent)._id,
        ),
      ).size,
    ).toBe(eventCount);
    const count = adapter.handle.mock.calls.length;
    await integration.drain();
    expect(adapter.handle).toHaveBeenCalledTimes(count);
    unregister();
  });
  it('US27 saves a title-only private draft and does not consume quota', async () => {
    const result = await draft().expect(201);
    expect(result.body.project.status).toBe('Draft');
    const id = result.body.project.id;
    await request(api()).get(`/projects/${id}`).expect(404);
    await request(api()).get(`/projects/${id}`).set(auth()).expect(404);
    const owner = await request(api())
      .get(`/projects/${id}`)
      .set(auth(client.token))
      .expect(200);
    expect(owner.body.project.title).toBe('A private project draft');
    const list = await request(api()).get('/projects').expect(200);
    expect(list.body.total).toBe(0);
    expect(
      (await request(api()).get('/projects/me').set(auth(client.token))).body,
    ).toMatchObject({
      draftCount: 1,
      publishedCount: 0,
      freePostingsRemaining: 2,
    });
  });
  it.each([
    { title: '' },
    { title: 'abcd' },
    { title: 'x'.repeat(101) },
    { title: 'Valid Title', description: 'x'.repeat(3001) },
    { title: 'Valid Title', requiredSkills: ['nestjs', 'nestjs'] },
    { title: 'Valid Title', requiredSkills: ['not-a-skill'] },
    { title: 'Valid Title', budget: { min: 1, currency: 'USD' } },
    { title: 'Valid Title', budget: { min: -1, max: 2, currency: 'USD' } },
    { title: 'Valid Title', budget: { min: 3, max: 2, currency: 'USD' } },
    { title: 'Valid Title', budget: { min: 1, max: 2, currency: 'EUR' } },
    { title: 'Valid Title', engagementType: 'Freelance' },
    { title: 'Valid Title', estimatedDuration: '2 years' },
  ])('validates draft fields %j', async (body) => {
    await draft(body).expect(400);
    expect(
      (await request(api()).get('/projects/me').set(auth(client.token))).body
        .draftCount,
    ).toBe(0);
  });
  it('enforces maximum10 private drafts atomically, while direct publication stays available', async () => {
    for (let i = 0; i < 9; i++)
      await draft({ title: `Private Draft ${i}` }).expect(201);
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        draft({ title: `Racing Draft ${i}` }),
      ),
    );
    expect(results.filter((v) => v.status === 201)).toHaveLength(1);
    expect(
      (await request(api()).get('/projects/me').set(auth(client.token))).body,
    ).toMatchObject({
      draftCount: 10,
      canCreateDraft: false,
      canPublishNew: true,
    });
    await publishNew().expect(201);
    expect(
      (await request(api()).get('/projects/me').set(auth(client.token))).body
        .draftCount,
    ).toBe(10);
  });
  it('US28 publishes directly with no draft and public Client displayName only', async () => {
    await request(api())
      .put('/clients/me/profile')
      .set(auth(client.token))
      .send({ fullName: 'Project Client', companyName: 'Public Company' })
      .expect(200);
    const result = await publishNew(
      projectFields({
        budget: { min: 50, max: 100, currency: 'USD' },
        estimatedDuration: '1 to 3 months',
      }),
    ).expect(201);
    expect(result.body.project.status).toBe('Open');
    const page = await request(api())
      .get(`/projects/${result.body.project.id}`)
      .expect(200);
    expect(page.body.client).toEqual({
      id: client.id,
      displayName: 'Public Company',
      verified: false,
    });
    expect(JSON.stringify(page.body)).not.toMatch(
      /email|password|clientProfile|teamLease|historicalParticipantIds/,
    );
    expect(
      (await request(api()).get('/projects/me').set(auth(client.token))).body,
    ).toMatchObject({
      draftCount: 0,
      publishedCount: 1,
      freePostingsRemaining: 1,
    });
  });
  it('US28 publishes a complete saved draft once, validates confirmation and retains creation date', async () => {
    const created = await draft(projectFields()).expect(201),
      id = created.body.project.id;
    const preview = await request(api())
      .get(`/projects/${id}/publish-eligibility`)
      .set(auth(client.token))
      .expect(200);
    expect(preview.body.freePostingsRemaining).toBe(2);
    await request(api())
      .post(`/projects/${id}/publish`)
      .set(auth(client.token))
      .send({ confirm: false, expectedRevision: 0 })
      .expect(400);
    const result = await request(api())
      .post(`/projects/${id}/publish`)
      .set(auth(client.token))
      .send({ confirm: true, expectedRevision: preview.body.expectedRevision })
      .expect(200);
    expect(result.body.project.createdAt).toBe(created.body.project.createdAt);
    await request(api())
      .post(`/projects/${id}/publish`)
      .set(auth(client.token))
      .send({ confirm: true, expectedRevision: 0 })
      .expect(409);
    expect((await catalogModel().findById(client.id))?.publishedCount).toBe(1);
  });
  it('US28 can complete a title-only draft from form fields in one publication write', async () => {
    const created = await draft().expect(201);
    await request(api())
      .post(`/projects/${created.body.project.id}/publish`)
      .set(auth(client.token))
      .send({ ...projectFields(), confirm: true, expectedRevision: 0 })
      .expect(200);
    expect((await catalogModel().findById(client.id))?.publishedCount).toBe(1);
  });
  it.each([
    { description: 'short' },
    { description: '' },
    { requiredSkills: [] },
    { engagementType: undefined },
    { requiredSkills: ['unknown'] },
    { confirm: false },
  ])('validates required publication fields %j', async (extra) => {
    await publishNew(projectFields(extra)).expect(400);
    expect(
      (await catalogModel().findById(client.id))?.publishedCount ?? 0,
    ).toBe(0);
  });
  it('US28 prevents concurrent third publication and duplicate direct publication requestId', async () => {
    const requestId = randomUUID(),
      body = { ...projectFields(), requestId };
    const duplicate = await Promise.all([publishNew(body), publishNew(body)]);
    expect(duplicate.map((v) => v.status).sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    const results = await Promise.all(
      Array.from({ length: 4 }, () => publishNew()),
    );
    expect(results.filter((v) => v.status === 201)).toHaveLength(1);
    expect(
      results.filter((v) => v.body.code === 'PROJECT_PUBLISH_LIMIT'),
    ).toHaveLength(3);
    expect((await catalogModel().findById(client.id))?.publishedCount).toBe(2);
  });
  it('US28 Closed projects still consume quota, third attempt keeps draft and failed writes keep state', async () => {
    await publishNew().expect(201);
    await publishNew().expect(201);
    await catalogModel().updateOne(
      { _id: client.id },
      { $set: { 'projects.$[].status': 'Closed' } },
    );
    const created = await draft(projectFields()).expect(201);
    await request(api())
      .post(`/projects/${created.body.project.id}/publish`)
      .set(auth(client.token))
      .send({ confirm: true, expectedRevision: 0 })
      .expect(403);
    expect(
      (await catalogModel().findById(client.id))?.projects.find(
        (v) => v.id === created.body.project.id,
      )?.status,
    ).toBe('Draft');
  });
  it('project publication DB failure keeps draft and quota; unauthorized users cannot create/publish', async () => {
    const created = await draft(projectFields()).expect(201);
    vi.spyOn(catalogModel(), 'updateOne').mockImplementationOnce(() => {
      throw new Error('DB down');
    });
    await request(api())
      .post(`/projects/${created.body.project.id}/publish`)
      .set(auth(client.token))
      .send({ confirm: true, expectedRevision: 0 })
      .expect(503);
    expect((await catalogModel().findById(client.id))?.publishedCount).toBe(0);
    await request(api())
      .post('/projects/drafts')
      .send({ title: 'Visitor Project' })
      .expect(401);
    await request(api())
      .post('/projects/drafts')
      .set(auth())
      .send({ title: 'Developer Project' })
      .expect(403);
    const other = await identity(UserRole.Client);
    await request(api())
      .post(`/projects/${created.body.project.id}/publish`)
      .set(auth(other.token))
      .send({ confirm: true, expectedRevision: 0 })
      .expect(404);
  });
  it('live running-project blocker and historical participation survive departure until Closed', async () => {
    const id = await joinedTeam();
    const created = await publishNew().expect(201);
    await catalogModel().updateOne(
      { _id: client.id, 'projects.id': created.body.project.id },
      {
        $set: {
          'projects.$.status': 'In Progress',
          'projects.$.assignedTeamId': id,
          'projects.$.activeParticipantIds': [lead.id, member.id],
          'projects.$.historicalParticipantIds': [lead.id, member.id],
        },
      },
    );
    await disband(id).expect(409);
    await request(api())
      .post(`/teams/${id}/leave`)
      .set(auth(member.token))
      .send({ confirm: true })
      .expect(200);
    await app.get(TeamsService).drain();
    let catalog = await catalogModel().findById(client.id);
    expect(catalog?.projects[0].activeParticipantIds).toEqual([lead.id]);
    expect(catalog?.projects[0].historicalParticipantIds).toContain(member.id);
    await request(api())
      .delete('/auth/account')
      .set(auth(member.token))
      .send({ currentPassword: password, confirmDeletion: true })
      .expect(409);
    await catalogModel().updateOne(
      { _id: client.id },
      { $set: { 'projects.$[].status': 'Closed' } },
    );
    await request(api())
      .delete('/auth/account')
      .set(auth(member.token))
      .send({ currentPassword: password, confirmDeletion: true })
      .expect(200);
  });
  it('deleting Client removes private drafts and closes published projects with durable cleanup', async () => {
    await draft().expect(201);
    await publishNew().expect(201);
    await request(api())
      .delete('/auth/account')
      .set(auth(client.token))
      .send({ currentPassword: password, confirmDeletion: true })
      .expect(200);
    const catalog = await catalogModel().findById(client.id);
    expect(catalog?.ownerDeleted).toBe(true);
    expect(catalog?.projects).toHaveLength(1);
    expect(catalog?.projects[0].status).toBe('Closed');
  });
  it('migrates legacy team live flags and indexes without removing team data', async () => {
    const id = await create();
    await teams.collection.createIndex(
      { normalizedName: 1 },
      { unique: true, name: 'normalizedName_1' },
    );
    await teams.collection.createIndex(
      { leaderId: 1, leadSlot: 1 },
      { unique: true, name: 'leaderId_1_leadSlot_1' },
    );
    await teams.collection.updateMany({}, { $unset: { live: '' } });
    const access = new TeamAccessService(
      teams,
      app.get(ProfilesRepository),
      app.get(UserOperationService),
    );
    await access.initialize();
    expect((await teams.findById(id))?.live).toBe(true);
    const indexes = await teams.collection.indexes();
    expect(indexes.some((v) => v.name === 'normalizedName_1')).toBe(false);
    expect(indexes.some((v) => v.name === 'team_live_name_unique')).toBe(true);
  });
  it('pending invitations remain valid after previous Lead transfers, leaves and deletes their account', async () => {
    const id = await joinedTeam(),
      other = await identity();
    const invitationId = await invite(id, other.id);
    await request(api())
      .post(`/teams/${id}/leadership`)
      .set(auth())
      .send({ confirm: true, memberId: member.id })
      .expect(200);
    await request(api())
      .delete('/auth/account')
      .set(auth())
      .send({ currentPassword: password, confirmDeletion: true })
      .expect(200);
    const team = await teams.findById(id);
    expect(team?.invitations.find((v) => v.id === invitationId)?.status).toBe(
      'Pending',
    );
    await respond(invitationId, 'Accept', other.token).expect(200);
  });
  it('acceptance racing disband cannot restore membership or expose a deleted team', async () => {
    const id = await create(),
      invitationId = await invite(id);
    const results = await Promise.all([respond(invitationId), disband(id)]);
    expect(results[1].status).toBe(200);
    expect([200, 404]).toContain(results[0].status);
    const team = await teams.findById(id);
    expect(team?.live).toBe(false);
    expect(team?.members).toEqual([]);
    await request(api()).get(`/teams/${id}/profile`).expect(404);
    await disband(id).expect(404);
  });
  it('a team portfolio save cannot commit after leadership changes during upload', async () => {
    const id = await joinedTeam();
    const service = app.get(S3Service),
      upload = service.uploadImage.bind(service);
    vi.spyOn(service, 'uploadImage').mockImplementationOnce(async (...args) => {
      const result = await upload(...args);
      await teams.updateOne(
        { _id: id },
        { $set: { leaderId: member.id }, $inc: { revision: 1 } },
      );
      return result;
    });
    await request(api())
      .post(`/teams/${id}/portfolio`)
      .set(auth())
      .field('title', 'Stale Lead')
      .field('technologies', '["nestjs"]')
      .attach('images', png, 'one.png')
      .expect(403);
    expect((await teams.findById(id))?.portfolio).toEqual([]);
    expect(disk.keys()).toEqual([]);
  });
  it('closed project history labels a disbanded team without its former public link', async () => {
    const id = await create(),
      published = await publishNew().expect(201);
    await catalogModel().updateOne(
      { _id: client.id, 'projects.id': published.body.project.id },
      {
        $set: {
          'projects.$.status': 'Closed',
          'projects.$.assignedTeamId': id,
        },
      },
    );
    await disband(id).expect(200);
    const page = await request(api())
      .get(`/projects/${published.body.project.id}`)
      .expect(200);
    expect(page.body.team).toMatchObject({
      displayName: 'Disbanded Team',
      unavailable: true,
    });
    expect(page.body.team.path).toBeUndefined();
  });
  it('publication refuses a stale confirmation revision without consuming quota', async () => {
    const saved = await draft(projectFields()).expect(201),
      id = saved.body.project.id;
    await catalogModel().updateOne(
      { _id: client.id, 'projects.id': id },
      { $inc: { 'projects.$.revision': 1, revision: 1 } },
    );
    await request(api())
      .post(`/projects/${id}/publish`)
      .set(auth(client.token))
      .send({ confirm: true, expectedRevision: 0 })
      .expect(409);
    expect((await catalogModel().findById(client.id))?.publishedCount).toBe(0);
  });
  it('US64 hides a suspended Client open project and preserves its status for reactivation', async () => {
    const published = await publishNew().expect(201);
    await users.updateOne(
      { _id: client.id },
      {
        $set: {
          status: UserStatus.Suspended,
          fullName: 'Client Person',
          clientProfile: {
            companyName: 'Client Company',
            about: 'Private details',
            country: 'EG',
            website: '',
            updatedAt: new Date(),
          },
        },
      },
    );
    await request(api())
      .get(`/projects/${published.body.project.id}`)
      .expect(404);
    await users.updateOne(
      { _id: client.id },
      { $set: { status: UserStatus.Active } },
    );
    const result = await request(api())
      .get(`/projects/${published.body.project.id}`)
      .expect(200);
    expect(result.body.project.status).toBe('Open');
    expect(result.body.client).toMatchObject({
      id: client.id,
      displayName: 'Client Company',
    });
  });
  it('US29 edits Draft/Open without consuming quota and rejects stale/foreign edits', async () => {
    const saved = await draft().expect(201),
      id = saved.body.project.id;
    const edit = () =>
      request(api())
        .put(`/projects/${id}`)
        .set(auth(client.token))
        .send({ title: 'Updated draft title', expectedRevision: 0 });
    const results = await Promise.all([edit(), edit()]);
    expect(results.map((v) => v.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
    expect((await catalogModel().findById(client.id))?.publishedCount).toBe(0);
    const foreign = await identity(UserRole.Client);
    await request(api())
      .put(`/projects/${id}`)
      .set(auth(foreign.token))
      .send({ title: 'Foreign edit attempt', expectedRevision: 1 })
      .expect(404);
    await request(api())
      .post(`/projects/${id}/publish`)
      .set(auth(client.token))
      .send({ ...projectFields(), confirm: true, expectedRevision: 1 })
      .expect(200);
    await request(api())
      .put(`/projects/${id}`)
      .set(auth(client.token))
      .send({
        ...projectFields(),
        title: 'Public title updated',
        expectedRevision: 2,
      })
      .expect(200);
    expect((await catalogModel().findById(client.id))?.publishedCount).toBe(1);
  });
  it('US29 locks engagement after any application and notifies only Pending recipients for material changes', async () => {
    const result = await publishNew().expect(201),
      id = result.body.project.id;
    const integration = app.get(ProjectIntegrationService);
    const unregister = integration.register({
      name: 'test-applications',
      handle: async () => {},
      applications: async () => ({
        hasEverApplied: true,
        pendingCount: 1,
        pendingRecipientIds: [member.id],
        individualApplied: false,
        appliedTeamIds: [],
      }),
    });
    try {
      await request(api())
        .put(`/projects/${id}`)
        .set(auth(client.token))
        .send({
          ...projectFields({ engagementType: 'Individual' }),
          expectedRevision: 0,
        })
        .expect(409);
      await request(api())
        .put(`/projects/${id}`)
        .set(auth(client.token))
        .send({
          ...projectFields({ title: 'Material title update' }),
          expectedRevision: 0,
        })
        .expect(200);
      await app.get(ProjectsService).drain();
      const notices = await request(api())
        .get('/notifications/projects')
        .set(auth(member.token))
        .expect(200);
      expect(notices.body.items).toHaveLength(1);
      expect(mail.sendProjectUpdateEmail).not.toHaveBeenCalled();
      await request(api())
        .put(`/projects/${id}`)
        .set(auth(client.token))
        .send({
          ...projectFields({ title: 'Material title update' }),
          expectedRevision: 1,
        })
        .expect(200);
      await app.get(ProjectsService).drain();
      expect(
        await app.get(getModelToken(PROJECT_EVENT_MODEL)).countDocuments(),
      ).toBe(1);
      expect(
        (await catalogModel().findById(client.id))?.projects[0]
          .firstApplicationAt,
      ).toBeDefined();
    } finally {
      unregister();
    }
  });
  it('US30 closes permanently with private reason, no quota refund and no duplicate close event', async () => {
    const saved = await publishNew().expect(201),
      id = saved.body.project.id;
    await request(api())
      .post(`/projects/${id}/close`)
      .set(auth(client.token))
      .send({ outcome: 'Completed', confirm: true })
      .expect(409);
    await request(api())
      .post(`/projects/${id}/close`)
      .set(auth(client.token))
      .send({
        outcome: 'Cancelled',
        reason: 'Private client decision',
        confirm: true,
      })
      .expect(200);
    const publicView = await request(api()).get(`/projects/${id}`).expect(200);
    expect(publicView.body.project).toMatchObject({
      status: 'Closed',
      closedOutcome: 'Cancelled',
    });
    expect(JSON.stringify(publicView.body)).not.toContain(
      'Private client decision',
    );
    expect(
      (await request(api()).get(`/projects/${id}`).set(auth(client.token))).body
        .project.closedReason,
    ).toBe('Private client decision');
    await request(api())
      .post(`/projects/${id}/close`)
      .set(auth(client.token))
      .send({ outcome: 'Completed', confirm: true })
      .expect(409);
    await request(api())
      .put(`/projects/${id}`)
      .set(auth(client.token))
      .send({ ...projectFields(), expectedRevision: 1 })
      .expect(409);
    await app.get(ProjectsService).drain();
    expect(
      await app
        .get(getModelToken(PROJECT_EVENT_MODEL))
        .countDocuments({ kind: 'closed' }),
    ).toBe(1);
    expect((await catalogModel().findById(client.id))?.publishedCount).toBe(1);
    expect(
      (await request(api()).get('/search').query({ type: 'Projects' })).body
        .total,
    ).toBe(0);
  });
  it('US30 completion releases team/account blockers and retries SMTP from durable events', async () => {
    const teamId = await joinedTeam(),
      published = await publishNew().expect(201),
      id = published.body.project.id;
    await catalogModel().updateOne(
      { _id: client.id },
      {
        $set: {
          'projects.0.status': 'In Progress',
          'projects.0.assignedTeamId': teamId,
          'projects.0.activeParticipantIds': [lead.id, member.id],
          'projects.0.historicalParticipantIds': [lead.id, member.id],
        },
      },
    );
    await teams.updateOne(
      { _id: teamId },
      { $set: { runningProjectIds: [id] } },
    );
    mail.sendProjectUpdateEmail.mockRejectedValueOnce(new Error('SMTP down'));
    await request(api())
      .post(`/projects/${id}/close`)
      .set(auth(client.token))
      .send({ outcome: 'Completed', confirm: true })
      .expect(200);
    await app.get(ProjectsService).drain();
    await app.get(ProjectsService).drain();
    expect((await teams.findById(teamId))?.runningProjectIds).toEqual([]);
    expect(
      await app.get(getModelToken(PROJECT_NOTIFICATION_MODEL)).countDocuments(),
    ).toBe(2);
    expect(mail.sendProjectUpdateEmail).toHaveBeenCalled();
    await disband(teamId).expect(200);
    const detail = await request(api()).get(`/projects/${id}`).expect(200);
    expect(detail.body.team.unavailable).toBe(true);
  });
  it('US30 does not notify or change state on failed close writes', async () => {
    const saved = await publishNew().expect(201),
      id = saved.body.project.id;
    const spy = vi
      .spyOn(catalogModel(), 'updateOne')
      .mockImplementationOnce(() => {
        throw new Error('database offline');
      });
    await request(api())
      .post(`/projects/${id}/close`)
      .set(auth(client.token))
      .send({ outcome: 'Cancelled', confirm: true })
      .expect(503);
    spy.mockRestore();
    expect((await catalogModel().findById(client.id))?.projects[0].status).toBe(
      'Open',
    );
    expect(
      await app.get(getModelToken(PROJECT_EVENT_MODEL)).countDocuments(),
    ).toBe(0);
  });
  it('US31 deletes only owned confirmed drafts, frees capacity and makes the old URL unavailable', async () => {
    const saved = await draft().expect(201),
      id = saved.body.project.id;
    await request(api())
      .delete(`/projects/${id}`)
      .set(auth(client.token))
      .send({ confirm: false })
      .expect(400);
    await request(api())
      .delete(`/projects/${id}`)
      .set(auth())
      .send({ confirm: true })
      .expect(403);
    await request(api())
      .delete(`/projects/${id}`)
      .set(auth(client.token))
      .send({ confirm: true })
      .expect(200);
    await request(api())
      .delete(`/projects/${id}`)
      .set(auth(client.token))
      .send({ confirm: true })
      .expect(404);
    await request(api()).get(`/projects/${id}`).expect(404);
    const own = await request(api())
      .get('/projects/me')
      .set(auth(client.token))
      .expect(200);
    expect(own.body).toMatchObject({ draftCount: 0, freePostingsRemaining: 2 });
    const published = await publishNew().expect(201);
    await request(api())
      .delete(`/projects/${published.body.project.id}`)
      .set(auth(client.token))
      .send({ confirm: true })
      .expect(409);
  });
  it('US31 delete-versus-publish commits only one state transition', async () => {
    const saved = await draft(projectFields()).expect(201),
      id = saved.body.project.id;
    const results = await Promise.all([
      request(api())
        .delete(`/projects/${id}`)
        .set(auth(client.token))
        .send({ confirm: true }),
      request(api())
        .post(`/projects/${id}/publish`)
        .set(auth(client.token))
        .send({ confirm: true, expectedRevision: 0 }),
    ]);
    expect(results.filter((v) => v.status === 200)).toHaveLength(1);
    const catalog = await catalogModel().findById(client.id);
    expect(catalog?.publishedCount).toBe(catalog?.projects.length ? 1 : 0);
  });
  it('US32 exposes In Progress publicly, preserves Draft privacy and gates individual/team actions', async () => {
    const published = await publishNew(
        projectFields({ engagementType: 'Either' }),
      ).expect(201),
      id = published.body.project.id;
    let result = await request(api())
      .get(`/projects/${id}`)
      .set(auth())
      .expect(200);
    expect(result.body.actions).toMatchObject({
      apply: true,
      applyAsTeam: false,
      report: true,
    });
    await joinedTeam();
    result = await request(api())
      .get(`/projects/${id}`)
      .set(auth())
      .expect(200);
    expect(result.body.actions.applyAsTeam).toBe(true);
    await users.updateOne(
      { _id: lead.id },
      { $set: { profileComplete: false } },
    );
    result = await request(api())
      .get(`/projects/${id}`)
      .set(auth())
      .expect(200);
    expect(result.body.actions).toMatchObject({
      apply: false,
      applyAsTeam: false,
      completeProfileHint: true,
    });
    await catalogModel().updateOne(
      { _id: client.id },
      { $set: { 'projects.0.status': 'In Progress' } },
    );
    result = await request(api()).get(`/projects/${id}`).expect(200);
    expect(result.body.actions).toMatchObject({
      apply: false,
      applyAsTeam: false,
      loginHint: true,
    });
    expect(JSON.stringify(result.body)).not.toMatch(
      /pendingApplicationCount|activeParticipantIds|requestId|ownerId/,
    );
  });
  it('US32 hides owner application counts from visitors and suppresses matching prior applications', async () => {
    await joinedTeam();
    const saved = await publishNew(
        projectFields({ engagementType: 'Either' }),
      ).expect(201),
      id = saved.body.project.id;
    const team = await teams.findOne({ leaderId: lead.id });
    const unregister = app.get(ProjectIntegrationService).register({
      name: 'test-application-actions',
      handle: async () => {},
      applications: async () => ({
        hasEverApplied: true,
        pendingCount: 2,
        pendingRecipientIds: [member.id],
        individualApplied: true,
        appliedTeamIds: [team!._id],
      }),
    });
    try {
      const owner = await request(api())
        .get(`/projects/${id}`)
        .set(auth(client.token))
        .expect(200);
      expect(owner.body.project.pendingApplicationCount).toBe(2);
      const developer = await request(api())
        .get(`/projects/${id}`)
        .set(auth())
        .expect(200);
      expect(developer.body.actions).toMatchObject({
        apply: false,
        applyAsTeam: false,
        alreadyApplied: true,
        alreadyAppliedAsTeam: true,
      });
      expect(developer.body.project.pendingApplicationCount).toBeUndefined();
      expect(
        (await request(api()).get(`/projects/${id}`)).body.project
          .pendingApplicationCount,
      ).toBeUndefined();
    } finally {
      unregister();
    }
  });
  it('US33 paginates ten projects after status filtering and orders by update with per-tab counts', async () => {
    // Legacy fixture intentionally exceeds the current aggregate/free quota caps.
    const now = Date.now();
    await catalogModel().collection.insertOne({
      _id: client.id,
      revision: 0,
      publishedCount: 2,
      ownerDeleted: false,
      projects: Array.from({ length: 25 }, (_, i) => ({
        id: randomUUID(),
        title: `Legacy project ${i}`,
        description: '',
        requiredSkills: [],
        status: i < 15 ? 'Closed' : 'Draft',
        revision: 0,
        createdAt: new Date(now - i * 1000),
        updatedAt: new Date(now + i * 1000),
        activeParticipantIds: [],
        historicalParticipantIds: [],
      })),
    } as never);
    const first = await request(api())
      .get('/projects/me')
      .query({ status: 'Closed', page: 1 })
      .set(auth(client.token))
      .expect(200);
    const second = await request(api())
      .get('/projects/me')
      .query({ status: 'Closed', page: 2 })
      .set(auth(client.token))
      .expect(200);
    expect(first.body).toMatchObject({
      total: 15,
      limit: 10,
      counts: { All: 25, Draft: 10, Closed: 15 },
      freePostingsRemaining: 0,
    });
    expect(first.body.projects[0].title).toBe('Legacy project 14');
    expect(second.body.projects).toHaveLength(5);
    expect(
      first.body.projects.every(
        (p: { actions: { edit: boolean } }) => !p.actions.edit,
      ),
    ).toBe(true);
  });
  async function draftFile() {
    return request(api())
      .post('/projects/drafts')
      .set(auth(client.token))
      .field('title', 'A draft with references')
      .attach('files', Buffer.from('Requirements text'), 'requirements.txt')
      .expect(201);
  }
  it('US34 scans selected files without storage and returns independent per-file results', async () => {
    const result = await request(api())
      .post('/projects/files/validate')
      .set(auth(client.token))
      .attach('files', Buffer.from('Good text'), 'brief.txt')
      .attach('files', Buffer.from('MZfake executable'), 'virus.exe')
      .expect(200);
    expect(result.body).toMatchObject({ stored: false, rescanOnSave: true });
    expect(
      result.body.files.map((v: { accepted: boolean }) => v.accepted),
    ).toEqual([true, false]);
    expect((await disk.list()).entries).toHaveLength(0);
    await request(api())
      .post('/projects/files/validate')
      .set(auth())
      .attach('files', Buffer.from('Text'), 'brief.txt')
      .expect(403);
  });
  it('US34 keeps references private, requires login for download and preserves original bytes/name', async () => {
    const saved = await draftFile(),
      id = saved.body.project.id;
    const mine = await request(api())
        .get(`/projects/${id}`)
        .set(auth(client.token))
        .expect(200),
      file = mine.body.project.files[0];
    expect(file.filename).toBe('requirements.txt');
    expect(JSON.stringify(file)).not.toMatch(/private\/projects|\.key|https:/);
    await request(api()).get(file.downloadPath).expect(401);
    await request(api()).get(file.downloadPath).set(auth()).expect(404);
    await request(api())
      .post(`/projects/${id}/publish`)
      .set(auth(client.token))
      .send({ ...projectFields(), confirm: true, expectedRevision: 0 })
      .expect(200);
    const visitor = await request(api()).get(`/projects/${id}`).expect(200);
    expect(visitor.body.project.files).toBeUndefined();
    expect(JSON.stringify(visitor.body)).not.toContain('requirements.txt');
    const download = await request(api())
      .get(file.downloadPath)
      .set(auth())
      .expect(200);
    expect(download.text).toBe('Requirements text');
    expect(download.headers['content-disposition']).toContain(
      'requirements.txt',
    );
    expect(download.headers['cache-control']).toContain('no-store');
  });
  it('US34 rejects scan failures without storing files or creating a draft', async () => {
    vi.spyOn(app.get(ClamAvService), 'scan').mockRejectedValueOnce(
      new Error('scanner unavailable'),
    );
    await request(api())
      .post('/projects/drafts')
      .set(auth(client.token))
      .field('title', 'A draft with references')
      .attach('files', Buffer.from('Text'), 'requirements.txt')
      .expect(503);
    expect((await disk.list()).entries).toHaveLength(0);
    expect(await catalogModel().countDocuments()).toBe(0);
  });
  it('US34 removes references durably without material-change notification and preserves retained ones', async () => {
    const saved = await draftFile(),
      id = saved.body.project.id;
    await request(api())
      .put(`/projects/${id}`)
      .set(auth(client.token))
      .send({
        title: 'A draft with references',
        retainedFileIds: [],
        expectedRevision: 0,
      })
      .expect(200);
    await app.get(ProjectsService).drain();
    expect((await disk.list()).entries).toHaveLength(0);
    expect(
      await app.get(getModelToken(PROJECT_EVENT_MODEL)).countDocuments(),
    ).toBe(0);
  });
  it('US34 rolls back new objects on stale saves and cleans deleted draft files', async () => {
    const saved = await draftFile(),
      id = saved.body.project.id;
    await request(api())
      .put(`/projects/${id}`)
      .set(auth(client.token))
      .field('title', 'New reference attempt')
      .field('expectedRevision', '99')
      .attach('files', Buffer.from('Other text'), 'other.txt')
      .expect(409);
    expect((await disk.list()).entries).toHaveLength(1);
    await request(api())
      .delete(`/projects/${id}`)
      .set(auth(client.token))
      .send({ confirm: true })
      .expect(200);
    await app.get(ProjectsService).drain();
    expect((await disk.list()).entries).toHaveLength(0);
  });
  it('US35 matches all words across fields with Arabic normalization and includes Not Available opt-outs', async () => {
    await users.updateOne(
      { _id: lead.id },
      {
        $set: {
          fullName: 'إِبْراهـيم مبرمجة ١٢٣',
          'developerProfile.headline': 'Backend Expert',
          'developerProfile.availability': 'Not Available',
          'developerProfile.appearInRecommendations': false,
        },
      },
    );
    const found = await request(api())
      .get('/search')
      .query({ keyword: 'ابراهيم مبرمجه 123 backend' })
      .expect(200);
    expect(found.body.items.map((v: { id: string }) => v.id)).toEqual([
      lead.id,
    ]);
    expect(found.body.items[0].availability).toBe('Not Available');
    expect(JSON.stringify(found.body)).not.toMatch(
      /@example.com|passwordHash|teamLease|normalizedSearch/,
    );
    expect(
      (await request(api()).get('/search').query({ keyword: 'ibrahim' })).body
        .total,
    ).toBe(0);
    await users.updateOne(
      { _id: lead.id },
      { $set: { status: UserStatus.Suspended } },
    );
    expect(
      (await request(api()).get('/search').query({ keyword: 'ابراهيم' })).body
        .total,
    ).toBe(0);
  });
  it('US35 searches skill labels literally and only live Active teams/Open projects', async () => {
    await users.updateOne(
      { _id: lead.id },
      { $set: { 'developerProfile.skills': ['csharp'] } },
    );
    expect(
      (await request(api()).get('/search').query({ keyword: 'C#' })).body.total,
    ).toBe(1);
    const id = await create('Searchable Builders');
    expect(
      (
        await request(api())
          .get('/search')
          .query({ type: 'Teams', keyword: 'Searchable' })
      ).body.total,
    ).toBe(0);
    await respond(await invite(id)).expect(200);
    expect(
      (
        await request(api())
          .get('/search')
          .query({ type: 'Teams', keyword: 'searchable C#' })
      ).body.total,
    ).toBe(1);
    const published = await publishNew(
      projectFields({
        title: 'Findable platform title',
        description:
          'A custom React platform description for the public project. Enough details are included here.',
      }),
    ).expect(201);
    await draft({ title: 'Findable private draft' }).expect(201);
    expect(
      (
        await request(api())
          .get('/search')
          .query({ type: 'Projects', keyword: 'findable react' })
      ).body.total,
    ).toBe(1);
    await catalogModel().updateOne(
      { _id: client.id },
      { $set: { 'projects.0.status': 'In Progress' } },
    );
    expect(
      (
        await request(api())
          .get('/search')
          .query({ type: 'Projects', keyword: 'findable' })
      ).body.total,
    ).toBe(0);
    expect(published.body.project.id).toBeDefined();
  });
  it('US36 combines Developer filters, skill any/all and Admin verification independently of email', async () => {
    await users.updateOne(
      { _id: lead.id },
      {
        $set: {
          developerVerified: true,
          'developerProfile.skills': ['nestjs', 'mongodb'],
          'developerProfile.yearsOfExperience': 3,
          'developerProfile.country': 'EG',
          'developerProfile.availability': 'Busy',
        },
      },
    );
    let result = await request(api())
      .get('/search')
      .query({
        skills: 'nestjs,mongodb',
        skillsMode: 'all',
        experience: '3-4',
        country: 'EG',
        availability: 'Busy,Available',
        verifiedOnly: 'true',
      })
      .expect(200);
    expect(result.body.total).toBe(1);
    result = await request(api())
      .get('/search')
      .query({
        skills: 'nestjs,mongodb',
        skillsMode: 'all',
        verifiedOnly: 'false',
      })
      .expect(200);
    expect(result.body.total).toBe(1);
    result = await request(api())
      .get('/search')
      .query({ skills: 'nestjs,mongodb', skillsMode: 'any' })
      .expect(200);
    expect(result.body.total).toBe(2);
  });
  it('US36 project budgets require whole containment in one currency, with one-sided bounds supported', async () => {
    await publishNew(
      projectFields({
        budget: { min: 100, max: 500, currency: 'USD' },
        engagementType: 'Either',
        estimatedDuration: '1 to 3 months',
      }),
    ).expect(201);
    const find = (query: Record<string, string>) =>
      request(api())
        .get('/search')
        .query({ type: 'Projects', ...query });
    expect((await find({ currency: 'USD', budgetMin: '150' })).body.total).toBe(
      0,
    );
    expect(
      (
        await find({
          currency: 'USD',
          budgetMin: '100',
          budgetMax: '500',
          engagementType: 'Individual',
          durations: '1 to 3 months',
          publishedWithin: '24h',
        })
      ).body.total,
    ).toBe(1);
    expect(
      (await find({ currency: 'EGP', budgetMax: '1000' })).body.total,
    ).toBe(0);
    expect((await find({ currency: 'USD', budgetMax: '499' })).body.total).toBe(
      0,
    );
  });
  it('US37 ranks the entire result set before pagination with deterministic ties and persistent state', async () => {
    await users.updateMany(
      { role: UserRole.Developer },
      { $set: { profileComplete: false } },
    );
    const ids = [];
    for (let i = 0; i < 12; i++) {
      const id = new Types.ObjectId();
      ids.push(String(id));
      await users.create({
        _id: id,
        fullName: `Search Member ${i}`,
        email: `${String(id)}@example.com`,
        passwordHash: encoded,
        role: UserRole.Developer,
        status: UserStatus.Active,
        provider: 'password',
        accountType: 'User',
        termsAcceptedAt: new Date(),
        profileComplete: true,
        developerProfile: {
          headline: 'Search',
          skills: ['nestjs'],
          yearsOfExperience: i,
          links: [],
          availability: 'Busy',
          appearInRecommendations: true,
          portfolio: [],
          createdAt: new Date(),
          updatedAt: new Date('2026-01-01'),
        },
      });
    }
    const first = await request(api())
      .get('/search')
      .query({ keyword: 'search', sort: 'most-experienced', page: 1 })
      .expect(200);
    const second = await request(api())
      .get('/search')
      .query({ keyword: 'search', sort: 'most-experienced', page: 2 })
      .expect(200);
    expect(
      first.body.items.map(
        (v: { yearsOfExperience: number }) => v.yearsOfExperience,
      ),
    ).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    expect(
      second.body.items.map(
        (v: { yearsOfExperience: number }) => v.yearsOfExperience,
      ),
    ).toEqual([1, 0]);
    expect(first.body.total).toBe(12);
    expect(first.body.stateUrl).toContain('sort=most-experienced');
    expect((await request(api()).get(first.body.stateUrl)).body.items).toEqual(
      first.body.items,
    );
    expect(
      (await request(api()).get('/search').query({ sort: 'invalid-sort' })).body
        .sort,
    ).toBe('best-match');
  });
  it.each([
    { keyword: 'a' },
    { skills: 'unknown-skill' },
    { country: 'XX' },
    { type: 'Projects', budgetMin: 100 },
    { type: 'Teams', verifiedOnly: true },
    { type: 'Projects', budgetMin: 300, budgetMax: 100, currency: 'USD' },
  ])('US35-US36 rejects invalid search input %j', async (query) => {
    const result = await request(api()).get('/search').query(query).expect(400);
    expect(result.body.code).toBe('VALIDATION_FAILED');
    expect(result.body.message.ar).toBeTruthy();
  });
  it('documents all new routes with request/response schemas and file contracts', async () => {
    const swagger = (await request(api()).get('/api/docs-json').expect(200))
      .body;
    const verbs = new Set(['get', 'post', 'put', 'patch', 'delete']);
    expect(
      Object.values(swagger.paths).flatMap((path) =>
        Object.keys(path as object).filter((method) => verbs.has(method)),
      ),
    ).toHaveLength(79);
    for (const path of [
      '/teams',
      '/teams/{id}',
      '/team-invitations/{id}/respond',
      '/clients/me/profile',
      '/developers/me/portfolio/{itemId}',
    ])
      expect(swagger.paths[path]).toBeDefined();
    expect(
      swagger.paths['/teams'].post.requestBody.content['multipart/form-data']
        .schema.$ref,
    ).toContain('SaveTeamRequest');
    expect(
      swagger.paths['/teams'].post.responses['201'].content['application/json']
        .schema.$ref,
    ).toContain('TeamSavedResponse');
    expect(
      swagger.paths['/team-invitations/{id}/respond'].post.responses['409'],
    ).toBeDefined();
    expect(
      swagger.components.schemas.EditPortfolioRequest.properties
        .retainedImageIds,
    ).toBeDefined();
    expect(
      swagger.paths['/projects/{id}'].put.requestBody.content[
        'application/json'
      ].schema.$ref,
    ).toContain('EditProjectRequest');
    expect(
      swagger.paths['/projects/{id}'].put.requestBody.content[
        'multipart/form-data'
      ].schema.allOf[1].properties.files.items.format,
    ).toBe('binary');
    expect(
      swagger.paths['/projects/{id}/files/{fileId}'].get.responses['200']
        .content['application/octet-stream'],
    ).toBeDefined();
    expect(
      swagger.paths['/search'].get.parameters.map(
        (p: { name: string }) => p.name,
      ),
    ).toContain('skillsMode');
    for (const match of JSON.stringify(swagger).matchAll(
      /"\$ref":"#\/components\/schemas\/([^"]+)"/g,
    ))
      expect(
        swagger.components.schemas[match[1]],
        `Unresolved schema ${match[1]}`,
      ).toBeDefined();
  });
  it('US34 refuses excessive, foreign or immutable references without changing committed files', async () => {
    const saved = await draftFile(),
      id = saved.body.project.id;
    const result = request(api())
      .post('/projects/drafts')
      .set(auth(client.token))
      .field('title', 'Too many selected files');
    for (let i = 0; i < 6; i++)
      result.attach('files', Buffer.from('Text'), `file${i}.txt`);
    await result.expect(400);
    await request(api())
      .put(`/projects/${id}`)
      .set(auth(client.token))
      .send({
        title: 'A draft with references',
        expectedRevision: 0,
        retainedFileIds: [randomUUID()],
      })
      .expect(409);
    await request(api())
      .post(`/projects/${id}/publish`)
      .set(auth(client.token))
      .send({ ...projectFields(), confirm: true, expectedRevision: 0 })
      .expect(200);
    const current = await request(api())
      .get(`/projects/${id}`)
      .set(auth(client.token))
      .expect(200);
    const originalFiles = current.body.project.files;
    await request(api())
      .put(`/projects/${id}`)
      .set(auth(client.token))
      .send({
        ...projectFields(),
        expectedRevision: 1,
        retainedFileIds: originalFiles.map((f: { id: string }) => f.id),
      })
      .expect(200);
    await app.get(ProjectsService).drain();
    expect(
      await app.get(getModelToken(PROJECT_EVENT_MODEL)).countDocuments(),
    ).toBe(0);
    await request(api())
      .post(`/projects/${id}/close`)
      .set(auth(client.token))
      .send({ outcome: 'Cancelled', confirm: true })
      .expect(200);
    await request(api())
      .put(`/projects/${id}`)
      .set(auth(client.token))
      .send({ ...projectFields(), expectedRevision: 3, retainedFileIds: [] })
      .expect(409);
    const unchanged = await request(api())
      .get(`/projects/${id}`)
      .set(auth(client.token))
      .expect(200);
    expect(unchanged.body.project.files).toEqual(originalFiles);
  });
  it('US30 email opt-out keeps private in-app notifications and recipient ownership', async () => {
    const saved = await publishNew().expect(201),
      id = saved.body.project.id;
    await request(api())
      .put('/me/preferences/projects')
      .set(auth(member.token))
      .send({ projectUpdateEmails: false })
      .expect(200);
    await catalogModel().updateOne(
      { _id: client.id },
      {
        $set: {
          'projects.0.status': 'In Progress',
          'projects.0.assignedDeveloperId': member.id,
          'projects.0.activeParticipantIds': [member.id],
        },
      },
    );
    await request(api())
      .post(`/projects/${id}/close`)
      .set(auth(client.token))
      .send({
        outcome: 'Cancelled',
        reason: 'Private cancellation reason',
        confirm: true,
      })
      .expect(200);
    await app.get(ProjectsService).drain();
    expect(mail.sendProjectUpdateEmail).not.toHaveBeenCalled();
    const notices = await request(api())
      .get('/notifications/projects')
      .set(auth(member.token))
      .expect(200);
    expect(notices.body.items[0].message.en).toContain(
      'Private cancellation reason',
    );
    await request(api())
      .put(`/notifications/projects/${notices.body.items[0].id}/read`)
      .set(auth())
      .expect(404);
    await request(api())
      .put(`/notifications/projects/${notices.body.items[0].id}/read`)
      .set(auth(member.token))
      .expect(200);
    const publicView = await request(api()).get(`/projects/${id}`).expect(200);
    expect(JSON.stringify(publicView.body)).not.toContain(
      'Private cancellation reason',
    );
  });
});
