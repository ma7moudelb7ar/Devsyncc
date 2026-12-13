import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { PasswordResetPageController } from '../src/auth/password/password-reset-page.controller.js';

describe('Password reset web page (e2e)', () => {
  let app: INestApplication;
  let server: App;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PasswordResetPageController],
    }).compile();
    app = module.createNestApplication();
    await app.init();
    server = app.getHttpServer() as App;
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves the same Arabic form without reflecting tokens or HTML input', async () => {
    const plain = await request(server).get('/reset-password').expect(200);
    const supplied = await request(server)
      .get('/reset-password')
      .query({ token: '<script>alert(1)</script>' })
      .expect('Content-Type', /text\/html; charset=utf-8/)
      .expect(200);
    expect(supplied.text).toBe(plain.text);
    expect(supplied.text).toContain('lang="ar" dir="rtl"');
    expect(supplied.text).toContain('id="reset-form"');
    expect(supplied.text).not.toContain('<script>alert(1)</script>');
  });

  it.each([
    ['/reset-password', /text\/html/],
    ['/reset-password/styles.css', /text\/css/],
    ['/reset-password/app.js', /text\/javascript/],
  ])('serves %s with private-page protections', async (path, contentType) => {
    const reply = await request(server)
      .get(path as string)
      .expect('Content-Type', contentType as RegExp)
      .expect('Cache-Control', 'no-store')
      .expect('Referrer-Policy', 'no-referrer')
      .expect('X-Content-Type-Options', 'nosniff')
      .expect('X-Frame-Options', 'DENY')
      .expect(200);
    expect(reply.headers['content-security-policy']).toContain(
      "default-src 'none'",
    );
    expect(reply.headers['content-security-policy']).toContain(
      "connect-src 'self'",
    );
    expect(reply.headers['content-security-policy']).toContain(
      "frame-ancestors 'none'",
    );
  });

  it('does not expose arbitrary files through the asset route', async () => {
    await request(server).get('/reset-password/.env').expect(404);
    await request(server)
      .get('/reset-password/password.service.ts')
      .expect(404);
  });
});
