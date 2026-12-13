import { type INestApplication } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createValidationPipe } from '../../common/validation.pipe.js';
import { GoogleAuthController } from './google-auth.controller.js';
import { GoogleAuthService } from './google-auth.service.js';

describe('Google authentication HTTP boundary', () => {
  let app: INestApplication<App>;
  let service: {
    login: ReturnType<typeof vi.fn>;
    complete: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    service = {
      login: vi.fn().mockResolvedValue({
        code: 'GOOGLE_REGISTRATION_REQUIRED',
        nextAction: 'complete-registration',
      }),
      complete: vi.fn().mockResolvedValue({
        code: 'LOGIN_SUCCESS',
        nextAction: 'user-dashboard',
      }),
    };
    const module = await Test.createTestingModule({
      controllers: [GoogleAuthController],
      providers: [
        { provide: GoogleAuthService, useValue: service },
        { provide: APP_PIPE, useFactory: createValidationPipe },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('accepts a Google ID token on the public POST route with caching disabled', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/google')
      .send({ idToken: 'google-proof' })
      .expect(200);
    expect(response.body).toMatchObject({
      code: 'GOOGLE_REGISTRATION_REQUIRED',
      nextAction: 'complete-registration',
    });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(service.login).toHaveBeenCalledExactlyOnceWith('google-proof');
  });

  it.each([{}, { idToken: '' }, { idToken: 123 }])(
    'rejects a missing or invalid credential before reaching Google',
    async (body) => {
      const response = await request(app.getHttpServer())
        .post('/auth/google')
        .send(body)
        .expect(400);
      expect(response.body).toMatchObject({
        code: 'VALIDATION_FAILED',
        errors: [{ field: 'idToken', code: 'GOOGLE_ID_TOKEN_REQUIRED' }],
      });
      expect(response.body.errors[0].message.en).toBeTypeOf('string');
      expect(response.body.errors[0].message.ar).toBeTypeOf('string');
      expect(service.login).not.toHaveBeenCalled();
    },
  );

  it('validates and strips privilege input before completing registration', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/google/complete-registration')
      .send({
        idToken: 'proof',
        role: 'Client',
        acceptTerms: true,
        accountType: 'Admin',
        status: 'Active',
      })
      .expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(service.complete).toHaveBeenCalledExactlyOnceWith({
      idToken: 'proof',
      role: 'Client',
      acceptTerms: true,
    });
  });

  it.each([
    [{ idToken: 'proof', acceptTerms: true }, 'role', 'ROLE_REQUIRED'],
    [
      { idToken: 'proof', role: 'Admin', acceptTerms: true },
      'role',
      'ROLE_REQUIRED',
    ],
    [
      { idToken: 'proof', role: 'Client', acceptTerms: false },
      'acceptTerms',
      'TERMS_NOT_ACCEPTED',
    ],
  ])(
    'enforces registration role and terms at the HTTP boundary',
    async (body, field, code) => {
      const response = await request(app.getHttpServer())
        .post('/auth/google/complete-registration')
        .send(body)
        .expect(400);
      expect(response.body).toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(response.body.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ field, code })]),
      );
      expect(service.complete).not.toHaveBeenCalled();
    },
  );
});
