import { Logger, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AuthController } from '../src/auth/auth.controller.js';
import { AuthService } from '../src/auth/auth.service.js';
import { AccountController } from '../src/auth/account/account.controller.js';
import { AccountDeletionService } from '../src/auth/account/account-deletion.service.js';
import { ResendVerificationService } from '../src/auth/account/resend-verification.service.js';
import { PasswordController } from '../src/auth/password/password.controller.js';
import { PasswordService } from '../src/auth/password/password.service.js';
import { RateLimitService } from '../src/auth/security/rate-limit.service.js';
import { AuthGuard } from '../src/auth/session/auth.guard.js';
import { SessionService } from '../src/auth/session/session.service.js';
import { createValidationPipe } from '../src/common/validation.pipe.js';
import { MailModule } from '../src/mail/mail.module.js';
import { MailEventsService } from '../src/mail/mail-events.service.js';
import { UsersRepository } from '../src/users/users.repository.js';
import { UserStatus } from '../src/users/user.schema.js';

const smtp = vi.hoisted(() => ({ sendMail: vi.fn(), close: vi.fn() }));
vi.mock('nodemailer', () => ({
  default: { createTransport: vi.fn(() => smtp) },
}));

describe('Real mail events across HTTP (isolated SMTP)', () => {
  let app: INestApplication;
  let server: App;
  let release: () => void;
  let delivered: boolean;
  const identity = {
    id: 'test-id',
    email: 'sara@example.com',
    fullName: 'Sara Hassan',
    provider: 'password',
    passwordHash: 'existing-hash',
    status: UserStatus.Active,
  };
  const users = {
    existsByEmail: vi.fn(),
    createPending: vi.fn(),
    findIdentityByEmail: vi.fn(),
    replaceResetToken: vi.fn(),
    replaceVerificationToken: vi.fn(),
    findByResetToken: vi.fn(),
    consumeResetToken: vi.fn(),
  };
  const limits = {
    reserveEmail: vi.fn(),
    commitEmail: vi.fn(),
    rollbackEmail: vi.fn(),
    markVerificationEmailSent: vi.fn(),
    clearFailures: vi.fn(),
  };
  const sessions = { revokeAllForUser: vi.fn() };

  beforeEach(async () => {
    vi.clearAllMocks();
    delivered = false;
    const delivery = new Promise<void>((resolve) => {
      release = resolve;
    });
    smtp.sendMail.mockImplementation(async () => {
      await delivery;
      delivered = true;
      return { accepted: [identity.email], rejected: [] };
    });
    users.existsByEmail.mockResolvedValue(false);
    users.createPending.mockResolvedValue({
      ...identity,
      status: UserStatus.PendingVerification,
    });
    users.findIdentityByEmail.mockResolvedValue(identity);
    users.findByResetToken.mockResolvedValue(identity);
    users.consumeResetToken.mockResolvedValue(identity);
    users.replaceResetToken.mockResolvedValue(true);
    users.replaceVerificationToken.mockResolvedValue(true);
    limits.reserveEmail.mockResolvedValue({
      key: 'limit-key',
      leaseId: 'lease',
    });
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              EMAIL: 'test@gmail.com',
              PASSWORD: 'fake-test-only',
              SALT_ROUND: 4,
              APP_URL: 'https://api.example.com',
            }),
          ],
        }),
        MailModule,
      ],
      controllers: [AuthController, PasswordController, AccountController],
      providers: [
        AuthService,
        PasswordService,
        ResendVerificationService,
        { provide: UsersRepository, useValue: users },
        { provide: RateLimitService, useValue: limits },
        { provide: SessionService, useValue: sessions },
        { provide: AuthGuard, useValue: { canActivate: () => true } },
        { provide: AccountDeletionService, useValue: {} },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(createValidationPipe());
    await app.init();
    server = app.getHttpServer() as App;
  });

  afterEach(async () => {
    release();
    await app.close();
    vi.restoreAllMocks();
  });

  it('returns registration success while Gmail is still pending', async () => {
    const response = await request(server)
      .post('/auth/register')
      .send({
        fullName: 'Sara Hassan',
        email: identity.email,
        password: 'StrongPass9',
        confirmPassword: 'StrongPass9',
        role: 'Developer',
        acceptTerms: true,
      })
      .timeout({ deadline: 1500 })
      .expect(201);
    expect(response.body.code).toBe('REGISTRATION_SUCCESS');
    await vi.waitFor(() => expect(smtp.sendMail).toHaveBeenCalledOnce());
    expect(delivered).toBe(false);
    expect(limits.markVerificationEmailSent).toHaveBeenCalledWith(
      identity.email,
    );
    expect(smtp.sendMail.mock.lastCall![0].html).toContain(
      'تفعيل البريد الإلكتروني',
    );
  });

  it('acknowledges password recovery before SMTP and only then promotes the link', async () => {
    await request(server)
      .post('/auth/forgot-password')
      .send({ email: identity.email })
      .timeout({ deadline: 1500 })
      .expect(200);
    await vi.waitFor(() => expect(smtp.sendMail).toHaveBeenCalledOnce());
    expect(delivered).toBe(false);
    expect(users.replaceResetToken).not.toHaveBeenCalled();
    expect(limits.commitEmail).not.toHaveBeenCalled();
    expect(smtp.sendMail.mock.lastCall![0].html).toContain(
      '/reset-password?token=',
    );
    release();
    await vi.waitFor(() =>
      expect(users.replaceResetToken).toHaveBeenCalledOnce(),
    );
    expect(limits.commitEmail).toHaveBeenCalledOnce();
  });

  it('isolates SMTP failure from an already accepted response and preserves the old reset link', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    smtp.sendMail.mockRejectedValue(
      new Error(
        'SMTP secret=private recipient=sara@example.com token=private-token',
      ),
    );
    await request(server)
      .post('/auth/forgot-password')
      .send({ email: identity.email })
      .expect(200);
    await vi.waitFor(() => expect(limits.rollbackEmail).toHaveBeenCalledOnce());
    expect(users.replaceResetToken).not.toHaveBeenCalled();
    expect(limits.commitEmail).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(
      /private|sara@example.com/,
    );
  });

  it('returns resend acceptance while leaving the previous verification link intact until delivery', async () => {
    users.findIdentityByEmail.mockResolvedValue({
      ...identity,
      status: UserStatus.PendingVerification,
    });
    await request(server)
      .post('/auth/resend-verification')
      .send({ email: identity.email })
      .timeout({ deadline: 1500 })
      .expect(200);
    await vi.waitFor(() => expect(smtp.sendMail).toHaveBeenCalledOnce());
    expect(users.replaceVerificationToken).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() =>
      expect(users.replaceVerificationToken).toHaveBeenCalledOnce(),
    );
  });

  it('keeps the previous verification link and releases the reservation after SMTP failure', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    users.findIdentityByEmail.mockResolvedValue({
      ...identity,
      status: UserStatus.PendingVerification,
    });
    smtp.sendMail.mockRejectedValue(new Error('SMTP unavailable'));
    await request(server)
      .post('/auth/resend-verification')
      .send({ email: identity.email })
      .expect(200);
    await vi.waitFor(() => expect(limits.rollbackEmail).toHaveBeenCalledOnce());
    expect(users.replaceVerificationToken).not.toHaveBeenCalled();
  });

  it('finishes the reset and session revocation without waiting for the notification', async () => {
    const response = await request(server)
      .post('/auth/reset-password')
      .send({
        token: 'a'.repeat(64),
        newPassword: 'ChangedPass9',
        confirmNewPassword: 'ChangedPass9',
      })
      .timeout({ deadline: 1500 })
      .expect(200);
    expect(response.body).toMatchObject({
      code: 'PASSWORD_RESET_SUCCESS',
      notificationQueued: true,
    });
    expect(response.body).not.toHaveProperty('notificationSent');
    expect(sessions.revokeAllForUser).toHaveBeenCalledWith(identity.id);
    await vi.waitFor(() => expect(smtp.sendMail).toHaveBeenCalledOnce());
    expect(delivered).toBe(false);
  });

  it('returns a dispatch error if the background listener cannot accept work', async () => {
    vi.spyOn(app.get(MailEventsService), 'enqueue').mockRejectedValue(
      new Error('unavailable'),
    );
    await request(server)
      .post('/auth/forgot-password')
      .send({ email: identity.email })
      .expect(503);
    expect(limits.rollbackEmail).toHaveBeenCalledOnce();
    expect(smtp.sendMail).not.toHaveBeenCalled();
  });

  it('drains accepted mail before closing the SMTP transporter on graceful shutdown', async () => {
    await request(server)
      .post('/auth/forgot-password')
      .send({ email: identity.email })
      .expect(200);
    await vi.waitFor(() => expect(smtp.sendMail).toHaveBeenCalledOnce());
    const closing = app.close();
    expect(smtp.close).not.toHaveBeenCalled();
    release();
    await closing;
    expect(delivered).toBe(true);
    expect(smtp.close).toHaveBeenCalledOnce();
  });
});
