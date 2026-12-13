import type { INestApplication } from '@nestjs/common';
import type {
  OpenAPIObject,
  OperationObject,
  ReferenceObject,
  SchemaObject,
} from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppController } from '../src/app.controller.js';
import { AppService } from '../src/app.service.js';
import { AccountController } from '../src/auth/account/account.controller.js';
import { AccountDeletionService } from '../src/auth/account/account-deletion.service.js';
import { ResendVerificationService } from '../src/auth/account/resend-verification.service.js';
import { AuthController } from '../src/auth/auth.controller.js';
import { AuthService } from '../src/auth/auth.service.js';
import { GoogleAuthController } from '../src/auth/google/google-auth.controller.js';
import { GoogleAuthService } from '../src/auth/google/google-auth.service.js';
import { PasswordController } from '../src/auth/password/password.controller.js';
import { PasswordService } from '../src/auth/password/password.service.js';
import { PasswordResetPageController } from '../src/auth/password/password-reset-page.controller.js';
import { AuthGuard } from '../src/auth/session/auth.guard.js';
import { LoginService } from '../src/auth/session/login.service.js';
import { SessionController } from '../src/auth/session/session.controller.js';
import { SessionService } from '../src/auth/session/session.service.js';
import { setupSwagger } from '../src/docs/swagger.js';

type HttpMethod = 'get' | 'post' | 'delete';

const routes: readonly [HttpMethod, string, string][] = [
  ['get', '/', '200'],
  ['post', '/auth/register', '201'],
  ['get', '/auth/verify-email', '200'],
  ['post', '/auth/resend-verification', '200'],
  ['post', '/auth/login', '200'],
  ['post', '/auth/refresh', '200'],
  ['post', '/auth/logout', '200'],
  ['post', '/auth/two-factor/verify', '200'],
  ['get', '/auth/me', '200'],
  ['post', '/auth/google', '200'],
  ['post', '/auth/google/complete-registration', '200'],
  ['post', '/auth/forgot-password', '200'],
  ['get', '/auth/reset-password', '200'],
  ['post', '/auth/reset-password', '200'],
  ['post', '/auth/change-password', '200'],
  ['get', '/auth/delete-account/eligibility', '200'],
  ['delete', '/auth/account', '200'],
];

function walk(
  value: unknown,
  visit: (object: Record<string, unknown>) => void,
) {
  if (Array.isArray(value)) {
    for (const child of value) walk(child, visit);
  } else if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    visit(object);
    for (const child of Object.values(object)) walk(child, visit);
  }
}

describe('Swagger documentation (e2e)', () => {
  let app: INestApplication;
  let server: App;
  let document: OpenAPIObject;

  // Every domain boundary is a spy: opening documentation must not execute
  // account operations, connect to MongoDB, contact Google, or deliver email.
  const auth = { register: vi.fn(), verifyEmail: vi.fn() };
  const login = { login: vi.fn() };
  const sessions = {
    refresh: vi.fn(),
    logout: vi.fn(),
    completeMfa: vi.fn(),
    me: vi.fn(),
    authenticateHeader: vi.fn(),
  };
  const google = { login: vi.fn(), complete: vi.fn() };
  const passwords = {
    forgotPassword: vi.fn(),
    inspectResetLink: vi.fn(),
    resetPassword: vi.fn(),
    changePassword: vi.fn(),
  };
  const resend = { resend: vi.fn() };
  const deletion = { eligibility: vi.fn(), deleteAccount: vi.fn() };
  const health = { getHello: vi.fn() };
  const services = [
    auth,
    login,
    sessions,
    google,
    passwords,
    resend,
    deletion,
    health,
  ];

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [
        AppController,
        AuthController,
        SessionController,
        GoogleAuthController,
        PasswordController,
        PasswordResetPageController,
        AccountController,
      ],
      providers: [
        AuthGuard,
        { provide: AppService, useValue: health },
        { provide: AuthService, useValue: auth },
        { provide: LoginService, useValue: login },
        { provide: SessionService, useValue: sessions },
        { provide: GoogleAuthService, useValue: google },
        { provide: PasswordService, useValue: passwords },
        { provide: ResendVerificationService, useValue: resend },
        { provide: AccountDeletionService, useValue: deletion },
      ],
    }).compile();

    app = module.createNestApplication();
    setupSwagger(app);
    await app.init();
    server = app.getHttpServer() as App;
    const response = await request(server).get('/api/docs-json').expect(200);
    document = response.body as OpenAPIObject;
  });

  afterEach(() => {
    for (const service of services) {
      for (const method of Object.values(service)) {
        expect(method).not.toHaveBeenCalled();
      }
    }
  });

  afterAll(async () => {
    await app?.close();
  });

  function operation(method: HttpMethod, path: string): OperationObject {
    const operation = document.paths[path]?.[method];
    if (!operation)
      throw new Error(`Missing documented operation: ${method} ${path}`);
    return operation;
  }

  function schema(name: string): SchemaObject {
    return resolveSchema(document.components?.schemas?.[name]);
  }

  function resolveSchema(
    value: SchemaObject | ReferenceObject | undefined,
  ): SchemaObject {
    if (!value) throw new Error('Expected a documented schema');
    if ('$ref' in value) {
      const prefix = '#/components/schemas/';
      if (!value.$ref.startsWith(prefix)) {
        throw new Error(`Unexpected schema reference: ${value.$ref}`);
      }
      return schema(value.$ref.slice(prefix.length));
    }
    return value;
  }

  function successSchema(method: HttpMethod, path: string): SchemaObject {
    const response = operation(method, path).responses['200'];
    if (!response || '$ref' in response)
      throw new Error('Expected an inline response');
    return resolveSchema(response.content?.['application/json']?.schema);
  }

  it('publishes every implemented operation, its success status and useful summaries', () => {
    const documentedRoutes: string[] = [];
    const methods = [
      'get',
      'put',
      'post',
      'delete',
      'options',
      'head',
      'patch',
      'trace',
    ] as const;
    for (const [path, item] of Object.entries(document.paths)) {
      for (const method of methods) {
        if (item[method]) documentedRoutes.push(`${method} ${path}`);
      }
    }
    expect(documentedRoutes.sort()).toEqual(
      routes.map(([method, path]) => `${method} ${path}`).sort(),
    );
    const operationIds = new Set<string>();
    for (const [method, path, status] of routes) {
      const current = operation(method, path);
      expect(
        current.summary?.length,
        `${method} ${path} summary`,
      ).toBeGreaterThan(5);
      expect(current.tags?.length, `${method} ${path} tags`).toBeGreaterThan(0);
      expect(current.responses[status]).toBeDefined();
      expect(current.operationId).toBeTruthy();
      operationIds.add(current.operationId!);
    }
    expect(operationIds.size).toBe(routes.length);
  });

  it('documents request bodies and single-use email/reset query tokens explicitly', () => {
    const bodies: readonly [HttpMethod, string, string][] = [
      ['post', '/auth/register', 'RegisterRequest'],
      ['post', '/auth/resend-verification', 'ResendVerificationRequest'],
      ['post', '/auth/login', 'LoginRequest'],
      ['post', '/auth/refresh', 'RefreshRequest'],
      ['post', '/auth/logout', 'LogoutRequest'],
      ['post', '/auth/two-factor/verify', 'TwoFactorRequest'],
      ['post', '/auth/google', 'GoogleLoginRequest'],
      [
        'post',
        '/auth/google/complete-registration',
        'GoogleRegistrationRequest',
      ],
      ['post', '/auth/forgot-password', 'ForgotPasswordRequest'],
      ['post', '/auth/reset-password', 'ResetPasswordRequest'],
      ['post', '/auth/change-password', 'ChangePasswordRequest'],
      ['delete', '/auth/account', 'DeleteAccountRequest'],
    ];
    for (const [method, path, name] of bodies) {
      const body = operation(method, path).requestBody;
      if (!body || '$ref' in body)
        throw new Error(`Missing body schema for ${path}`);
      expect(
        body.content['application/json']?.schema,
        `${method} ${path} body`,
      ).toEqual({
        $ref: `#/components/schemas/${name}`,
      });
      expect(Object.keys(schema(name).properties ?? {}).length).toBeGreaterThan(
        0,
      );
    }
    for (const path of ['/auth/verify-email', '/auth/reset-password']) {
      const parameter = operation('get', path).parameters?.find(
        (candidate) => !('$ref' in candidate) && candidate.name === 'token',
      );
      if (!parameter || '$ref' in parameter)
        throw new Error(`Missing token query for ${path}`);
      expect(parameter).toMatchObject({
        name: 'token',
        in: 'query',
        required: true,
      });
      expect(resolveSchema(parameter.schema)).toMatchObject({ type: 'string' });
      expect(parameter.description?.length).toBeGreaterThan(5);
    }
  });

  it('keeps registration, credential and deletion constraints in the published contract', () => {
    const registration = schema('RegisterRequest');
    expect(registration.required).toEqual(
      expect.arrayContaining([
        'fullName',
        'email',
        'password',
        'confirmPassword',
        'role',
        'acceptTerms',
      ]),
    );
    expect(resolveSchema(registration.properties?.role).enum).toEqual([
      'Developer',
      'Client',
    ]);
    expect(resolveSchema(registration.properties?.password)).toMatchObject({
      writeOnly: true,
      minLength: 8,
    });
    expect(
      resolveSchema(registration.properties?.confirmPassword).writeOnly,
    ).toBe(true);
    const resendSchema = schema('ResendVerificationRequest');
    expect(resendSchema.anyOf).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ required: ['email'] }),
        expect.objectContaining({ required: ['verificationToken'] }),
      ]),
    );
    const confirmDeletion = resolveSchema(
      schema('DeleteAccountRequest').properties?.confirmDeletion,
    );
    expect(confirmDeletion.enum ?? [confirmDeletion.const]).toEqual([true]);
    expect(schema('DeleteAccountRequest').required).toContain(
      'confirmDeletion',
    );
    for (const [name, fields] of [
      ['LoginRequest', ['password']],
      ['ResetPasswordRequest', ['newPassword', 'confirmNewPassword']],
      [
        'ChangePasswordRequest',
        ['currentPassword', 'newPassword', 'confirmNewPassword'],
      ],
    ] as const) {
      for (const field of fields) {
        expect(resolveSchema(schema(name).properties?.[field]).writeOnly).toBe(
          true,
        );
      }
    }
  });

  it('requires JWT bearer authorization only for authenticated operations', () => {
    expect(
      document.components?.securitySchemes?.['access-token'],
    ).toMatchObject({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    });
    for (const [method, path] of [
      ['get', '/auth/me'],
      ['post', '/auth/change-password'],
      ['get', '/auth/delete-account/eligibility'],
      ['delete', '/auth/account'],
    ] as const) {
      expect(
        operation(method, path).security,
        `${method} ${path} security`,
      ).toContainEqual({
        'access-token': [],
      });
      expect(operation(method, path).responses['401']).toBeDefined();
    }
    for (const path of ['/auth/register', '/auth/login', '/auth/google']) {
      expect(
        operation('post', path).security ?? document.security ?? [],
      ).toEqual([]);
    }
  });

  it('describes token/MFA outcomes without publishing private persistence fields', () => {
    for (const path of [
      '/auth/login',
      '/auth/google',
      '/auth/google/complete-registration',
    ]) {
      const variants = successSchema('post', path).oneOf;
      expect(variants).toEqual(
        expect.arrayContaining([
          { $ref: '#/components/schemas/TokenPairResponse' },
          { $ref: '#/components/schemas/MfaChallengeResponse' },
        ]),
      );
    }
    expect(successSchema('post', '/auth/google').oneOf).toContainEqual({
      $ref: '#/components/schemas/GoogleRegistrationRequiredResponse',
    });
    for (const field of ['accessToken', 'refreshToken']) {
      expect(
        resolveSchema(schema('TokenPairResponse').properties?.[field]),
      ).toMatchObject({
        type: 'string',
        readOnly: true,
      });
    }
    for (const [name, value] of Object.entries(
      document.components?.schemas ?? {},
    )) {
      if (name.endsWith('Request')) continue;
      walk(value, (object) => {
        const properties = object.properties as
          Record<string, unknown> | undefined;
        for (const field of Object.keys(properties ?? {})) {
          expect(field).not.toMatch(
            /passwordHash|tokenHash|authVersion|twoFactorSecret|totpSecret/i,
          );
        }
      });
    }
  });

  it('resolves every local OpenAPI reference so Swagger can render complete models', () => {
    let references = 0;
    walk(document, (object) => {
      if (typeof object.$ref !== 'string') return;
      references++;
      expect(object.$ref).toMatch(/^#\//);
      const segments = object.$ref
        .slice(2)
        .split('/')
        .map((segment) =>
          decodeURIComponent(segment)
            .replaceAll('~1', '/')
            .replaceAll('~0', '~'),
        );
      let resolved: unknown = document;
      for (const segment of segments) {
        if (resolved === null || typeof resolved !== 'object') {
          resolved = undefined;
          break;
        }
        resolved = (resolved as Record<string, unknown>)[segment];
      }
      expect(resolved, `Unresolved reference: ${object.$ref}`).toBeDefined();
    });
    expect(references).toBeGreaterThan(30);
  });

  it('serves the interactive UI and assets without persisting authorization', async () => {
    const html = await request(server)
      .get('/api/docs')
      .redirects(1)
      .expect(200);
    expect(html.headers['content-type']).toContain('text/html');
    expect(html.text).toContain('swagger-ui');
    const css = await request(server)
      .get('/api/docs/swagger-ui.css')
      .expect(200);
    expect(css.headers['content-type']).toContain('text/css');
    const initializer = await request(server)
      .get('/api/docs/swagger-ui-init.js')
      .expect(200);
    expect(initializer.text).toMatch(/"persistAuthorization"\s*:\s*false/);
  });
});
