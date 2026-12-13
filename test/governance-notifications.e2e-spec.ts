import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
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
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { GovernanceModule } from '../src/governance/governance.module.js';
import { GovernanceService } from '../src/governance/governance.service.js';
import { AdminUsersService } from '../src/governance/admin-users.service.js';
import { NotificationDeliveryModule } from '../src/notifications/notification-delivery.module.js';
import { ActivityModule } from '../src/activity/activity.module.js';
import { NotificationPreferencesService } from '../src/notifications/notification-preferences.service.js';
import { PushService } from '../src/notifications/push.service.js';
import { ProfileViewsService } from '../src/notifications/profile-views.service.js';
import {
  USER_MODEL,
  UserRole,
  UserStatus,
  type User,
  type IdentityUser,
} from '../src/users/user.schema.js';
import { MailService } from '../src/mail/mail.service.js';
import { ModerationModule } from '../src/governance/moderation.module.js';
import { ModerationService } from '../src/governance/moderation.service.js';
import { DisputesService } from '../src/governance/disputes.service.js';
import { S3_DISK } from '../src/storage/s3.constants.js';
import { InMemoryDisk } from '@nestjs/storage';
import { ClamAvService } from '../src/projects/clamav.service.js';
import { FirebasePushTransport } from '../src/notifications/firebase-push.transport.js';
import { NotificationEmailService } from '../src/notifications/notification-email.service.js';
import { ModerationEvidenceService } from '../src/governance/moderation-evidence.service.js';
import { S3Service } from '../src/storage/s3.service.js';
import { ConfigService } from '@nestjs/config';
import { createApiDocument, setupSwagger } from '../src/docs/swagger.js';
describe('US56–65 governance and notification foundations', () => {
  let mongo: MongoMemoryReplSet,
    app: INestApplication,
    users: Model<User>,
    connection: Connection;
  let admin: { id: string; token: string },
    developer: { id: string; token: string },
    client: { id: string; token: string };
  let encoded: string;
  const mail = {
    sendNotificationEmail: vi.fn().mockResolvedValue(undefined),
    sendActivityEmail: vi.fn().mockResolvedValue(undefined),
    enqueue: vi.fn(),
  };
  const auth = (who = admin) => ({ Authorization: `Bearer ${who.token}` });
  const firebase = {
    enabled: false,
    send: vi.fn().mockResolvedValue('fake-provider-receipt'),
  };
  async function identity(role: UserRole, administrator = false) {
    const id = new Types.ObjectId();
    const email = `${String(id)}@example.com`;
    await users.create({
      _id: id,
      email,
      fullName: 'Test Person',
      passwordHash: encoded,
      provider: 'password',
      role,
      accountType: administrator ? 'Admin' : 'User',
      status: UserStatus.Active,
      emailVerifiedAt: new Date(),
      termsAcceptedAt: new Date(),
      profileComplete: true,
    });
    const result = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: 'Application9' })
      .expect(200);
    return { id: String(id), token: result.body.accessToken };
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
            }),
          ],
        }),
        MongooseModule.forRoot(mongo.getUri()),
        GovernanceModule,
        NotificationDeliveryModule,
        ActivityModule,
        ModerationModule,
      ],
    })
      .overrideProvider(S3_DISK)
      .useValue(new InMemoryDisk({ publicUrl: 'https://media.example.com' }))
      .overrideProvider(FirebasePushTransport)
      .useValue(firebase)
      .overrideProvider(S3_DISK)
      .useValue(new InMemoryDisk({ publicUrl: 'https://media.example.com' }))
      .overrideProvider(ClamAvService)
      .useValue({ scan: vi.fn().mockResolvedValue(undefined) })
      .overrideProvider(MailService)
      .useValue(mail)
      .compile();
    app = module.createNestApplication();
    setupSwagger(app);
    await app.init();
    await app.listen(0, '127.0.0.1');
    for (const key of app.get(SchedulerRegistry).getIntervals())
      app.get(SchedulerRegistry).deleteInterval(key);
    users = app.get(getModelToken(USER_MODEL));
    connection = app.get(getConnectionToken());
    encoded = await hash('Application9', 4);
    admin = await identity(UserRole.Client, true);
    developer = await identity(UserRole.Developer);
    client = await identity(UserRole.Client);
  });
  afterAll(async () => {
    await app?.close();
    await mongo?.stop();
  });
  it('refuses non-admin settings access', async () => {
    await request(app.getHttpServer())
      .get('/admin/settings')
      .set(auth(developer))
      .expect(403);
  });
  it('allows one of two concurrent setting writes and retains the audit decision', async () => {
    const service = app.get(GovernanceService),
      state = await service.state();
    const results = await Promise.allSettled(
      [12, 13].map((value) =>
        service.change(admin.id, 'teamMaxMembers', {
          value,
          expectedVersion: state.version,
          reason: 'A valid business reason',
        }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      await service.audit.countDocuments({ action: 'setting.changed' }),
    ).toBe(1);
  });
  it('searches bilingual setting names and identifies the administrator on conflicts and history', async () => {
    const service = app.get(GovernanceService);
    const state = await service.state();
    await users.updateOne(
      { _id: admin.id },
      { $set: { fullName: 'Administrator One' } },
    );
    const value = state.values.reportsPerDay === 11 ? 12 : 11;
    await service.change(admin.id, 'reportsPerDay', {
      value,
      expectedVersion: state.version,
      reason: 'A valid moderation policy change',
    });
    const result = await request(app.getHttpServer())
      .get('/admin/settings?search=' + encodeURIComponent('بلاغات'))
      .set(auth())
      .expect(200);
    expect(result.body.items).toEqual([
      expect.objectContaining({
        key: 'reportsPerDay',
        name: { en: expect.any(String), ar: expect.any(String) },
        lastChange: expect.objectContaining({ adminName: 'Administrator One' }),
      }),
    ]);
    const conflict = await request(app.getHttpServer())
      .put('/admin/settings/reportsPerDay')
      .set(auth())
      .send({
        value: 13,
        expectedVersion: state.version,
        reason: 'Another valid policy change',
        confirm: true,
      })
      .expect(409);
    expect(conflict.body.changedBy.adminName).toBe('Administrator One');
    const history = await request(app.getHttpServer())
      .get('/admin/settings/reportsPerDay/history')
      .set(auth())
      .expect(200);
    expect(history.body[0].adminName).toBe('Administrator One');
    expect(
      (await service.list('notification emails')).items.some(
        (item) => item.key === 'notificationEmailsPerDay',
      ),
    ).toBe(true);
  });
  it('rejects dependency violations and converts Arabic digits', async () => {
    const state = await app.get(GovernanceService).state();
    await request(app.getHttpServer())
      .put('/admin/settings/teamMinActiveMembers')
      .set(auth())
      .send({
        value: 6,
        expectedVersion: state.version,
        reason: 'A valid business reason',
        confirm: true,
      })
      .expect(400);
    await request(app.getHttpServer())
      .put('/admin/settings/projectDrafts')
      .set(auth())
      .send({
        value: '١٢',
        expectedVersion: state.version,
        reason: 'A valid business reason',
        confirm: true,
      })
      .expect(200);
  });
  it('preserves legacy opt-outs and shares receipt preferences with chat', async () => {
    await users.updateOne(
      { _id: developer.id },
      { $set: { applicationEmails: false, teamInvitationEmails: false } },
    );
    const service = app.get(NotificationPreferencesService);
    expect((await service.get(developer.id)).email).toMatchObject({
      applications: false,
      invitations: false,
    });
    await service.patch(developer.id, {
      email: { invitations: true },
      readReceipts: false,
    });
    expect((await service.get(developer.id)).email).toMatchObject({
      applications: false,
      invitations: true,
    });
    expect(
      await connection
        .db!.collection('chatpreferences')
        .findOne({ _id: developer.id as never }),
    ).toMatchObject({ readReceipts: false });
  });
  it('refuses disabling security channels and invalid quiet hours', async () => {
    await request(app.getHttpServer())
      .patch('/me/preferences/notifications')
      .set(auth(developer))
      .send({ push: { account: false } })
      .expect(400);
    await request(app.getHttpServer())
      .patch('/me/preferences/notifications')
      .set(auth(developer))
      .send({ quietHours: { enabled: true, start: '22:00', end: '22:00' } })
      .expect(400);
  });
  it('keeps at most five devices and returns no raw provider token', async () => {
    const push = app.get(PushService);
    for (let index = 0; index < 6; index++)
      await push.register(developer.id, 'test-session', {
        installationId: randomUUID(),
        token: `fake-token-with-sufficient-length-${index}`,
        platform: 'android',
        appVersion: '1.0',
        language: 'ar',
      });
    expect(await push.devices.countDocuments({ userId: developer.id })).toBe(5);
    const result = await request(app.getHttpServer())
      .get('/me/push-devices')
      .set(auth(developer))
      .expect(200);
    expect(JSON.stringify(result.body)).not.toContain('fake-token');
  });
  it('suspends without revoking login, preserves preferences access, and reactivates safely', async () => {
    const preview = await app.get(AdminUsersService).impact(developer.id);
    await request(app.getHttpServer())
      .post(`/admin/users/${developer.id}/suspend`)
      .set(auth())
      .send({
        expectedRevision: preview.revision,
        reason: 'Spam',
        durationDays: 7,
        internalNote: 'A sufficiently detailed internal reason',
        message: 'A sufficiently detailed visible message',
        confirm: true,
      })
      .expect(200);
    await request(app.getHttpServer())
      .get('/auth/me')
      .set(auth(developer))
      .expect(200);
    await request(app.getHttpServer())
      .patch('/me/preferences/notifications')
      .set(auth(developer))
      .send({ showMessagePreview: false })
      .expect(200);
    const current = await app.get(AdminUsersService).impact(developer.id);
    await request(app.getHttpServer())
      .post(`/admin/users/${developer.id}/reactivate`)
      .set(auth())
      .send({
        expectedRevision: current.revision,
        reason: 'The suspension can now be lifted',
        confirm: true,
      })
      .expect(200);
    expect((await users.findById(developer.id).lean())?.status).toBe(
      UserStatus.Active,
    );
  });
  it('deduplicates profile visits and saves nothing when the owner disables them', async () => {
    const user = await users.findById(client.id).lean();
    const viewer = { ...user, id: client.id } as unknown as IdentityUser;
    await app
      .get(ProfileViewsService)
      .record('Developer', developer.id, viewer);
    await app
      .get(ProfileViewsService)
      .record('Developer', developer.id, viewer);
    expect(
      await connection.db!.collection('profileviewdedup').countDocuments(),
    ).toBe(1);
    await app
      .get(NotificationPreferencesService)
      .patch(developer.id, { profileViews: false });
    const other = await identity(UserRole.Client);
    await app
      .get(ProfileViewsService)
      .record('Developer', developer.id, { ...viewer, id: other.id });
    expect(
      await connection.db!.collection('profileviewdedup').countDocuments(),
    ).toBe(1);
  });
  it('groups reports, rejects duplicates, exclusively claims a case and preserves final decisions', async () => {
    const result = await request(app.getHttpServer())
      .post('/reports')
      .set(auth(developer))
      .send({
        targetType: 'Client',
        targetId: client.id,
        reason: 'Spam',
        details: 'Repeated unwanted messages',
      })
      .expect(201);
    const id = result.body.caseId;
    await request(app.getHttpServer())
      .post('/reports')
      .set(auth(developer))
      .send({ targetType: 'Client', targetId: client.id, reason: 'Spam' })
      .expect(409);
    const claimed = await request(app.getHttpServer())
      .post(`/admin/cases/${id}/claim`)
      .set(auth())
      .expect(200);
    const other = await identity(UserRole.Client, true);
    await request(app.getHttpServer())
      .post(`/admin/cases/${id}/claim`)
      .set(auth(other))
      .expect(409);
    await request(app.getHttpServer())
      .post(`/admin/cases/${id}/report-decision`)
      .set(auth())
      .send({
        expectedRevision: claimed.body.revision,
        action: 'Warn',
        rule: 'Spam policy',
        internalNote: 'The reviewed evidence confirms repeated spam.',
        publicMessage: 'Please stop sending unsolicited messages.',
        confirm: true,
      })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/admin/cases/${id}/report-decision`)
      .set(auth())
      .send({
        expectedRevision: claimed.body.revision,
        action: 'Dismiss',
        internalNote: 'A second decision must never replace the first.',
        confirm: true,
      })
      .expect(409);
    const mine = await request(app.getHttpServer())
      .get('/reports/me')
      .set(auth(developer))
      .expect(200);
    expect(mine.body.items[0]).toMatchObject({
      status: 'Resolved',
      result: 'ActionTaken',
    });
    expect(JSON.stringify(mine.body)).not.toContain('internalNote');
  });
  it('does not permit reporting your own content', async () => {
    await request(app.getHttpServer())
      .post('/reports')
      .set(auth(client))
      .send({ targetType: 'Client', targetId: client.id, reason: 'Spam' })
      .expect(404);
  });
  async function assignedProject() {
    const id = randomUUID(),
      conversationId = randomUUID(),
      applicationId = randomUUID(),
      now = new Date();
    await connection.db!.collection('projectcatalogs').updateOne(
      { _id: client.id as never },
      {
        $set: {
          revision: 0,
          publishedCount: 1,
          ownerDeleted: false,
          events: [],
          cleanupTasks: [],
          projects: [
            {
              id,
              title: 'A running test project',
              description:
                'An agreed project description with enough detail for this fixture.',
              requiredSkills: ['nestjs'],
              engagementType: 'Individual',
              status: 'In Progress',
              revision: 0,
              createdAt: now,
              updatedAt: now,
              publishedAt: now,
              assignedDeveloperId: developer.id,
              activeParticipantIds: [developer.id],
              historicalParticipantIds: [developer.id],
              files: [],
            },
          ],
        },
      },
      { upsert: true },
    );
    await connection.db!.collection('projectconversations').insertOne({
      _id: conversationId as never,
      projectId: id,
      applicationId,
      clientId: client.id,
      participantIds: [developer.id],
      originalParticipantIds: [developer.id],
      readOnly: false,
      createdAt: now,
    });
    await connection.db!.collection('applications').insertOne({
      _id: applicationId as never,
      projectId: id,
      ownerId: client.id,
      type: 'Individual',
      developerId: developer.id,
      submittedBy: developer.id,
      participantIds: [developer.id],
      originalParticipantIds: [developer.id],
      status: 'Accepted',
      statusChangedAt: now,
      proposedBudget: { amount: 300, currency: 'USD' },
      estimatedDuration: { value: 2, unit: 'Months' },
      createdAt: now,
      revision: 0,
    });
    return { id, conversationId };
  }
  it('opens a party dispute, blocks owner close, handles one-sided information and closes once', async () => {
    const project = await assignedProject();
    const opened = await request(app.getHttpServer())
      .post(`/projects/${project.id}/disputes`)
      .set(auth(developer))
      .send({
        reason: 'Missing delivery',
        statement: 'The agreed delivery requires an administrator review.',
      })
      .expect(201);
    const id = opened.body.id;
    await request(app.getHttpServer())
      .post(`/projects/${project.id}/close`)
      .set(auth(client))
      .send({
        outcome: 'Cancelled',
        reason: 'Owner cannot bypass the dispute',
        confirm: true,
      })
      .expect(409);
    await request(app.getHttpServer())
      .get(`/disputes/${id}`)
      .set(auth(await identity(UserRole.Developer)))
      .expect(404);
    const claimed = await request(app.getHttpServer())
      .post(`/admin/cases/${id}/claim`)
      .set(auth())
      .expect(200);
    await request(app.getHttpServer())
      .post(`/admin/cases/${id}/request-information`)
      .set(auth())
      .send({
        expectedRevision: claimed.body.revision,
        userIds: [developer.id],
        question: 'Please describe the delivery issue in more detail.',
      })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/disputes/${id}/reply`)
      .set(auth(developer))
      .send({ reply: 'The milestone does not match the accepted agreement.' })
      .expect(200);
    const row = await app.get(ModerationService).cases.findById(id).lean();
    expect(row?.status).toBe('Under Review');
    await request(app.getHttpServer())
      .post(`/admin/cases/${id}/dispute-decision`)
      .set(auth())
      .send({
        expectedRevision: row!.revision,
        action: 'Cancelled',
        internalNote: 'The supplied evidence justifies cancellation.',
        publicMessage: 'The project is cancelled after reviewing the dispute.',
        confirm: true,
      })
      .expect(200);
    const catalog = await connection
      .db!.collection('projectcatalogs')
      .findOne({ _id: client.id as never });
    expect(catalog!.projects[0]).toMatchObject({
      status: 'Closed',
      closedOutcome: 'Cancelled',
      inDispute: false,
    });
    const detail = await app.get(DisputesService).detail(
      {
        ...(await users.findById(developer.id).lean())!,
        id: developer.id,
      } as IdentityUser,
      id,
    );
    expect(JSON.stringify(detail)).not.toContain('internalNote');
  });
  it('archives two information rounds, rejects a stale reply and resumes the clock once after expiry', async () => {
    const project = await assignedProject();
    const opened = await request(app.getHttpServer())
      .post(`/projects/${project.id}/disputes`)
      .set(auth(developer))
      .send({
        reason: 'Missing delivery',
        statement: 'The agreed delivery requires an administrator review.',
      })
      .expect(201);
    const id = opened.body.id;
    const cases = app.get(ModerationService).cases;
    const claimed = await request(app.getHttpServer())
      .post(`/admin/cases/${id}/claim`)
      .set(auth())
      .expect(200);
    const first = await request(app.getHttpServer())
      .post(`/admin/cases/${id}/request-information`)
      .set(auth())
      .send({
        expectedRevision: claimed.body.revision,
        userIds: [developer.id, client.id],
        question: 'Please explain your part of the delivery.',
      })
      .expect(200);
    await Promise.all(
      [developer, client].map((who) =>
        request(app.getHttpServer())
          .post(`/disputes/${id}/reply`)
          .set(auth(who))
          .send({
            roundId: first.body.roundId,
            reply: `Private answer for ${who.id}`,
          })
          .expect(200),
      ),
    );
    const answered = (await cases.findById(id).lean())!;
    expect(answered.informationHistory).toHaveLength(1);
    expect(answered.informationHistory![0].requests).toHaveLength(2);
    const second = await request(app.getHttpServer())
      .post(`/admin/cases/${id}/request-information`)
      .set(auth())
      .send({
        expectedRevision: answered.revision,
        userIds: [developer.id],
        question: 'Please supply more detail about the missing milestone.',
      })
      .expect(200);
    expect(second.body.roundId).not.toBe(first.body.roundId);
    await request(app.getHttpServer())
      .post(`/disputes/${id}/reply`)
      .set(auth(developer))
      .send({
        roundId: first.body.roundId,
        reply: 'An old form must not answer the new question.',
      })
      .expect(409);
    const start = new Date(Date.now() - 4 * 86400000),
      deadline = new Date(+start + 3 * 86400000);
    await cases.updateOne(
      { _id: id },
      {
        $set: {
          'information.0.requestedAt': start,
          'information.0.dueAt': deadline,
        },
      },
    );
    await Promise.all([
      app.get(DisputesService).expireInformation(),
      app.get(DisputesService).expireInformation(),
    ]);
    await app.get(DisputesService).expireInformation();
    const expired = (await cases.findById(id).lean())!;
    expect(expired.informationHistory).toHaveLength(2);
    expect(expired.dueAt).toEqual(new Date(+answered.dueAt + 3 * 86400000));
    expect(expired.informationHistory![1]).toMatchObject({
      id: second.body.roundId,
      outcome: 'Expired',
      closedAt: deadline,
    });
    const detail = await request(app.getHttpServer())
      .get(`/disputes/${id}`)
      .set(auth(developer))
      .expect(200);
    expect(JSON.stringify(detail.body.informationHistory)).not.toContain(
      `Private answer for ${client.id}`,
    );
    expect(detail.body.informationHistory[0].requests).toHaveLength(1);
  });
  it('archives legacy replies before the next question and settles an expired round during a decision', async () => {
    const project = await assignedProject();
    const opened = await request(app.getHttpServer())
      .post(`/projects/${project.id}/disputes`)
      .set(auth(developer))
      .send({
        reason: 'Missing delivery',
        statement: 'The agreed delivery requires an administrator review.',
      })
      .expect(201);
    const id = opened.body.id,
      cases = app.get(ModerationService).cases;
    await request(app.getHttpServer())
      .post(`/admin/cases/${id}/claim`)
      .set(auth())
      .expect(200);
    const initial = (await cases.findById(id).lean())!;
    const oldStart = new Date(Date.now() - 86400000),
      oldReply = new Date(+oldStart + 1000);
    await cases.updateOne(
      { _id: id },
      {
        $set: {
          information: [
            {
              userId: developer.id,
              question: 'Legacy question',
              requestedAt: oldStart,
              dueAt: new Date(),
              reply: 'Legacy answer',
              repliedAt: oldReply,
              evidenceIds: ['legacy-proof'],
            },
          ],
        },
      },
    );
    await request(app.getHttpServer())
      .post(`/admin/cases/${id}/request-information`)
      .set(auth())
      .send({
        expectedRevision: initial.revision,
        userIds: [developer.id],
        question: 'Please provide a second round of information.',
      })
      .expect(200);
    const active = (await cases.findById(id).lean())!;
    expect(active.dueAt).toEqual(initial.dueAt);
    expect(active.informationHistory![0].requests[0]).toMatchObject({
      reply: 'Legacy answer',
      evidenceIds: ['legacy-proof'],
    });
    const start = new Date(Date.now() - 4 * 86400000),
      deadline = new Date(+start + 3 * 86400000);
    await cases.updateOne(
      { _id: id },
      {
        $set: {
          'information.0.requestedAt': start,
          'information.0.dueAt': deadline,
        },
      },
    );
    await request(app.getHttpServer())
      .post(`/admin/cases/${id}/dispute-decision`)
      .set(auth())
      .send({
        expectedRevision: active.revision,
        action: 'Continue',
        internalNote:
          'The available evidence supports continuing the agreement.',
        publicMessage: 'Please continue the agreed project.',
        confirm: true,
      })
      .expect(200);
    await app.get(DisputesService).expireInformation();
    const resolved = (await cases.findById(id).lean())!;
    expect(resolved.informationHistory).toHaveLength(2);
    expect(resolved.dueAt).toEqual(new Date(+initial.dueAt + 3 * 86400000));
    expect(resolved.status).toBe('Resolved');
  });
  it('does not apply a late SMTP failure for an old address to a newly verified address', async () => {
    const who = await identity(UserRole.Developer),
      service = app.get(NotificationEmailService);
    mail.sendNotificationEmail.mockImplementationOnce(async () => {
      await users.updateOne(
        { _id: who.id },
        {
          $set: {
            email: 'late-change@example.com',
            emailVerifiedAt: new Date(),
          },
        },
      );
      throw Object.assign(new Error('Old address rejected'), {
        responseCode: 550,
      });
    });
    await service.enqueue({
      id: randomUUID(),
      userId: who.id,
      category: 'account',
      subjectId: who.id,
      link: '/settings/notifications',
      email: true,
    });
    await service.drain();
    expect((await service.status(who.id)).suppressed).toBe(false);
    await users.updateOne(
      { _id: who.id },
      { $set: { email: `${who.id}@example.com` } },
    );
    expect((await service.status(who.id)).suppressed).toBe(true);
  });
  it('scopes permanent email rejection to an address and resumes only after a changed address is verified', async () => {
    const who = await identity(UserRole.Developer);
    const service = app.get(NotificationEmailService);
    mail.sendNotificationEmail.mockRejectedValueOnce(
      Object.assign(new Error('Rejected'), { responseCode: 550 }),
    );
    await service.enqueue({
      id: randomUUID(),
      userId: who.id,
      category: 'account',
      subjectId: who.id,
      link: '/settings/notifications',
      email: true,
    });
    await service.drain();
    expect((await service.status(who.id)).suppressed).toBe(true);
    const stored = await connection
      .db!.collection('notificationemailsuppression')
      .findOne({ userId: who.id });
    expect(stored?.addressHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(stored)).not.toContain('@example.com');
    await users.updateOne(
      { _id: who.id },
      {
        $set: { email: 'changed@example.com' },
        $unset: { emailVerifiedAt: '' },
      },
    );
    expect((await service.status(who.id)).suppressed).toBe(true);
    await users.updateOne(
      { _id: who.id },
      { $set: { emailVerifiedAt: new Date() } },
    );
    expect((await service.status(who.id)).suppressed).toBe(false);
    const before = mail.sendNotificationEmail.mock.calls.length;
    await service.enqueue({
      id: randomUUID(),
      userId: who.id,
      category: 'projects',
      subjectId: randomUUID(),
      link: '/projects',
      email: true,
      immediate: true,
    });
    await service.drain();
    expect(
      mail.sendNotificationEmail.mock.calls
        .slice(before)
        .some((call) => call[0] === 'changed@example.com'),
    ).toBe(true);
  });
  it('does not clear a newer rejection when an email delivery test finishes', async () => {
    const who = await identity(UserRole.Developer),
      service = app.get(NotificationEmailService);
    const collection = connection.db!.collection(
      'notificationemailsuppression',
    );
    await collection.insertOne({
      _id: who.id as never,
      at: new Date(),
      code: 'SMTP_PERMANENT_REJECTION',
      failureId: 'old',
    });
    mail.sendNotificationEmail.mockImplementationOnce(async () => {
      await collection.updateOne(
        { _id: who.id as never },
        { $set: { failureId: 'new' } },
      );
    });
    await service.test(who.id);
    expect((await service.status(who.id)).suppressed).toBe(true);
    await connection
      .db!.collection('notificationemailtestlimits')
      .deleteOne({ _id: who.id as never });
    await service.test(who.id);
    expect((await service.status(who.id)).suppressed).toBe(false);
  });
  it('retains original message evidence while replacing the chat message', async () => {
    const project = await assignedProject();
    const sent = await request(app.getHttpServer())
      .post(`/conversations/${project.conversationId}/messages`)
      .set(auth(developer))
      .send({
        requestId: randomUUID(),
        text: 'Original reported text retained only in administrative evidence',
      })
      .expect(201);
    const messageId = sent.body.message?.id ?? sent.body.id;
    expect(messageId).toBeTruthy();
    const report = await request(app.getHttpServer())
      .post('/reports')
      .set(auth(client))
      .send({
        targetType: 'Message',
        targetId: messageId,
        reason: 'Harassment',
      })
      .expect(201);
    const claim = await request(app.getHttpServer())
      .post(`/admin/cases/${report.body.caseId}/claim`)
      .set(auth())
      .expect(200);
    await request(app.getHttpServer())
      .post(`/admin/cases/${report.body.caseId}/report-decision`)
      .set(auth())
      .send({
        expectedRevision: claim.body.revision,
        action: 'Remove',
        internalNote: 'The message violates the harassment policy.',
        publicMessage: 'The reported message has been removed after review.',
        rule: 'Harassment policy',
        confirm: true,
      })
      .expect(200);
    const stored = await connection
      .db!.collection('chatmessages')
      .findOne({ _id: messageId });
    expect(stored!.text).toContain('removed by an administrator');
    expect(stored!.normalizedTokens).toEqual([]);
    const proof = await app
      .get(ModerationService)
      .cases.findById(report.body.caseId)
      .select('+snapshot')
      .lean();
    expect(proof!.snapshot.text).toContain('Original reported text');
  });
  it('groups notification emails and applies a scoped unsubscribe without login', async () => {
    const delivery = app.get(NotificationEmailService);
    for (let n = 0; n < 2; n++)
      await delivery.enqueue({
        id: randomUUID(),
        userId: client.id,
        category: 'applications',
        subjectId: 'same-project',
        link: '/applications',
        email: true,
      });
    const batches = await connection
      .db!.collection('notificationemailbatches')
      .find({ userId: client.id, category: 'applications' })
      .toArray();
    expect(batches).toHaveLength(1);
    expect(batches[0].eventIds).toHaveLength(2);
    await connection
      .db!.collection('notificationemailbatches')
      .updateMany({ userId: client.id }, { $set: { dueAt: new Date(0) } });
    await delivery.drain();
    const args = mail.sendNotificationEmail.mock.calls.at(-1) as unknown as [
      string,
      { unsubscribeUrl: string },
    ];
    const token = new URL(args[1].unsubscribeUrl).searchParams.get('token')!;
    await request(app.getHttpServer())
      .get(`/notifications/email/unsubscribe?token=${token}`)
      .expect(200);
    expect(
      (await app.get(NotificationPreferencesService).get(client.id)).email
        .applications,
    ).toBe(true);
    await request(app.getHttpServer())
      .post(`/notifications/email/unsubscribe?token=${token}`)
      .expect(200);
    expect(
      (await app.get(NotificationPreferencesService).get(client.id)).email
        .applications,
    ).toBe(false);
  });
  it('sends through a fake FCM transport while suppressing only the foreground device', async () => {
    const project = await assignedProject();
    const sent = await request(app.getHttpServer())
      .post(`/conversations/${project.conversationId}/messages`)
      .set(auth(developer))
      .send({
        requestId: randomUUID(),
        text: 'A new message for the mobile delivery test',
      })
      .expect(201);
    const messageId = sent.body.message?.id ?? sent.body.id,
      push = app.get(PushService);
    const ids = [];
    for (let n = 0; n < 3; n++)
      ids.push(
        (
          await push.register(client.id, 'mobile-session', {
            installationId: randomUUID(),
            token: `mobile-test-token-sufficient-length-${n}`,
            platform: 'android',
            appVersion: '1',
            language: 'ar',
          })
        ).id,
      );
    await push.presence(
      client.id,
      'mobile-session',
      ids[0],
      project.conversationId,
    );
    firebase.enabled = true;
    try {
      firebase.send.mockClear();
      const eventId = randomUUID();
      await push.enqueue({
        _id: eventId,
        userId: client.id,
        category: 'messages',
        roomId: project.conversationId,
        messageId,
        link: '/conversations',
      });
      await push.drain();
      expect(
        firebase.send.mock.calls.filter(
          (args) =>
            (args[0] as { data: { eventId: string } }).data.eventId === eventId,
        ),
      ).toHaveLength(2);
      expect(
        await connection
          .db!.collection('chatreceipts')
          .countDocuments({ messageId }),
      ).toBe(0);
    } finally {
      firebase.enabled = false;
    }
  });
  it('copies proof into private storage and purges verification evidence without deleting the decision', async () => {
    app.get(ConfigService).set('MODERATION_FILES_PRIVATE', true);
    try {
      const s3 = app.get(S3Service),
        key = s3.createKey('profiles/proof');
      await s3.putFile(key, {
        body: Buffer.from('proof bytes'),
        contentType: 'text/plain',
      });
      const evidence = app.get(ModerationEvidenceService),
        capture = await evidence.capture({
          photo: { key, contentType: 'text/plain' },
        });
      expect(capture.evidence).toHaveLength(1);
      expect(capture.evidence[0].key).toMatch(/^private\/moderation\//);
      await s3.deleteFile(key);
      expect((await s3.getFileBuffer(capture.evidence[0].key)).toString()).toBe(
        'proof bytes',
      );
      const id = randomUUID();
      await app.get(ModerationService).cases.create({
        _id: id,
        kind: 'Verification',
        targetType: 'Developer',
        targetId: developer.id,
        subjectUserId: developer.id,
        participantIds: [],
        status: 'Resolved',
        priority: 'Normal',
        createdAt: new Date(),
        dueAt: new Date(),
        revision: 0,
        reportCount: 0,
        contentHash: id,
        snapshot: capture.snapshot,
        evidence: capture.evidence,
        evidenceExpiresAt: new Date(0),
        decision: {
          action: 'Approve',
          internalNote: '',
          at: new Date(),
          adminId: admin.id,
        },
      });
      await evidence.sweep();
      const row = await app
        .get(ModerationService)
        .cases.findById(id)
        .select('+snapshot')
        .lean();
      expect(row!.decision!.action).toBe('Approve');
      expect(row!.evidence).toEqual([]);
      expect(row!.snapshot).toEqual({ purged: true });
    } finally {
      app.get(ConfigService).set('MODERATION_FILES_PRIVATE', false);
    }
  });
  it('serves US56–65 routes, request bodies and labelled groups in the Swagger UI and JSON', async () => {
    const doc = createApiDocument(app);
    expect(
      doc.paths['/admin/users/{id}/suspend'].post!.requestBody,
    ).toBeTruthy();
    expect(doc.paths['/me/push-devices'].post!.requestBody).toBeTruthy();
    expect(doc.paths['/reports'].post!.requestBody).toBeTruthy();
    const response = await request(app.getHttpServer())
      .get('/api/docs-json')
      .expect(200);
    for (const path of [
      '/me/preferences/notifications',
      '/me/push-devices',
      '/admin/cases',
      '/reports',
      '/admin/users',
      '/admin/settings',
      '/configuration',
      '/projects/{id}/disputes',
    ])
      expect(response.body.paths[path]).toBeDefined();
    expect(response.body.tags).toContainEqual(
      expect.objectContaining({
        name: 'Administration settings',
        description: expect.stringContaining('US65'),
      }),
    );
    const ui = await request(app.getHttpServer())
      .get('/api/docs/swagger-ui-init.js')
      .expect(200);
    expect(ui.text).toContain('/admin/users/{id}/suspend');
    expect(ui.text).toContain('/me/push-devices');
  });
  it('does not push a private message to a departed party even when chat membership is stale', async () => {
    const project = await assignedProject();
    const sent = await request(app.getHttpServer())
      .post(`/conversations/${project.conversationId}/messages`)
      .set(auth(client))
      .send({
        requestId: randomUUID(),
        text: 'A private message before a canonical departure',
      })
      .expect(201);
    const messageId = sent.body.message?.id ?? sent.body.id,
      eventId = randomUUID(),
      push = app.get(PushService);
    await connection.db!.collection('projectcatalogs').updateOne(
      { _id: client.id as never, 'projects.id': project.id },
      {
        $set: { 'projects.$.activeParticipantIds': [] },
        $unset: { 'projects.$.assignedDeveloperId': '' },
      },
    );
    firebase.enabled = true;
    try {
      firebase.send.mockClear();
      await push.enqueue({
        _id: eventId,
        userId: developer.id,
        category: 'messages',
        roomId: project.conversationId,
        messageId,
        link: '/conversations',
      });
      await push.drain();
      expect(
        firebase.send.mock.calls.filter(
          (args) =>
            (args[0] as { data: { eventId: string } }).data.eventId === eventId,
        ),
      ).toHaveLength(0);
    } finally {
      firebase.enabled = false;
    }
  });
});
