import {
  UnauthorizedException,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createValidationPipe } from '../../common/validation.pipe.js';
import { AuthGuard } from '../session/auth.guard.js';
import { PasswordController } from './password.controller.js';
import { PasswordService } from './password.service.js';

describe('PasswordController HTTP contract', () => {
  let app: INestApplication<App>;
  let passwords: {
    forgotPassword: ReturnType<typeof vi.fn>;
    inspectResetLink: ReturnType<typeof vi.fn>;
    resetPassword: ReturnType<typeof vi.fn>;
    changePassword: ReturnType<typeof vi.fn>;
  };
  const context = { user: { id: 'user-1' }, sessionId: 'session-1' };
  const token = 'a'.repeat(64);

  beforeEach(async () => {
    passwords = {
      forgotPassword: vi
        .fn()
        .mockResolvedValue({ code: 'PASSWORD_RESET_REQUESTED' }),
      inspectResetLink: vi
        .fn()
        .mockResolvedValue({ code: 'PASSWORD_RESET_LINK_VALID' }),
      resetPassword: vi.fn().mockResolvedValue({
        code: 'PASSWORD_RESET_SUCCESS',
        nextAction: 'login',
      }),
      changePassword: vi.fn().mockResolvedValue({ code: 'PASSWORD_CHANGED' }),
    };
    const module = await Test.createTestingModule({
      controllers: [PasswordController],
      providers: [
        { provide: PasswordService, useValue: passwords },
        { provide: APP_PIPE, useFactory: createValidationPipe },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate(execution: ExecutionContext) {
          const incoming = execution.switchToHttp().getRequest();
          if (incoming.headers.authorization !== 'Bearer test-access')
            throw new UnauthorizedException();
          incoming.auth = context;
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
  });

  it('accepts anonymous forgot-password requests with normalized email and HTTP 200', async () => {
    await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .send({ email: ' VISITOR@EXAMPLE.COM ', role: 'Admin' })
      .expect(200);
    expect(passwords.forgotPassword).toHaveBeenCalledWith({
      email: 'visitor@example.com',
    });
  });

  it('rejects an invalid forgot-password email before account lookup', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .send({ email: 'broken' })
      .expect(400);
    expect(response.body.code).toBe('VALIDATION_FAILED');
    expect(response.body.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'email', code: 'EMAIL_INVALID' }),
      ]),
    );
    expect(passwords.forgotPassword).not.toHaveBeenCalled();
  });

  it('inspects a reset link through GET with cache and referrer leakage disabled', async () => {
    const response = await request(app.getHttpServer())
      .get('/auth/reset-password')
      .query({ token })
      .expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(passwords.inspectResetLink).toHaveBeenCalledWith(token);
    expect(passwords.resetPassword).not.toHaveBeenCalled();
  });

  it('returns the same invalid reset-link contract for a missing or malformed token', async () => {
    for (const path of [
      '/auth/reset-password',
      '/auth/reset-password?token=broken',
    ]) {
      const response = await request(app.getHttpServer()).get(path).expect(400);
      expect(response.body.code).toBe('PASSWORD_RESET_LINK_INVALID');
      expect(response.body.nextAction).toBe('forgot-password');
      expect(response.headers['cache-control']).toBe('no-store');
    }
    expect(passwords.inspectResetLink).not.toHaveBeenCalled();
  });

  it('submits a new password and exact confirmation without requiring an existing session', async () => {
    const body = {
      token,
      newPassword: 'NewStrong9',
      confirmNewPassword: 'NewStrong9',
    };
    const response = await request(app.getHttpServer())
      .post('/auth/reset-password')
      .send({ ...body, role: 'Admin' })
      .expect(200);
    expect(response.body.nextAction).toBe('login');
    expect(passwords.resetPassword).toHaveBeenCalledWith(body);
  });

  it('does not consume a reset link when password confirmation is invalid', async () => {
    await request(app.getHttpServer())
      .post('/auth/reset-password')
      .send({
        token,
        newPassword: 'NewStrong9',
        confirmNewPassword: 'Different9',
      })
      .expect(400);
    expect(passwords.resetPassword).not.toHaveBeenCalled();
  });

  it('requires authentication for changing a password', async () => {
    await request(app.getHttpServer())
      .post('/auth/change-password')
      .send({
        currentPassword: 'Current9',
        newPassword: 'NewStrong9',
        confirmNewPassword: 'NewStrong9',
      })
      .expect(401);
    expect(passwords.changePassword).not.toHaveBeenCalled();
  });

  it('takes the current session from the guard and strips untrusted client session identifiers', async () => {
    const body = {
      currentPassword: 'Current9',
      newPassword: 'NewStrong9',
      confirmNewPassword: 'NewStrong9',
    };
    await request(app.getHttpServer())
      .post('/auth/change-password')
      .set('Authorization', 'Bearer test-access')
      .send({ ...body, sessionId: 'another-device' })
      .expect(200);
    expect(passwords.changePassword).toHaveBeenCalledWith(context, body);
  });
});
