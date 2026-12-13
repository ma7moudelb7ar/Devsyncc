import { Test } from '@nestjs/testing';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  MongooseModule,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import { SchedulerRegistry } from '@nestjs/schedule';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Model, Types, type Connection } from 'mongoose';
import type { INestApplication } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash } from 'bcrypt';
import { randomUUID, createHmac } from 'node:crypto';
import request from 'supertest';
import { InMemoryDisk } from '@nestjs/storage';
import { MatchingModule } from '../src/matching/matching.module.js';
import { MatchingService } from '../src/matching/matching.service.js';
import { TwoFactorManagementModule } from '../src/auth/security/two-factor-management.module.js';
import { GovernanceModule } from '../src/governance/governance.module.js';
import { ActivityModule } from '../src/activity/activity.module.js';
import { ModerationModule } from '../src/governance/moderation.module.js';
import { ModerationService } from '../src/governance/moderation.service.js';
import { VerificationRequestsService } from '../src/governance/verification-requests.service.js';
import { AdminUsersService } from '../src/governance/admin-users.service.js';
import {
  USER_MODEL,
  UserRole,
  UserStatus,
  type User,
} from '../src/users/user.schema.js';
import { MailService } from '../src/mail/mail.service.js';
import { ClamAvService } from '../src/projects/clamav.service.js';
import { S3_DISK } from '../src/storage/s3.constants.js';
import { GoogleIdentityVerifier } from '../src/auth/google/google-identity.verifier.js';
import { createApiDocument, setupSwagger } from '../src/docs/swagger.js';

function totp(secret: string, offset = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',
    bits = secret
      .split('')
      .map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0'))
      .join(''),
    bytes = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2))),
    counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const digest = createHmac('sha1', bytes).update(counter).digest(),
    position = digest.at(-1)! & 15;
  return String(
    (digest.readUInt32BE(position) & 0x7fffffff) % 1000000,
  ).padStart(6, '0');
}
describe('US66–72 matching, verification and MFA', () => {
  let mongo: MongoMemoryReplSet,
    app: INestApplication,
    connection: Connection,
    users: Model<User>,
    encoded: string;
  const auth = (who: { token: string }) => ({
    Authorization: `Bearer ${who.token}`,
  });
  const mail = {
    sendNotificationEmail: vi.fn().mockResolvedValue(undefined),
    sendActivityEmail: vi.fn().mockResolvedValue(undefined),
    enqueue: vi.fn(),
  };
  const scanner = { scan: vi.fn().mockResolvedValue(undefined) };
  const google = { verify: vi.fn() };
  async function identity(role: UserRole, admin = false) {
    const id = new Types.ObjectId(),
      email = `${String(id)}@example.com`;
    await users.create({
      _id: id,
      email,
      fullName: 'Test Person',
      passwordHash: encoded,
      provider: 'password',
      role,
      accountType: admin ? 'Admin' : 'User',
      status: UserStatus.Active,
      emailVerifiedAt: new Date(),
      termsAcceptedAt: new Date(),
      profileComplete: role === UserRole.Developer,
      ...(role === UserRole.Developer
        ? {
            developerProfile: {
              headline: 'Backend developer',
              skills: ['nestjs', 'mongodb'],
              yearsOfExperience: 3,
              availability: 'Available',
              appearInRecommendations: true,
              portfolio: [],
              links: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          }
        : {}),
    });
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: 'Application9' })
      .expect(200);
    return { id: String(id), token: login.body.accessToken, email };
  }
  async function project(
    owner: { id: string },
    fields: Record<string, unknown> = {},
  ) {
    const id = randomUUID(),
      now = new Date();
    await connection.db!.collection('projectcatalogs').updateOne(
      { _id: owner.id as never },
      {
        $setOnInsert: {
          ownerDeleted: false,
          revision: 0,
          publishedCount: 1,
          cleanupTasks: [],
          events: [],
        },
        $push: {
          projects: {
            id,
            title: 'An open test project',
            description:
              'A sufficiently detailed application project description for testing matching.',
            requiredSkills: ['nestjs', 'mongodb'],
            engagementType: 'Either',
            status: 'Open',
            revision: 0,
            createdAt: now,
            updatedAt: now,
            publishedAt: now,
            files: [],
            ...fields,
          },
        } as never,
      },
      { upsert: true },
    );
    return id;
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
          ignoreEnvVars: true,
          load: [
            () => ({
              EMAIL: 'test@example.com',
              PASSWORD: 'fake',
              SALT_ROUND: 4,
              SIGNATURE_USER_TOKEN: 'fake-user-secret',
              SIGNATURE_ADMIN_TOKEN: 'fake-admin-secret',
              REFRESH_SIGNATURE_USER_TOKEN: 'fake-refresh',
              REFRESH_SIGNATURE_ADMIN_TOKEN: 'fake-admin-refresh',
              APP_URL: 'https://api.example.com',
              FRONTEND_URL: 'https://app.example.com',
              FIREBASE_PUSH_ENABLED: false,
              MODERATION_FILES_PRIVATE: true,
            }),
          ],
        }),
        MongooseModule.forRoot(mongo.getUri()),
        GovernanceModule,
        ActivityModule,
        ModerationModule,
        MatchingModule,
        TwoFactorManagementModule,
      ],
    })
      .overrideProvider(S3_DISK)
      .useValue(new InMemoryDisk({ publicUrl: 'https://media.example.com' }))
      .overrideProvider(MailService)
      .useValue(mail)
      .overrideProvider(ClamAvService)
      .useValue(scanner)
      .overrideProvider(GoogleIdentityVerifier)
      .useValue(google)
      .compile();
    app = module.createNestApplication();
    setupSwagger(app);
    await app.init();
    await app.listen(0, '127.0.0.1');
    for (const key of app.get(SchedulerRegistry).getIntervals())
      app.get(SchedulerRegistry).deleteInterval(key);
    connection = app.get(getConnectionToken());
    users = app.get(getModelToken(USER_MODEL));
    encoded = await hash('Application9', 4);
  }, 120000);
  afterAll(async () => {
    await app?.close();
    await mongo?.stop();
  });
  it('prepares ranked explanations, rechecks opt-out immediately and excludes private data', async () => {
    const client = await identity(UserRole.Client),
      developer = await identity(UserRole.Developer),
      id = await project(client);
    const first = await request(app.getHttpServer())
      .get(`/projects/${id}/matches`)
      .set(auth(client))
      .expect(200);
    expect(first.body.status).toBe('Preparing');
    await app.get(MatchingService).work();
    const ranked = await request(app.getHttpServer())
        .get(`/projects/${id}/matches`)
        .set(auth(client))
        .expect(200),
      item = ranked.body.items.find(
        (i: { id: string }) => i.id === developer.id,
      );
    expect(item.score.score).toBeGreaterThanOrEqual(30);
    expect(
      item.score.factors.reduce(
        (n: number, f: { points: number }) => n + f.points,
        0,
      ),
    ).toBe(item.score.score);
    expect(JSON.stringify(ranked.body)).not.toContain(developer.email);
    expect(JSON.stringify(ranked.body)).not.toContain('passwordHash');
    await users.updateOne(
      { _id: developer.id },
      { $set: { 'developerProfile.appearInRecommendations': false } },
    );
    const next = await request(app.getHttpServer())
      .get(`/projects/${id}/matches`)
      .set(auth(client))
      .expect(200);
    expect(
      next.body.items.some((i: { id: string }) => i.id === developer.id),
    ).toBe(false);
    await request(app.getHttpServer())
      .get(`/projects/${id}/matches`)
      .set(auth(developer))
      .expect(404);
  });
  it('persists optional matching project fields through partial publication and validates their own field', async () => {
    const client = await identity(UserRole.Client),
      body = {
        title: 'Project with matching details',
        description:
          'A sufficiently detailed project description that will be published for matching tests.',
        requiredSkills: ['nestjs'],
        preferredSkills: ['nestjs', 'react'],
        minimumYearsOfExperience: 2,
        engagementType: 'Either',
      };
    const draft = await request(app.getHttpServer())
      .post('/projects/drafts')
      .set(auth(client))
      .send(body)
      .expect(201);
    expect(draft.body.project).toMatchObject({
      preferredSkills: ['nestjs', 'react'],
      minimumYearsOfExperience: 2,
    });
    const id = draft.body.project.id;
    const published = await request(app.getHttpServer())
      .post(`/projects/${id}/publish`)
      .set(auth(client))
      .send({ confirm: true, expectedRevision: 0 })
      .expect(200);
    expect(published.body.project).toMatchObject({
      preferredSkills: ['nestjs', 'react'],
      minimumYearsOfExperience: 2,
    });
    const invalid = await request(app.getHttpServer())
      .post('/projects/drafts')
      .set(auth(client))
      .send({ ...body, preferredSkills: ['unknown-catalog-id'] })
      .expect(400);
    expect(invalid.body.errors[0].field).toBe('preferredSkills');
    await request(app.getHttpServer())
      .post('/projects/drafts')
      .set(auth(client))
      .send({ ...body, minimumYearsOfExperience: null })
      .expect(400);
  });
  it('isolates project weights, handles CAS and follows changing platform defaults after reset', async () => {
    const client = await identity(UserRole.Client),
      admin = await identity(UserRole.Client, true),
      id = await project(client),
      other = await project(client);
    const weights = {
      requiredSkills: 60,
      preferredSkills: 15,
      experience: 10,
      availability: 10,
      quality: 5,
    };
    const invalidWeights = await request(app.getHttpServer())
      .put(`/projects/${id}/matching-weights`)
      .set(auth(client))
      .send({ weights: { ...weights, quality: 10 }, expectedRevision: 0 })
      .expect(400);
    expect(invalidWeights.body.errors[0]).toMatchObject({
      code: 'MATCH_WEIGHT_TOTAL',
      message: { en: expect.any(String), ar: expect.any(String) },
    });
    const results = await Promise.all(
      [1, 2].map(() =>
        request(app.getHttpServer())
          .put(`/projects/${id}/matching-weights`)
          .set(auth(client))
          .send({ weights, expectedRevision: 0 }),
      ),
    );
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
    const untouched = await request(app.getHttpServer())
      .get(`/projects/${other}/matching-weights`)
      .set(auth(client))
      .expect(200);
    expect(untouched.body.custom).toBe(false);
    await request(app.getHttpServer())
      .put('/admin/matching/defaults')
      .set(auth(admin))
      .send({
        weights: {
          requiredSkills: 35,
          preferredSkills: 5,
          experience: 10,
          availability: 40,
          quality: 10,
        },
        expectedVersion: 0,
        reason: 'Change default matching policy',
        confirm: true,
      })
      .expect(200);
    const custom = await request(app.getHttpServer())
      .get(`/projects/${id}/matching-weights`)
      .set(auth(client))
      .expect(200);
    expect(custom.body.weights).toEqual(weights);
    await request(app.getHttpServer())
      .post(`/projects/${id}/matching-weights/reset`)
      .set(auth(client))
      .send({ expectedRevision: 1, confirm: true })
      .expect(200);
    expect(
      (
        await request(app.getHttpServer())
          .get(`/projects/${id}/matching-weights`)
          .set(auth(client))
      ).body.weights.availability,
    ).toBe(40);
  });
  it('stores private scoped feedback only for displayed items, accepts it after closure, and protects undo revisions', async () => {
    const client = await identity(UserRole.Client),
      other = await identity(UserRole.Client),
      developer = await identity(UserRole.Developer),
      id = await project(client);
    await request(app.getHttpServer())
      .get(`/projects/${id}/matches`)
      .set(auth(client));
    await app.get(MatchingService).work();
    const ranked = await request(app.getHttpServer())
        .get(`/projects/${id}/matches`)
        .set(auth(client)),
      item = ranked.body.items.find(
        (i: { id: string }) => i.id === developer.id,
      );
    await request(app.getHttpServer())
      .post('/matching/feedback')
      .set(auth(other))
      .send({ exposureId: item.exposureId, value: 'Bad' })
      .expect(404);
    await connection
      .db!.collection('projectcatalogs')
      .updateOne(
        { _id: client.id as never, 'projects.id': id },
        { $set: { 'projects.$.status': 'Closed' } },
      );
    const feedback = await request(app.getHttpServer())
      .post('/matching/feedback')
      .set(auth(client))
      .send({
        exposureId: item.exposureId,
        value: 'Bad',
        reason: 'Skills',
        comment: 'Private feedback',
      })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/matching/feedback/${feedback.body.id}/remove`)
      .set(auth(client))
      .send({ expectedRevision: 0, undo: true })
      .expect(409);
    await request(app.getHttpServer())
      .post(`/matching/feedback/${feedback.body.id}/remove`)
      .set(auth(client))
      .send({ expectedRevision: feedback.body.revision, undo: true })
      .expect(200);
  });
  it('returns recommended projects to opted-out developers but removes closed projects immediately', async () => {
    const developer = await identity(UserRole.Developer),
      client = await identity(UserRole.Client),
      id = await project(client);
    await users.updateOne(
      { _id: developer.id },
      { $set: { 'developerProfile.appearInRecommendations': false } },
    );
    await request(app.getHttpServer())
      .get('/me/recommended-projects')
      .set(auth(developer))
      .expect(200);
    await app.get(MatchingService).work();
    const recommendations = await request(app.getHttpServer())
      .get('/me/recommended-projects')
      .set(auth(developer))
      .expect(200);
    expect(
      recommendations.body.items.some((i: { id: string }) => i.id === id),
    ).toBe(true);
    await connection
      .db!.collection('projectcatalogs')
      .updateOne(
        { _id: client.id as never, 'projects.id': id },
        { $set: { 'projects.$.status': 'Closed' } },
      );
    expect(
      (
        await request(app.getHttpServer())
          .get('/me/recommended-projects')
          .set(auth(developer))
      ).body.items.some((i: { id: string }) => i.id === id),
    ).toBe(false);
  });
  it('analyzes missing skills for an inactive team, excludes opt-outs and pending invites, and requires the Lead', async () => {
    const lead = await identity(UserRole.Developer),
      candidate = await identity(UserRole.Developer),
      stranger = await identity(UserRole.Developer),
      teamId = randomUUID();
    await connection.db!.collection('teams').insertOne({
      _id: teamId as never,
      name: 'Missing skills team',
      leaderId: lead.id,
      live: true,
      status: 'Inactive',
      members: [lead.id],
      invitations: [],
      appearInRecommendations: true,
      updatedAt: new Date(),
      createdAt: new Date(),
    });
    await users.updateOne(
      { _id: candidate.id },
      { $set: { 'developerProfile.skills': ['react'] } },
    );
    const analysis = await request(app.getHttpServer())
      .post(`/teams/${teamId}/missing-skills/analyze`)
      .set(auth(lead))
      .send({ skills: ['react'] })
      .expect(200);
    expect(analysis.body.missing).toEqual(['react']);
    expect(
      analysis.body.items.some((i: { id: string }) => i.id === candidate.id),
    ).toBe(true);
    await request(app.getHttpServer())
      .post(`/teams/${teamId}/missing-skills/analyze`)
      .set(auth(stranger))
      .send({ skills: ['react'] })
      .expect(403);
    await connection.db!.collection('teams').updateOne(
      { _id: teamId as never },
      {
        $push: {
          invitations: {
            recipientId: candidate.id,
            status: 'Pending',
            expiresAt: new Date(Date.now() + 86400000),
          },
        } as never,
      },
    );
    expect(
      (
        await request(app.getHttpServer())
          .post(`/teams/${teamId}/missing-skills/analyze`)
          .set(auth(lead))
          .send({ skills: ['react'] })
      ).body.items.some((i: { id: string }) => i.id === candidate.id),
    ).toBe(false);
  });
  it('stages and submits professional proof idempotently, cancels Pending and denies cancelled administrative claims', async () => {
    const developer = await identity(UserRole.Developer),
      admin = await identity(UserRole.Client, true),
      pdf = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF');
    const upload = await request(app.getHttpServer())
      .post('/me/verification/document')
      .set(auth(developer))
      .attach('document', pdf, 'proof.pdf')
      .expect(201);
    const requestId = randomUUID(),
      body = {
        requestId,
        uploadId: upload.body.uploadId,
        legalName: 'Test Legal Name',
        documentType: 'ProfessionalProof',
        consent: true,
      };
    const sent = await Promise.all(
      [1, 2].map(() =>
        request(app.getHttpServer())
          .post('/me/verification')
          .set(auth(developer))
          .send(body),
      ),
    );
    expect(sent.every((r) => r.status === 201)).toBe(true);
    expect(
      await app.get(ModerationService).cases.countDocuments({ _id: requestId }),
    ).toBe(1);
    const status = await request(app.getHttpServer())
      .get('/me/verification')
      .set(auth(developer))
      .expect(200);
    expect(status.body.request).toMatchObject({
      status: 'Pending',
      filename: 'proof.pdf',
      revision: 0,
    });
    expect(JSON.stringify(status.body)).not.toContain('private/moderation');
    await request(app.getHttpServer())
      .post(`/me/verification/${requestId}/cancel`)
      .set(auth(developer))
      .send({ expectedRevision: 0, confirm: true })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/admin/cases/${requestId}/claim`)
      .set(auth(admin))
      .expect(404);
    const row = await app
      .get(ModerationService)
      .cases.findById(requestId)
      .lean();
    expect(row?.evidenceExpiresAt).toBeInstanceOf(Date);
  });
  it('rejects encrypted, disguised and oversized verification files, and refuses uploads without private storage', async () => {
    const developer = await identity(UserRole.Developer);
    await request(app.getHttpServer())
      .post('/me/verification/document')
      .set(auth(developer))
      .attach(
        'document',
        Buffer.from('%PDF-1.7\n/Encr#79pt 1 0 R\n%%EOF'),
        'proof.pdf',
      )
      .expect(400);
    await request(app.getHttpServer())
      .post('/me/verification/document')
      .set(auth(developer))
      .attach('document', Buffer.from('not an image'), 'proof.png')
      .expect(400);
    app.get(ConfigService).set('MODERATION_FILES_PRIVATE', false);
    await request(app.getHttpServer())
      .post('/me/verification/document')
      .set(auth(developer))
      .attach('document', Buffer.from('%PDF-1.7\n%%EOF'), 'proof.pdf')
      .expect(503);
    app.get(ConfigService).set('MODERATION_FILES_PRIVATE', true);
  });
  it('allows only one of cancellation or administrative claim to win', async () => {
    const developer = await identity(UserRole.Developer),
      admin = await identity(UserRole.Client, true),
      service = app.get(VerificationRequestsService),
      identityUser = (await users.findById(developer.id).lean())!;
    const stage = await service.upload(
      { ...identityUser, id: developer.id } as never,
      { originalname: 'proof.pdf', buffer: Buffer.from('%PDF-1.7\n%%EOF') },
    );
    const id = randomUUID();
    await service.submit({ ...identityUser, id: developer.id } as never, {
      requestId: id,
      uploadId: stage.uploadId,
      legalName: 'Valid Name',
      documentType: 'ProfessionalProof',
      consent: true,
      links: [],
    });
    const results = await Promise.all([
      request(app.getHttpServer())
        .post(`/me/verification/${id}/cancel`)
        .set(auth(developer))
        .send({ expectedRevision: 0, confirm: true }),
      request(app.getHttpServer())
        .post(`/admin/cases/${id}/claim`)
        .set(auth(admin)),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
  });
  it('enables MFA only after saved-code confirmation, revokes other devices and supports one-use recovery codes', async () => {
    const who = await identity(UserRole.Developer),
      second = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: who.email, password: 'Application9' })
        .expect(200);
    const started = await request(app.getHttpServer())
      .post('/me/security/two-factor/setup')
      .set(auth(who))
      .send({ currentPassword: 'Application9' })
      .expect(200);
    expect(started.body.qrCode).toMatch(/^data:image\/png;base64,/);
    const codes = await request(app.getHttpServer())
      .post('/me/security/two-factor/verify-setup')
      .set(auth(who))
      .send({ setupId: started.body.setupId, code: totp(started.body.secret) })
      .expect(200);
    expect(codes.body.recoveryCodes).toHaveLength(10);
    expect(
      (
        await request(app.getHttpServer())
          .get('/me/security/two-factor')
          .set(auth(who))
      ).body.enabled,
    ).toBe(false);
    await request(app.getHttpServer())
      .post('/me/security/two-factor/complete-setup')
      .set(auth(who))
      .send({ setupId: started.body.setupId, savedRecoveryCodes: false })
      .expect(400);
    const failedNotification = vi
      .spyOn(app.get(AdminUsersService), 'notify')
      .mockRejectedValueOnce(new Error('isolated notification write failure'));
    await request(app.getHttpServer())
      .post('/me/security/two-factor/complete-setup')
      .set(auth(who))
      .send({ setupId: started.body.setupId, savedRecoveryCodes: true })
      .expect(500);
    failedNotification.mockRestore();
    expect(
      (
        await request(app.getHttpServer())
          .get('/me/security/two-factor')
          .set(auth(who))
      ).body.enabled,
    ).toBe(false);
    await request(app.getHttpServer())
      .get('/auth/me')
      .set({ Authorization: `Bearer ${second.body.accessToken}` })
      .expect(200);
    await request(app.getHttpServer())
      .post('/me/security/two-factor/complete-setup')
      .set(auth(who))
      .send({ setupId: started.body.setupId, savedRecoveryCodes: true })
      .expect(200);
    await request(app.getHttpServer())
      .get('/auth/me')
      .set({ Authorization: `Bearer ${second.body.accessToken}` })
      .expect(401);
    expect(
      (
        await request(app.getHttpServer())
          .get('/me/security/two-factor')
          .set(auth(who))
      ).body.remainingRecoveryCodes,
    ).toBe(10);
    const challenge = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: who.email, password: 'Application9' })
      .expect(200);
    expect(challenge.body.accessToken).toBeUndefined();
    await request(app.getHttpServer())
      .post('/auth/two-factor/verify')
      .send({
        challengeToken: challenge.body.challengeToken,
        recoveryCode: codes.body.recoveryCodes[0],
      })
      .expect(200);
    const another = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: who.email, password: 'Application9' })
      .expect(200);
    await request(app.getHttpServer())
      .post('/auth/two-factor/verify')
      .send({
        challengeToken: another.body.challengeToken,
        recoveryCode: codes.body.recoveryCodes[0],
      })
      .expect(400);
    const storage = await connection
      .db!.collection('authmfas')
      .findOne({ _id: who.id as never });
    expect(JSON.stringify(storage)).not.toContain(started.body.secret);
    expect(JSON.stringify(storage)).not.toContain(codes.body.recoveryCodes[1]);
    const regenerated = await request(app.getHttpServer())
      .post('/me/security/two-factor/recovery-codes')
      .set(auth(who))
      .send({
        currentPassword: 'Application9',
        recoveryCode: codes.body.recoveryCodes[1],
        confirm: true,
      })
      .expect(200);
    await request(app.getHttpServer())
      .post('/me/security/two-factor/disable')
      .set(auth(who))
      .send({
        currentPassword: 'Application9',
        recoveryCode: regenerated.body.recoveryCodes[0],
        confirm: true,
      })
      .expect(200);
    expect(
      (
        await request(app.getHttpServer())
          .post('/auth/login')
          .send({ email: who.email, password: 'Application9' })
      ).body.accessToken,
    ).toBeDefined();
  });
  it('expires staged setup, prevents secret redisclosure and locks sign-in after five bad setup codes', async () => {
    const who = await identity(UserRole.Developer);
    await users.updateOne(
      { _id: who.id },
      { $unset: { authVersion: '', twoFactorEnabled: '' } },
    );
    const started = await request(app.getHttpServer())
      .post('/me/security/two-factor/setup')
      .set(auth(who))
      .send({ currentPassword: 'Application9' })
      .expect(200);
    await connection
      .db!.collection('mfasetups')
      .updateOne(
        { _id: who.id as never },
        { $set: { expiresAt: new Date(0) } },
      );
    await request(app.getHttpServer())
      .post('/me/security/two-factor/verify-setup')
      .set(auth(who))
      .send({ setupId: started.body.setupId, code: '123456' })
      .expect(409);
    const fresh = await request(app.getHttpServer())
      .post('/me/security/two-factor/setup')
      .set(auth(who))
      .send({ currentPassword: 'Application9' })
      .expect(200);
    const wrong = [-1, 0, 1]
      .map((i) => totp(fresh.body.secret, i))
      .includes('000000')
      ? '999999'
      : '000000';
    for (let i = 0; i < 5; i++)
      await request(app.getHttpServer())
        .post('/me/security/two-factor/verify-setup')
        .set(auth(who))
        .send({ setupId: fresh.body.setupId, code: wrong })
        .expect(i === 4 ? 429 : 400);
    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: who.email, password: 'Application9' })
      .expect(429);
    expect(
      await connection
        .db!.collection('activitytasks')
        .countDocuments({ userId: who.id, kind: 'account-status' }),
    ).toBeGreaterThan(0);
  });
  it('records an actual attributed application once and rejects fabricated attribution', async () => {
    const developer = await identity(UserRole.Developer),
      client = await identity(UserRole.Client),
      id = await project(client);
    await request(app.getHttpServer())
      .get('/me/recommended-projects')
      .set(auth(developer));
    await app.get(MatchingService).work();
    const list = await request(app.getHttpServer())
        .get('/me/recommended-projects')
        .set(auth(developer)),
      item = list.body.items.find((i: { id: string }) => i.id === id);
    const body = {
      coverMessage: 'I can deliver this project using NestJS and MongoDB.',
      matchingExposureId: item.exposureId,
    };
    await request(app.getHttpServer())
      .post(`/projects/${id}/applications/individual`)
      .set(auth(developer))
      .send({ ...body, matchingExposureId: randomUUID() })
      .expect(400);
    await request(app.getHttpServer())
      .post(`/projects/${id}/applications/individual`)
      .set(auth(developer))
      .send(body)
      .expect(201);
    await app.get(MatchingService).captureConversions();
    await app.get(MatchingService).captureConversions();
    expect(
      await connection.db!.collection('matchsignals').countDocuments({
        actorId: developer.id,
        action: 'ApplicationSubmitted',
        targetId: id,
      }),
    ).toBe(1);
  });
  it('attributes a real team invitation without disclosing the recommendation source to the invitee', async () => {
    const lead = await identity(UserRole.Developer),
      candidate = await identity(UserRole.Developer);
    await users.updateOne(
      { _id: candidate.id },
      { $set: { 'developerProfile.skills': ['react'] } },
    );
    const created = await request(app.getHttpServer())
      .post('/teams')
      .set(auth(lead))
      .send({
        name: `Matching ${randomUUID().slice(0, 8)}`,
        description: 'A team seeking missing skills',
        appearInRecommendations: true,
      })
      .expect(201);
    const teamId = created.body.team.id,
      analysis = await request(app.getHttpServer())
        .post(`/teams/${teamId}/missing-skills/analyze`)
        .set(auth(lead))
        .send({ skills: ['react'] })
        .expect(200),
      item = analysis.body.items.find(
        (i: { id: string }) => i.id === candidate.id,
      );
    const invited = await request(app.getHttpServer())
      .post(`/teams/${teamId}/invitations`)
      .set(auth(lead))
      .send({
        developerId: candidate.id,
        message: 'Please join our team',
        matchingExposureId: item.exposureId,
      })
      .expect(201);
    await app.get(MatchingService).captureConversions();
    await app.get(MatchingService).captureConversions();
    expect(
      await connection.db!.collection('matchsignals').countDocuments({
        scope: `team:${teamId}:members`,
        targetId: candidate.id,
        action: 'InvitationSent',
      }),
    ).toBe(1);
    const received = await request(app.getHttpServer())
      .get(`/team-invitations/${invited.body.invitation.id}`)
      .set(auth(candidate))
      .expect(200);
    expect(JSON.stringify(received.body)).not.toContain('matchingExposureId');
    expect(JSON.stringify(received.body)).not.toContain(item.exposureId);
  });
  it('ranks before pagination, caps fifty candidates and handles missing project requirements', async () => {
    const client = await identity(UserRole.Client),
      id = await project(client, { engagementType: 'Individual' }),
      now = new Date();
    await users.insertMany(
      Array.from({ length: 55 }, (_, i) => ({
        fullName: `Ranking Fixture ${i}`,
        email: `ranking-${randomUUID()}@example.com`,
        passwordHash: encoded,
        provider: 'password',
        role: UserRole.Developer,
        status: UserStatus.Active,
        accountType: 'User',
        emailVerifiedAt: now,
        termsAcceptedAt: now,
        profileComplete: true,
        developerProfile: {
          headline: 'Backend developer',
          skills: ['nestjs', 'mongodb'],
          yearsOfExperience: 3,
          availability: 'Available',
          appearInRecommendations: true,
          portfolio: [],
          links: [],
          createdAt: now,
          updatedAt: now,
        },
      })),
    );
    await request(app.getHttpServer())
      .get(`/projects/${id}/matches`)
      .set(auth(client));
    await app.get(MatchingService).work();
    const first = await request(app.getHttpServer())
        .get(`/projects/${id}/matches`)
        .set(auth(client)),
      fifth = await request(app.getHttpServer())
        .get(`/projects/${id}/matches?page=5`)
        .set(auth(client)),
      sixth = await request(app.getHttpServer())
        .get(`/projects/${id}/matches?page=6`)
        .set(auth(client));
    expect(first.body.total).toBe(50);
    expect(first.body.items).toHaveLength(10);
    expect(fifth.body.items).toHaveLength(10);
    expect(sixth.body.items).toHaveLength(0);
    const legacy = await project(client, { requiredSkills: [] });
    const empty = await request(app.getHttpServer())
      .get(`/projects/${legacy}/matches`)
      .set(auth(client))
      .expect(200);
    expect(empty.body.items).toEqual([]);
    expect(empty.body.hint.en).toContain('required skills');
  });
  it('enforces rolling refresh and feedback limits without changing private feedback on failure', async () => {
    const client = await identity(UserRole.Client),
      id = await project(client);
    await request(app.getHttpServer())
      .post(`/projects/${id}/matches/refresh`)
      .set(auth(client))
      .expect(202);
    await request(app.getHttpServer())
      .post(`/projects/${id}/matches/refresh`)
      .set(auth(client))
      .expect(429);
    await request(app.getHttpServer())
      .get(`/projects/${id}/matches`)
      .set(auth(client));
    await app.get(MatchingService).work();
    const ranked = await request(app.getHttpServer())
        .get(`/projects/${id}/matches`)
        .set(auth(client)),
      item = ranked.body.items[0];
    await connection.db!.collection('matchlimits').insertOne({
      _id: `feedback:${client.id}` as never,
      events: Array(60).fill(Date.now()),
      expiresAt: new Date(Date.now() + 3600000),
    });
    await request(app.getHttpServer())
      .post('/matching/feedback')
      .set(auth(client))
      .send({ exposureId: item.exposureId, value: 'Bad' })
      .expect(429);
    expect(
      await connection
        .db!.collection('matchfeedback')
        .countDocuments({ actorId: client.id }),
    ).toBe(0);
  });
  it('uses fresh matching Google identity and permits suspended users to complete security setup', async () => {
    const who = await identity(UserRole.Developer);
    await users.updateOne(
      { _id: who.id },
      {
        $set: { provider: 'google', googleSubject: 'google-security-user' },
        $unset: { passwordHash: '' },
      },
    );
    google.verify.mockResolvedValue({
      subject: 'google-security-user',
      email: who.email,
      issuedAt: Math.floor(Date.now() / 1000) - 600,
    });
    await request(app.getHttpServer())
      .post('/me/security/two-factor/setup')
      .set(auth(who))
      .send({ googleIdToken: 'old-token' })
      .expect(401);
    google.verify.mockResolvedValue({
      subject: 'google-security-user',
      email: who.email,
      issuedAt: Math.floor(Date.now() / 1000),
    });
    await request(app.getHttpServer())
      .post('/me/security/two-factor/setup')
      .set(auth(who))
      .send({ googleIdToken: 'fresh-token' })
      .expect(200);
    const suspended = await identity(UserRole.Developer);
    await users.updateOne(
      { _id: suspended.id },
      { $set: { status: UserStatus.Suspended } },
    );
    const setup = await request(app.getHttpServer())
      .post('/me/security/two-factor/setup')
      .set(auth(suspended))
      .send({ currentPassword: 'Application9' })
      .expect(200);
    await request(app.getHttpServer())
      .post('/me/security/two-factor/verify-setup')
      .set(auth(suspended))
      .send({ setupId: setup.body.setupId, code: totp(setup.body.secret) })
      .expect(200);
    await request(app.getHttpServer())
      .post('/me/security/two-factor/complete-setup')
      .set(auth(suspended))
      .send({ setupId: setup.body.setupId, savedRecoveryCodes: true })
      .expect(200);
    expect(
      (
        await request(app.getHttpServer())
          .get('/me/security/two-factor')
          .set(auth(suspended))
      ).body.enabled,
    ).toBe(true);
  });
  it('enforces the verification rolling quota and refusal of a second open request', async () => {
    const developer = await identity(UserRole.Developer),
      service = app.get(VerificationRequestsService),
      identityUser = {
        ...(await users.findById(developer.id).lean())!,
        id: developer.id,
      };
    for (let i = 0; i < 3; i++) {
      const upload = await service.upload(identityUser as never, {
          buffer: Buffer.from('%PDF-1.7\n%%EOF'),
          originalname: 'proof.pdf',
        }),
        requestId = randomUUID();
      await service.submit(identityUser as never, {
        requestId,
        uploadId: upload.uploadId,
        legalName: 'Valid Name',
        documentType: 'ProfessionalProof',
        consent: true,
        links: [],
      });
      if (i === 0)
        await request(app.getHttpServer())
          .post('/me/verification/document')
          .set(auth(developer))
          .attach('document', Buffer.from('%PDF-1.7\n%%EOF'), 'proof.pdf')
          .expect(409);
      await service.cancel(identityUser as never, requestId, 0);
    }
    await request(app.getHttpServer())
      .post('/me/verification/document')
      .set(auth(developer))
      .attach('document', Buffer.from('%PDF-1.7\n%%EOF'), 'proof.pdf')
      .expect(429);
  });
  it('serves US66–72 routes and request fields in Swagger UI and JSON with labelled groups', async () => {
    const json = await request(app.getHttpServer())
      .get('/api/docs-json')
      .expect(200);
    for (const path of [
      '/projects/{id}/matches',
      '/projects/{id}/matching-weights',
      '/me/recommended-projects',
      '/teams/{id}/missing-skills/analyze',
      '/matching/feedback',
      '/me/verification/document',
      '/me/security/two-factor/setup',
    ])
      expect(json.body.paths[path]).toBeDefined();
    expect(json.body.tags).toContainEqual(
      expect.objectContaining({
        name: 'Matching and recommendations',
        description: expect.stringContaining('US66'),
      }),
    );
    expect(json.body.tags).toContainEqual(
      expect.objectContaining({
        name: 'Two-factor security',
        description: expect.stringContaining('US72'),
      }),
    );
    const ui = await request(app.getHttpServer())
      .get('/api/docs/swagger-ui-init.js')
      .expect(200);
    expect(ui.text).toContain('/me/security/two-factor/setup');
    expect(ui.text).toContain('/projects/{id}/matches');
    const document = createApiDocument(app);
    for (const path of [
      '/projects/{id}/matches',
      '/me/recommended-projects',
      '/matching/feedback',
      '/me/verification/document',
      '/me/security/two-factor/setup',
    ])
      expect(document.paths[path]).toBeDefined();
    expect(
      document.paths['/me/security/two-factor/setup'].post?.requestBody,
    ).toMatchObject({
      content: {
        'application/json': {
          schema: { properties: { currentPassword: expect.any(Object) } },
        },
      },
    });
    expect(
      document.paths['/matching/feedback'].post?.requestBody,
    ).toBeDefined();
    expect(document.components?.schemas?.SaveProjectDraftRequest).toMatchObject(
      {
        properties: {
          preferredSkills: expect.any(Object),
          minimumYearsOfExperience: expect.any(Object),
        },
      },
    );
  });
});
