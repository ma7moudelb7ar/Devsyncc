import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash } from 'bcrypt';
import { Model, type Connection } from 'mongoose';
import { getConnectionToken } from '@nestjs/mongoose';
import { InMemoryDisk } from '@nestjs/storage';
import request from 'supertest';
import sharp from 'sharp';
import { ProfilesModule } from '../src/profiles/profiles.module.js';
import { ProfilesRepository } from '../src/profiles/profiles.repository.js';
import { ProfilesService } from '../src/profiles/profiles.service.js';
import { ProfileEventsService } from '../src/profiles/profile-events.service.js';
import {
  ASSET_CLEANUP_MODEL,
  AssetCleanupService,
  type AssetCleanupJob,
} from '../src/profiles/asset-cleanup.service.js';
import { S3_DISK } from '../src/storage/s3.constants.js';
import { S3Service } from '../src/storage/s3.service.js';
import { MailService } from '../src/mail/mail.service.js';
import {
  USER_MODEL,
  UserRole,
  UserStatus,
  type User,
} from '../src/users/user.schema.js';
import { UsersRepository } from '../src/users/users.repository.js';
import {
  SKILL_MODEL,
  type Skill,
  SkillsRepository,
} from '../src/skills/skills.repository.js';
import { setupSwagger } from '../src/docs/swagger.js';
import { AppController } from '../src/app.controller.js';
import { AppService } from '../src/app.service.js';

describe('Developer profiles US10–12 (real HTTP and isolated MongoDB)', () => {
  let mongo: MongoMemoryServer;
  let app: INestApplication;
  let users: Model<User>;
  let skills: Model<Skill>;
  let jobs: Model<AssetCleanupJob>;
  let connection: Connection;
  let disk: InMemoryDisk;
  let userId: string;
  let token: string;
  let png: Buffer;
  let blue: Buffer;
  let encodedPassword: string;
  const password = 'ProfileTest9';
  const validProfile = (overrides: Record<string, unknown> = {}) => ({
    fullName: 'Sara Hassan',
    headline: 'Backend Developer',
    skills: ['nestjs', 'mongodb'],
    yearsOfExperience: 0,
    ...overrides,
  });
  const validItem = (overrides: Record<string, unknown> = {}) => ({
    title: 'Example project',
    technologies: ['nestjs'],
    ...overrides,
  });
  const auth = () => ({ Authorization: `Bearer ${token}` });
  const save = (body = validProfile()) =>
    request(app.getHttpServer())
      .put('/developers/me/profile')
      .set(auth())
      .send(body);
  const add = (body = validItem()) =>
    request(app.getHttpServer())
      .post('/developers/me/portfolio')
      .set(auth())
      .send(body);
  const mine = () =>
    request(app.getHttpServer()).get('/developers/me/profile').set(auth());
  const publicProfile = () =>
    request(app.getHttpServer()).get(`/developers/${userId}/profile`);

  beforeAll(async () => {
    const cached = resolve(
      'node_modules/.cache/mongodb-memory-server/mongod-x64-win32-8.2.6.exe',
    );
    const useCached = process.platform === 'win32' && existsSync(cached);
    mongo = await MongoMemoryServer.create({
      binary: {
        version: useCached ? '8.2.6' : '8.0.18',
        ...(useCached ? { systemBinary: cached } : {}),
        downloadDir: resolve('.tmp/mongodb-binaries'),
      },
      instance: { dbName: 'devsync-profiles-isolated-test' },
    });
    disk = new InMemoryDisk({
      publicUrl: 'https://media.example.com/dev-sync',
    });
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
              SALT_ROUND: 4,
              SIGNATURE_USER_TOKEN: 'fake-user-secret',
              SIGNATURE_ADMIN_TOKEN: 'fake-admin-secret',
              REFRESH_SIGNATURE_USER_TOKEN: 'fake-user-refresh',
              REFRESH_SIGNATURE_ADMIN_TOKEN: 'fake-admin-refresh',
              WEB_CLIENT_ID: 'test-client',
            }),
          ],
        }),
        MongooseModule.forRoot(mongo.getUri()),
        ProfilesModule,
      ],
    })
      .overrideProvider(S3_DISK)
      .useValue(disk)
      .overrideProvider(MailService)
      .useValue({ enqueue: vi.fn().mockResolvedValue(undefined) })
      .compile();
    app = module.createNestApplication();
    app.useLogger(false);
    setupSwagger(app);
    await app.init();
    connection = app.get(getConnectionToken());
    users = app.get(getModelToken(USER_MODEL));
    skills = app.get(getModelToken(SKILL_MODEL));
    jobs = app.get(getModelToken(ASSET_CLEANUP_MODEL));
    await Promise.all(
      Object.values(connection.models).map((model) => model.init()),
    );
    encodedPassword = await hash(password, 4);
    png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: '#ff0000' },
    })
      .png()
      .toBuffer();
    blue = await sharp({
      create: { width: 4, height: 4, channels: 3, background: '#0000ff' },
    })
      .png()
      .toBuffer();
  }, 120_000);

  beforeEach(async () => {
    vi.restoreAllMocks();
    disk.clear();
    await Promise.all(
      Object.values(connection.models).map((model) =>
        model.deleteMany({}).exec(),
      ),
    );
    await app.get(SkillsRepository).onModuleInit();
    const user = await users.create({
      fullName: 'Original Account Name',
      email: 'sara@example.com',
      passwordHash: encodedPassword,
      role: UserRole.Developer,
      provider: 'password',
      status: UserStatus.Active,
      accountType: 'User',
      termsAcceptedAt: new Date(),
    });
    userId = String(user._id);
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'sara@example.com', password })
      .expect(200);
    token = login.body.accessToken;
  });
  afterAll(async () => {
    await app?.close();
    await mongo?.stop();
  }, 30_000);

  function profileForm() {
    return request(app.getHttpServer())
      .put('/developers/me/profile')
      .set(auth())
      .field('fullName', 'Sara Hassan')
      .field('headline', 'Backend Developer')
      .field('skills', '["nestjs","mongodb"]')
      .field('yearsOfExperience', '0');
  }
  function itemForm() {
    return request(app.getHttpServer())
      .post('/developers/me/portfolio')
      .set(auth())
      .field('title', 'Example project')
      .field('technologies', '["nestjs"]');
  }

  it('seeds 67 shared skills and lists countries without authentication', async () => {
    const catalog = await request(app.getHttpServer())
      .get('/skills')
      .expect(200);
    expect(catalog.body).toHaveLength(67);
    expect(catalog.body).toContainEqual({
      id: 'nestjs',
      name: 'NestJS',
      category: 'backend',
    });
    const filtered = await request(app.getHttpServer())
      .get('/skills?search=Nest')
      .expect(200);
    expect(filtered.body.map((skill: { id: string }) => skill.id)).toEqual([
      'nestjs',
    ]);
    const countries = await request(app.getHttpServer())
      .get('/countries')
      .expect(200);
    expect(countries.body).toHaveLength(249);
    expect(countries.body).toContainEqual(
      expect.objectContaining({
        code: 'EG',
        name: { en: 'Egypt', ar: expect.any(String) },
      }),
    );
  });
  it('preserves edited/deactivated catalog records during startup seeding', async () => {
    await skills.updateOne(
      { _id: 'nestjs' },
      { $set: { name: 'Edited name', active: false } },
    );
    await app.get(SkillsRepository).onModuleInit();
    expect(await skills.findById('nestjs').lean()).toMatchObject({
      name: 'Edited name',
      active: false,
    });
    expect(
      (await request(app.getHttpServer()).get('/skills').expect(200)).body,
    ).toHaveLength(66);
  });
  it('returns the incomplete prompt without saving a draft, then creates and pre-fills a complete profile', async () => {
    const empty = await mine().expect(200);
    expect(empty.body).toMatchObject({
      profile: null,
      isComplete: false,
      defaults: { fullName: 'Original Account Name' },
      nextAction: 'create-profile',
    });
    const meBefore = await request(app.getHttpServer())
      .get('/auth/me')
      .set(auth())
      .expect(200);
    expect(meBefore.body.user).toMatchObject({
      profileComplete: false,
      requiresProfileCompletion: true,
    });
    const created = await save().expect(200);
    expect(created.body).toMatchObject({
      code: 'PROFILE_CREATED',
      profile: {
        fullName: 'Sara Hassan',
        yearsOfExperience: 0,
        isComplete: true,
        availability: 'Available',
        appearInRecommendations: true,
        portfolio: [],
      },
    });
    expect((await mine()).body.profile).toMatchObject({
      headline: 'Backend Developer',
      skills: ['nestjs', 'mongodb'],
    });
    const me = await request(app.getHttpServer())
      .get('/auth/me')
      .set(auth())
      .expect(200);
    expect(me.body.user).toMatchObject({
      fullName: 'Sara Hassan',
      profileComplete: true,
      requiresProfileCompletion: false,
    });
    expect(me.body.user).not.toHaveProperty('profilePrompt');
  });
  it('saves optional fields, updates immediately and omits empty optional fields on the public view', async () => {
    await save(
      validProfile({
        about: 'Developer biography',
        country: 'EG',
        links: ['https://example.com'],
      }),
    ).expect(200);
    const result = await save(
      validProfile({
        fullName: 'Updated Name',
        headline: 'Senior Backend Developer',
      }),
    ).expect(200);
    expect(result.body.code).toBe('PROFILE_UPDATED');
    const view = (await publicProfile().expect(200)).body.profile;
    expect(view.fullName).toBe('Updated Name');
    for (const field of [
      'about',
      'country',
      'links',
      'photo',
      'email',
      'passwordHash',
      'authVersion',
      'profileRevision',
      'appearInRecommendations',
    ])
      expect(view).not.toHaveProperty(field);
    expect(JSON.stringify(view)).not.toContain('sara@example.com');
  });
  it.each([
    ['fullName', ''],
    ['fullName', 'x'.repeat(101)],
    ['headline', ''],
    ['headline', 'x'.repeat(81)],
    ['about', 'x'.repeat(1001)],
    ['skills', []],
    ['skills', Array.from({ length: 21 }, (_, index) => `skill-${index}`)],
    ['skills', ['nestjs', 'nestjs']],
    ['skills', ['not-a-catalog-id']],
    ['yearsOfExperience', ''],
    ['yearsOfExperience', -1],
    ['yearsOfExperience', 0.5],
    ['yearsOfExperience', 51],
    ['country', 'ZZ'],
    ['links', ['javascript:alert(1)']],
    ['links', ['https://user:secret@example.com']],
    ['links', Array.from({ length: 4 }, () => 'https://example.com')],
    ['appearInRecommendations', 'not-a-boolean'],
  ])(
    'rejects invalid %s and leaves the saved profile unchanged',
    async (field, value) => {
      await save().expect(200);
      const response = await save(
        validProfile({ [field as string]: value }),
      ).expect(400);
      expect(response.body.code).toBe('VALIDATION_FAILED');
      expect(response.body.errors).toContainEqual(
        expect.objectContaining({
          field: expect.stringMatching(new RegExp(`^${field}`)),
          message: { en: expect.any(String), ar: expect.any(String) },
        }),
      );
      expect((await mine()).body.profile).toMatchObject({
        fullName: 'Sara Hassan',
        headline: 'Backend Developer',
        yearsOfExperience: 0,
      });
    },
  );
  it('accepts boundary values and ignores owner/security values supplied by a client', async () => {
    const ids = (await app.get(SkillsRepository).list())
      .slice(0, 20)
      .map((skill) => skill.id);
    const result = await save(
      validProfile({
        fullName: 'a'.repeat(100),
        headline: 'b'.repeat(80),
        about: 'c'.repeat(1000),
        skills: ids,
        yearsOfExperience: 50,
        role: 'Admin',
        userId: 'different-user',
        availability: 'Not Available',
        profileComplete: false,
      }),
    ).expect(200);
    expect(result.body.profile).toMatchObject({
      availability: 'Available',
      isComplete: true,
    });
    expect((await users.findById(userId).lean())!.role).toBe('Developer');
  });
  it('blocks anonymous, Client and suspended users', async () => {
    await request(app.getHttpServer())
      .put('/developers/me/profile')
      .send(validProfile())
      .expect(401);
    await users.updateOne(
      { _id: userId },
      { $set: { role: 'Client' } },
      { overwriteImmutable: true },
    );
    await save().expect(403);
    await users.updateOne(
      { _id: userId },
      { $set: { role: 'Developer', status: 'Suspended' } },
      { overwriteImmutable: true },
    );
    await save().expect(403);
    expect(disk.keys()).toEqual([]);
  });
  it('supports legacy records without profile flags and one-character profile names', async () => {
    await users.collection.updateOne(
      { _id: (await users.findById(userId))!._id },
      { $unset: { profileRevision: '', profileComplete: '' } },
    );
    await save(validProfile({ fullName: 'A' })).expect(200);
    expect((await mine()).body.profile.fullName).toBe('A');
  });
  it('decodes a multipart photo, stores WebP, retains it when omitted and deletes replaced/removed photos', async () => {
    const first = await profileForm()
      .attach(
        'photo',
        Buffer.concat([png, Buffer.from('private-appended-data')]),
        { filename: 'photo.png', contentType: 'image/png' },
      )
      .expect(200);
    expect(first.body.profile.photo.contentType).toBe('image/webp');
    const firstKey = app
      .get(S3Service)
      .getKeyFromUrl(first.body.profile.photo.url);
    expect((await disk.getBuffer(firstKey)).toString()).not.toContain(
      'private-appended-data',
    );
    await save().expect(200);
    expect(disk.keys()).toEqual([firstKey]);
    const second = await profileForm()
      .attach('photo', blue, 'new.png')
      .expect(200);
    expect(disk.keys()).toEqual([
      app.get(S3Service).getKeyFromUrl(second.body.profile.photo.url),
    ]);
    await save(validProfile({ removePhoto: true })).expect(200);
    expect(disk.keys()).toEqual([]);
  });
  it('rejects forged/truncated/oversize photos and keeps the previous image', async () => {
    await profileForm().attach('photo', png, 'photo.png').expect(200);
    const keys = disk.keys();
    for (const buffer of [
      Buffer.from('<html>unsafe</html>'),
      png.subarray(0, 16),
      Buffer.alloc(2 * 1024 * 1024 + 1),
    ]) {
      const result = await profileForm()
        .attach('photo', buffer, {
          filename: 'forged.png',
          contentType: 'image/png',
        })
        .expect(400);
      expect(result.body.errors[0].code).toBe('PROFILE_PHOTO_INVALID');
      expect(disk.keys()).toEqual(keys);
    }
  });
  it('cleans a newly uploaded photo if persistence fails or another profile update wins', async () => {
    await save().expect(200);
    const repository = app.get(ProfilesRepository);
    vi.spyOn(repository, 'save').mockRejectedValueOnce(
      new Error('database unavailable'),
    );
    await profileForm().attach('photo', png, 'photo.png').expect(503);
    expect(disk.keys()).toEqual([]);
    vi.spyOn(repository, 'save').mockResolvedValueOnce(null);
    await profileForm().attach('photo', png, 'photo.png').expect(409);
    expect(disk.keys()).toEqual([]);
    expect((await mine()).body.profile.revision).toBe(1);
  });
  it('does not reset availability or existing portfolio items while editing profile fields', async () => {
    await save().expect(200);
    await add().expect(201);
    await request(app.getHttpServer())
      .patch('/developers/me/availability')
      .set(auth())
      .send({ availability: 'Busy' })
      .expect(200);
    const result = await save(
      validProfile({ headline: 'New headline' }),
    ).expect(200);
    expect(result.body.profile).toMatchObject({
      availability: 'Busy',
      portfolio: [expect.objectContaining({ title: 'Example project' })],
    });
  });
  it('never cleans up a photo still referenced after an ambiguously acknowledged database write', async () => {
    const repository = app.get(ProfilesRepository);
    const actualSave = repository.save.bind(repository);
    vi.spyOn(repository, 'save').mockImplementationOnce(async (...args) => {
      await actualSave(...args);
      throw new Error('Commit response was lost');
    });
    await profileForm().attach('photo', png, 'avatar.png').expect(503);
    const result = await publicProfile().expect(200);
    expect(result.body.profile.photo).toBeDefined();
    expect(disk.keys()).toHaveLength(1);
    expect(
      await disk.exists(
        app.get(S3Service).getKeyFromUrl(result.body.profile.photo.url),
      ),
    ).toBe(true);
  });
  it('uses optimistic revisions to reject a stale concurrent profile save', async () => {
    const repository = app.get(ProfilesRepository);
    const previous = (await repository.get(userId))!;
    const input = {
      ...validProfile(),
      about: '',
      country: '',
      links: [],
      removePhoto: false,
    } as Parameters<ProfilesRepository['save']>[1];
    const results = await Promise.all([
      repository.save(userId, input, previous),
      repository.save(userId, input, previous),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });
  it('notifies team skill adapters only when the skill set changes', async () => {
    const adapter = {
      refreshMemberTeams: vi.fn().mockResolvedValue(undefined),
    };
    const unregister = app
      .get(ProfileEventsService)
      .registerTeamSkills(adapter);
    try {
      await save().expect(200);
      await save(
        validProfile({ headline: 'Updated', skills: ['mongodb', 'nestjs'] }),
      ).expect(200);
      expect(adapter.refreshMemberTeams).toHaveBeenCalledTimes(1);
      await save(validProfile({ skills: ['nestjs'] })).expect(200);
      expect(adapter.refreshMemberTeams).toHaveBeenCalledTimes(2);
    } finally {
      unregister();
    }
  });
  it('keeps a committed profile if a future team adapter throws synchronously', async () => {
    const unregister = app.get(ProfileEventsService).registerTeamSkills({
      refreshMemberTeams() {
        throw new Error('future adapter failed');
      },
    });
    try {
      expect((await save().expect(200)).body.teamSkillsRefreshPending).toBe(
        true,
      );
      expect((await mine()).body.isComplete).toBe(true);
    } finally {
      unregister();
    }
  });
  it('requires an existing profile for availability and portfolio operations', async () => {
    const availability = await request(app.getHttpServer())
      .patch('/developers/me/availability')
      .set(auth())
      .send({ availability: 'Busy' })
      .expect(409);
    expect(availability.body.code).toBe('AVAILABILITY_PROFILE_REQUIRED');
    expect((await add().expect(409)).body.code).toBe(
      'PORTFOLIO_PROFILE_REQUIRED',
    );
    await request(app.getHttpServer())
      .get('/developers/me/portfolio')
      .set(auth())
      .expect(409);
  });
  it('applies live availability and recommendation settings without blocking normal actions', async () => {
    await save().expect(200);
    const profiles = app.get(ProfilesService);
    expect(await profiles.recommendationCandidates([userId])).toHaveLength(1);
    await request(app.getHttpServer())
      .patch('/developers/me/availability')
      .set(auth())
      .send({ availability: 'Busy' })
      .expect(200);
    expect(await profiles.recommendationCandidates([userId])).toHaveLength(1);
    await request(app.getHttpServer())
      .patch('/developers/me/availability')
      .set(auth())
      .send({ availability: 'Not Available' })
      .expect(200);
    expect(await profiles.recommendationCandidates([userId])).toHaveLength(0);
    expect(await profiles.searchCandidates([userId])).toHaveLength(1);
    expect(await profiles.searchCandidates([userId], 'Available')).toHaveLength(
      0,
    );
    await add().expect(201);
    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'sara@example.com', password })
      .expect(200);
    await save(validProfile({ appearInRecommendations: false })).expect(200);
    await request(app.getHttpServer())
      .patch('/developers/me/availability')
      .set(auth())
      .send({ availability: 'Available' })
      .expect(200);
    expect(await profiles.recommendationCandidates([userId])).toHaveLength(0);
    expect(await profiles.searchCandidates([userId])).toHaveLength(1);
    await save(validProfile({ appearInRecommendations: true })).expect(200);
    expect(await profiles.recommendationCandidates([userId])).toHaveLength(1);
  });
  it('rejects invalid availability and preserves the previous value on database failure', async () => {
    await save().expect(200);
    await request(app.getHttpServer())
      .patch('/developers/me/availability')
      .set(auth())
      .send({ availability: 'invalid' })
      .expect(400);
    vi.spyOn(app.get(ProfilesRepository), 'availability').mockRejectedValueOnce(
      new Error('database unavailable'),
    );
    expect(
      (
        await request(app.getHttpServer())
          .patch('/developers/me/availability')
          .set(auth())
          .send({ availability: 'Busy' })
          .expect(503)
      ).body.code,
    ).toBe('AVAILABILITY_SAVE_FAILED');
    expect((await publicProfile()).body.profile.availability).toBe('Available');
  });
  it('adds required-only and full portfolio items newest first with the first image as cover', async () => {
    await save().expect(200);
    const first = await add().expect(201);
    const second = await itemForm()
      .field('description', 'A project')
      .field('projectLink', 'https://example.com')
      .field('sourceCodeLink', 'https://github.com/example/repo')
      .attach('images', png, 'one.png')
      .attach('images', blue, 'two.png')
      .expect(201);
    expect(second.body.item.cover.url).toBe(second.body.item.images[0].url);
    const list = await request(app.getHttpServer())
      .get('/developers/me/portfolio')
      .set(auth())
      .expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([
      second.body.item.id,
      first.body.item.id,
    ]);
    expect(list.body).toMatchObject({ count: 2, canAdd: true, limit: 20 });
    const publicView = await publicProfile().expect(200);
    expect(publicView.body.profile.portfolio).toHaveLength(2);
    expect(JSON.stringify(publicView.body)).not.toMatch(
      /"key"|passwordHash|sara@example.com|authVersion/,
    );
  });
  it.each([
    ['title', ''],
    ['title', 'x'.repeat(101)],
    ['description', 'x'.repeat(1001)],
    ['technologies', []],
    ['technologies', ['nestjs', 'nestjs']],
    ['technologies', ['unknown']],
    [
      'technologies',
      Array.from({ length: 11 }, (_, index) => `technology-${index}`),
    ],
    ['projectLink', 'ftp://example.com'],
    ['sourceCodeLink', 'invalid'],
  ])(
    'rejects invalid portfolio %s without creating a partial item',
    async (field, value) => {
      await save().expect(200);
      const result = await add(validItem({ [field as string]: value })).expect(
        400,
      );
      expect(result.body.code).toBe('VALIDATION_FAILED');
      expect((await publicProfile()).body.profile.portfolio).toEqual([]);
      expect(disk.keys()).toEqual([]);
    },
  );
  it('allows five images and rejects the sixth or an invalid image without partially saving', async () => {
    await save().expect(200);
    const five = itemForm();
    for (let index = 0; index < 5; index++)
      five.attach('images', png, `image-${index}.png`);
    await five.expect(201);
    const keys = disk.keys();
    const six = itemForm();
    for (let index = 0; index < 6; index++)
      six.attach('images', png, `image-${index}.png`);
    expect((await six.expect(400)).body.errors[0].code).toBe(
      'PORTFOLIO_IMAGES_LIMIT',
    );
    await itemForm()
      .attach('images', png, 'valid.png')
      .attach('images', Buffer.from('fake'), 'invalid.png')
      .expect(400);
    expect(disk.keys()).toEqual(keys);
    expect((await publicProfile()).body.profile.portfolio).toHaveLength(1);
  });
  it('rolls back uploaded portfolio images on upload or database failure', async () => {
    await save().expect(200);
    const s3 = app.get(S3Service);
    const upload = s3.uploadImage.bind(s3);
    vi.spyOn(s3, 'uploadImage')
      .mockImplementationOnce(upload)
      .mockRejectedValueOnce(new Error('upstream unavailable'));
    await itemForm()
      .attach('images', png, 'one.png')
      .attach('images', blue, 'two.png')
      .expect(503);
    expect(disk.keys()).toEqual([]);
    vi.restoreAllMocks();
    vi.spyOn(app.get(ProfilesRepository), 'addPortfolio').mockRejectedValueOnce(
      new Error('database unavailable'),
    );
    await itemForm().attach('images', png, 'one.png').expect(503);
    expect(disk.keys()).toEqual([]);
    expect((await publicProfile()).body.profile.portfolio).toEqual([]);
  });
  it('enforces the 20-item limit atomically under concurrent requests', async () => {
    await save().expect(200);
    const repository = app.get(ProfilesRepository);
    for (let index = 0; index < 19; index++)
      await repository.addPortfolio(userId, {
        id: `existing-${index}`,
        title: `Existing ${index}`,
        technologies: ['nestjs'],
        images: [],
        createdAt: new Date(),
      });
    const results = await Promise.all(Array.from({ length: 8 }, () => add()));
    expect(results.filter((result) => result.status === 201)).toHaveLength(1);
    expect(
      results.filter(
        (result) =>
          result.status === 409 && result.body.code === 'PORTFOLIO_LIMIT',
      ),
    ).toHaveLength(7);
    const list = await request(app.getHttpServer())
      .get('/developers/me/portfolio')
      .set(auth());
    expect(list.body).toMatchObject({ count: 20, canAdd: false });
    expect(list.body.items).toHaveLength(20);
  });
  it('does not create a portfolio item or upload assets until a form is submitted', async () => {
    await save().expect(200);
    await mine().expect(200);
    await request(app.getHttpServer())
      .get('/developers/me/portfolio')
      .set(auth())
      .expect(200);
    expect((await publicProfile()).body.profile.portfolio).toEqual([]);
    expect(disk.keys()).toEqual([]);
  });
  it('deletes embedded profile/portfolio and their S3 assets when the account is deleted', async () => {
    await profileForm().attach('photo', png, 'avatar.png').expect(200);
    await itemForm().attach('images', blue, 'portfolio.png').expect(201);
    expect(disk.keys()).toHaveLength(2);
    await request(app.getHttpServer())
      .delete('/auth/account')
      .set(auth())
      .send({ currentPassword: password, confirmDeletion: true })
      .expect(200);
    expect(await users.findById(userId)).toBeNull();
    expect(disk.keys()).toEqual([]);
    await publicProfile().expect(404);
    await mine().expect(401);
  });
  it('retains durable cleanup work when S3 is unavailable after account deletion', async () => {
    await profileForm().attach('photo', png, 'avatar.png').expect(200);
    vi.spyOn(app.get(S3Service), 'deleteFiles').mockRejectedValueOnce(
      new Error('S3 unavailable'),
    );
    const result = await request(app.getHttpServer())
      .delete('/auth/account')
      .set(auth())
      .send({ currentPassword: password, confirmDeletion: true })
      .expect(200);
    expect(result.body.cleanupPending).toBe(true);
    expect(await jobs.countDocuments()).toBe(1);
    await jobs.updateMany({}, { $set: { nextAt: new Date(0) } });
    await app.get(AssetCleanupService).drain();
    expect(disk.keys()).toEqual([]);
    expect(await jobs.countDocuments()).toBe(0);
  });
  it('refuses account deletion if the profile changed after the cleanup snapshot', async () => {
    await profileForm().attach('photo', png, 'avatar.png').expect(200);
    const repository = app.get(UsersRepository);
    const actualDelete = repository.deleteIdentityIfUnchanged.bind(repository);
    vi.spyOn(repository, 'deleteIdentityIfUnchanged').mockImplementationOnce(
      async (id, version, revision) => {
        await app.get(ProfilesRepository).availability(userId, 'Busy');
        return actualDelete(id, version, revision);
      },
    );
    await request(app.getHttpServer())
      .delete('/auth/account')
      .set(auth())
      .send({ currentPassword: password, confirmDeletion: true })
      .expect(409);
    expect(disk.keys()).toHaveLength(1);
    expect((await publicProfile()).body.profile.availability).toBe('Busy');
  });
  it('documents every new endpoint, both body formats and multipart file fields', async () => {
    const swagger = (
      await request(app.getHttpServer()).get('/api/docs-json').expect(200)
    ).body;
    const methods = new Set(['get', 'post', 'put', 'patch', 'delete']);
    expect(
      Object.values(swagger.paths).flatMap((path) =>
        Object.keys(path as object).filter((method) => methods.has(method)),
      ),
    ).toHaveLength(32);
    for (const path of [
      '/skills',
      '/countries',
      '/developers/me/profile',
      '/developers/me/availability',
      '/developers/me/portfolio',
      '/developers/{id}/profile',
    ])
      expect(swagger.paths[path]).toBeDefined();
    expect(
      swagger.paths['/developers/me/profile'].put.requestBody.content[
        'multipart/form-data'
      ].schema.$ref,
    ).toBe('#/components/schemas/SaveDeveloperProfileRequest');
    expect(
      swagger.components.schemas.SaveDeveloperProfileRequest.properties.photo,
    ).toMatchObject({ type: 'string', format: 'binary' });
    expect(
      swagger.paths['/developers/me/portfolio'].post.responses['201'],
    ).toBeDefined();
  });
});
