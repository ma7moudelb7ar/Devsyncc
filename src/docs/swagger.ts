import type { INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  SwaggerModule,
  type OpenAPIObject,
} from '@nestjs/swagger';
import { schemaRef } from '../common/api.openapi.js';
import {
  addModuleTags,
  applyModuleDocuments,
  moduleRequestNames,
} from './module-documents.js';

export function createApiDocument(app: INestApplication): OpenAPIObject {
  const configuration = addModuleTags(new DocumentBuilder())
    .setTitle('DevSync API')
    .setVersion('0.0.1')
    .setDescription(
      [
        'DevSync HTTP API through US72: identity, profiles, teams, projects, discovery, applications, messaging, notifications, audited administration, explainable matching, professional verification requests and two-factor security management. Runtime business limits are available at /configuration; numeric limits in older examples are defaults. Socket.IO namespace /realtime is documented in docs/messaging-invitations-us46-us55.md.',
        'للتجربة: فعّل بريدك، ثم استخدم Login للحصول على accessToken. اضغط Authorize والصق التوكن فقط بدون كلمة Bearer.',
        '1. Register and verify your email. 2. Call POST /auth/login. 3. Copy accessToken into Authorize (without the Bearer prefix).',
        'Access tokens last 15 minutes. Refresh tokens rotate on use within a fixed seven-day session. Use the newest refreshToken for each refresh.',
        'Forgot-password emails open the Arabic web form at /reset-password?token=... on APP_URL. Users enter their new password there; token inspection and submission happen automatically.',
        'Google sign-in needs a Google ID token issued for WEB_CLIENT_ID. Enabled MFA returns a five-minute challenge before any session is issued.',
        'Responses include English and Arabic messages. All credentials and examples in this document are fictional; signing and Gmail secrets stay on the server.',
        'Use Try it out on individual operations. Requests perform their documented actions, including sending emails and permanently deleting the authenticated account when explicitly confirmed.',
      ].join('\n\n'),
    )
    .addServer('/')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          'Paste the accessToken returned by Login, Google sign-in, or MFA completion. Do not paste a refresh token or server signing secret. Swagger adds the Bearer prefix.',
      },
      'access-token',
    )
    .build();
  const document = SwaggerModule.createDocument(app, configuration, {
    autoTagControllers: false,
    standardSchemaConverter: (schema, { schemaType }) => {
      const name =
        schemaType === 'input' ? moduleRequestNames.get(schema) : undefined;
      return name ? { schema: schemaRef(name) } : undefined;
    },
    operationIdFactory: (controller, method) =>
      `${controller.replace(/Controller$/, '')}_${method}`,
  });
  applyModuleDocuments(document);
  return document;
}

export function setupSwagger(app: INestApplication): void {
  SwaggerModule.setup('api/docs', app, () => createApiDocument(app), {
    jsonDocumentUrl: '/api/docs-json',
    raw: ['json'],
    customSiteTitle: 'DevSync API Documentation',
    swaggerOptions: {
      docExpansion: 'none',
      deepLinking: true,
      filter: true,
      displayRequestDuration: true,
      persistAuthorization: false,
      validatorUrl: null,
    },
  });
}
