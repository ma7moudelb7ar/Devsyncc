# Dev Sync

NestJS 12 backend using TypeScript ESM, MongoDB with Mongoose, Gmail with Nodemailer, and S3. Implements **DEVSYNC-US-01 through US-28**: identity, Developer/Client profiles, portfolio, team lifecycle, private project drafts and publishing. See [US13–US20 API and concurrency details](docs/collaboration-us13-us20.md).

## Setup and configuration

```sh
npm install
npm run start:dev
```

Use your existing `.env`, or copy `.env.example` when setting up a new environment. The current `.env` and all its variable names are preserved.

| Variable                                | Purpose                                                                                                            |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `PORT`                                  | HTTP port, defaults to `3000`                                                                                      |
| `DB_URI`                                | MongoDB connection string                                                                                          |
| `SALT_ROUND`                            | bcrypt cost, integer from 4 to 15; use 10 or higher outside tests                                                  |
| `EMAIL`                                 | Gmail sender address                                                                                               |
| `PASSWORD`                              | Gmail App Password for the sender                                                                                  |
| `APP_URL`                               | Public backend origin used in verification links                                                                   |
| `FRONTEND_URL`                          | Angular origin for team invitation links; defaults to `http://localhost:4300`, required HTTPS origin in production |
| `OBSERVE_APP_KEY`, `OBSERVE_APP_SECRET` | Existing NestJS Observe credentials                                                                                |

Gmail password authentication requires an [App Password with 2-Step Verification enabled](https://nodemailer.com/guides/using-gmail). SMTP acceptance confirms submission to Gmail, not delivery to the recipient's inbox. The app does not send a test email at startup.

`APP_URL` identifies the backend origin. It defaults to `http://localhost:${PORT}` in development. For deployed environments, configure the externally accessible backend origin, for example `https://api.example.com`. With `NODE_ENV=production`, it is required and must use HTTPS. It must not contain credentials, a path, query parameters, or a fragment. Verification links use this fixed origin rather than trusting the request's Host header. Existing token, AWS, and other `.env` settings remain available for later stories.

Environment variables are checked at startup, with invalid variable names reported without their values. `ConfigModule` loads `.env`; deployed environment variables take precedence. Observe configuration is resolved after configuration loads.

```sh
npm run build
npm run start:prod
```

Developer profile, availability and portfolio APIs are documented in [developer profiles US10–US12](docs/developer-profiles.md), with [accepted limits and skill catalog](docs/profile-preparation.md), [S3 service details](docs/s3-service.md) and [portfolio editing, Client profiles, teams and invitations US13–US20](docs/collaboration-us13-us20.md). The catalog seeds missing skill IDs at startup. The API now has **67 operations**, including health; HTML password-reset assets remain separate.

## Swagger documentation

After starting the backend, open `http://localhost:5000/api/docs` (replace `5000` with your configured `PORT`). The OpenAPI JSON document is available at `/api/docs-json`.

Swagger covers every current API operation, including request schemas, examples, success/error responses, and bearer authentication. To test a protected operation, first verify your email and call Login, then select **Authorize** and paste the returned `accessToken` without adding `Bearer`. Swagger adds that prefix. Refresh tokens go in the Refresh request body; use the newest token returned by each successful refresh. Authorization is kept only for the current Swagger page session.

The documentation uses fictional examples and never includes `.env` credentials. **Try it out** executes an individual real request, so use a test account when sending emails, changing credentials, or confirming permanent deletion.

## Registration API

### `POST /auth/register`

```json
{
  "fullName": "Sara Hassan",
  "email": "sara@example.com",
  "password": "StrongPass9",
  "confirmPassword": "StrongPass9",
  "role": "Developer",
  "acceptTerms": true
}
```

The only accepted roles are `Developer` and `Client`. One role is chosen at registration and is immutable. Team Lead is assigned later through team management.

- Full name is trimmed and must contain 2 to 100 characters.
- Email is trimmed and lowercased. An existing pending or active account is a conflict, regardless of email letter case.
- Password requires at least 8 characters, an uppercase letter, a lowercase letter, and a number. Input is not trimmed. Because bcrypt only processes 72 UTF-8 bytes, longer passwords are rejected with `PASSWORD_TOO_LONG` instead of silently truncated; this is a technical limit in addition to the story's minimum rules.
- Confirmation must match the password exactly and is never stored.
- `acceptTerms` must be the boolean `true`. The acceptance timestamp is stored.
- Unknown request properties are stripped; clients cannot set account status or verification fields.

Successful registration returns **201**:

```json
{
  "code": "REGISTRATION_SUCCESS",
  "message": {
    "en": "Your account was created. A verification link will arrive in your email shortly",
    "ar": "تم إنشاء حسابك. سيصلك رابط تفعيل على بريدك الإلكتروني قريبًا"
  },
  "user": {
    "id": "...",
    "fullName": "Sara Hassan",
    "email": "sara@example.com",
    "role": "Developer",
    "status": "Pending Verification"
  },
  "nextAction": "verify-email"
}
```

Validation errors return **400** with `code: VALIDATION_FAILED` and `errors: [{ field, code, message: { en, ar } }]`. Duplicate emails return **409** with `EMAIL_ALREADY_REGISTERED` and an email field error. MongoDB's unique index handles concurrent registrations with the same email, and the app waits for index readiness before accepting requests. No verification email is sent for invalid or duplicate registrations.

Registration returns as soon as background delivery is accepted. If Gmail later fails, the account **remains Pending Verification** and the failure is logged; request another link through `POST /auth/resend-verification`. A **503** with `VERIFICATION_EMAIL_FAILED` means background dispatch could not accept the request, and the pending account is still retained. Do not retry account creation.

## Email verification API

### `GET /auth/verify-email?token=<token-from-email>`

The email contains a cryptographically random, single-use token with a 24-hour lifetime. Only its SHA-256 digest is stored in MongoDB. Verification atomically matches the digest, pending status, and expiry, activates the account, sets `emailVerifiedAt`, and removes the verification fields. At exactly 24 hours the link is expired. Pending accounts are retained; there is no TTL index that deletes them.

| Result                                                      | HTTP | Response code               | Next action           |
| ----------------------------------------------------------- | ---- | --------------------------- | --------------------- |
| Valid unused link                                           | 200  | `EMAIL_VERIFIED`            | `login`               |
| Expired current link                                        | 410  | `VERIFICATION_LINK_EXPIRED` | `resend-verification` |
| Missing, malformed, unknown, replaced, or already used link | 400  | `VERIFICATION_LINK_INVALID` | None                  |

All responses include English and Arabic messages. The endpoint returns JSON, with caching disabled and `Referrer-Policy: no-referrer`. It does not log users in or return access/refresh tokens. Password hashes and verification tokens are never returned by these APIs. A token replaced by a later resend cannot activate the account.

## Identity endpoints US02 to US09

| Method | Endpoint                             | Body or requirement                                                                                  |
| ------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| POST   | `/auth/resend-verification`          | `{ email }` or `{ verificationToken }` for a current expired link                                    |
| POST   | `/auth/login`                        | `{ email, password }`                                                                                |
| GET    | `/auth/me`                           | Authorization header with access token                                                               |
| POST   | `/auth/refresh`                      | `{ refreshToken }`                                                                                   |
| POST   | `/auth/logout`                       | Optional `{ refreshToken }` and/or access authorization                                              |
| POST   | `/auth/google`                       | `{ idToken }`                                                                                        |
| POST   | `/auth/google/complete-registration` | `{ idToken, role, acceptTerms: true }`                                                               |
| POST   | `/auth/two-factor/verify`            | `{ challengeToken, code? , recoveryCode? }`                                                          |
| POST   | `/auth/forgot-password`              | `{ email }`                                                                                          |
| GET    | `/auth/reset-password?token=...`     | Inspect the link without consuming it                                                                |
| POST   | `/auth/reset-password`               | `{ token, newPassword, confirmNewPassword }`                                                         |
| POST   | `/auth/change-password`              | Access token and `{ currentPassword, newPassword, confirmNewPassword }`                              |
| GET    | `/auth/delete-account/eligibility`   | Access token                                                                                         |
| DELETE | `/auth/account`                      | Access token and `{ confirmDeletion: true, currentPassword?, googleIdToken?, code?, recoveryCode? }` |

### Sessions and existing environment names

The four existing signing variables are `SIGNATURE_USER_TOKEN`, `SIGNATURE_ADMIN_TOKEN`, `REFRESH_SIGNATURE_USER_TOKEN`, and `REFRESH_SIGNATURE_ADMIN_TOKEN`. All four are required. Production requires independent random secrets of at least 32 UTF-8 bytes. Signing keys are domain-separated by variable name, using the first-party Nest `JwtSigner` and `JwtVerifier`. No replacement JWT environment names were introduced.

Access tokens live for 15 minutes. Refresh tokens have a fixed seven-day session lifetime; rotation does not extend it. Refresh JWTs have separate signatures and audiences, and only their SHA-256 digests are persisted. A refresh token is single use: reuse revokes its session. Every authenticated request checks the current MongoDB session and user security version, so logout invalidates access immediately. Other devices remain signed in. `Authorization: Bearer <accessToken>` works; existing `BEARER_USER` and `BEARER_ADMIN` schemes are also recognized for their respective account types.

Pending accounts cannot log in. Suspended accounts can log in with limited permissions and suspension details; their security settings remain available, but deletion is blocked. Admin accounts use separate signing keys and receive `admin-dashboard`; Developer and Client use `user-dashboard`. Account type and privileges are never accepted from signup input. Clients clear local tokens in a `finally` block during logout, including when the server is unreachable. The backend returns JSON and `nextAction`; browser navigation and local storage handling belong to the frontend.

### Email limits and password lifecycle

All account email flows use the first-party `@nestjs/event-emitter`: registration, resend, password recovery (including Google reminders), password-change notifications, and deletion confirmations. HTTP requests wait for database/security work and event acceptance, never for Gmail. `MailEventsService` listens asynchronously, catches failures without logging addresses/tokens/SMTP secrets, bounds in-flight operations, and drains accepted work during graceful shutdown before Nodemailer closes. Gmail still uses the existing `EMAIL` and `PASSWORD`; no new environment names, Redis service or email provider are needed.

These are **in-process events**, not a durable job queue. A forced termination can lose pending mail; users can request a fresh link, and email leases expire after two minutes. There is no automatic delivery retry. Durable delivery across crashes would require a persistent queue/outbox. Resend/reset token promotion and quota commits stay inside the background operation after SMTP acceptance, so SMTP rejection leaves the previous link usable and releases the request reservation.

Responses now use `notificationQueued` (reset/change password) and `confirmationEmailQueued` (account deletion), replacing the former `...Sent` fields. `true` means background dispatch accepted the notification, not that Gmail or the inbox received it. Swagger reflects this contract. The HTML templates in `src/mail/mail-template.ts` provide matching Arabic/English layouts, inline email-safe styles, action buttons, copyable fallback links and plain-text alternatives. No external images, scripts or fonts are loaded.

Forgot-password emails open `${APP_URL}/reset-password?token=...`, an Arabic, responsive web page served by this backend. Users enter and confirm their new password there; the page reads the token automatically, checks it through GET `/auth/reset-password`, and submits it through POST `/auth/reset-password`. Opening the page does not consume the link. Success clears the token from the address bar and asks the user to sign in again in the application. Invalid or expired links show a form to request a fresh email.

Run `npm run start:dev`, then request a new email through POST `/auth/forgot-password` to try the complete flow. Previously issued emails still contain their original destination. `APP_URL` must point to this backend's reachable origin: `http://localhost:5000` works on the same computer; opening email on a phone requires an address reachable from that phone. Production uses an HTTPS public backend URL. No new environment variables are required. The web assets are copied automatically during Nest builds and watched in development. The JSON endpoints remain available for Postman and application clients.

Resend and forgot-password use a 60-second cooldown and a maximum of five accepted requests per email per rolling hour, including unknown/ineligible emails so the neutral response has consistent limits. The initial queued signup verification email starts the resend cooldown without consuming an hourly resend. SMTP failures do not count and leave the previous link intact. Limits and email-send leases are stored in MongoDB and survive process restarts. Remaining cooldown time is returned as `retryAfterSeconds`.

A reset link is single use and valid for one hour. GET inspection does not consume it. A reset ends all sessions, clears the login failure counter, and verifies a pending password account. Password change requires the current password, rejects an unchanged new password, ends other sessions, and preserves the current session. Google-only accounts have no local password and receive a Google-sign-in reminder instead of a reset link. Notification-email failure does not undo a completed security change; the success response reports background dispatch acceptance.

Five wrong passwords within 15 minutes lock the relevant action for 15 minutes after the fifth failure. Login, change-password, and deletion use independent counters; unknown login emails use the same limit. Recovery links and password updates use conditional atomic MongoDB writes.

### Google and second factors

Google requires the existing `WEB_CLIENT_ID`. Obtain a genuine Google Identity Services ID token for that web client and send it as `idToken`; an OAuth access token or arbitrary profile JSON is not accepted. The official Google library verifies signature, issuer, audience, and expiry. A stable Google subject identifies the account. Active manual accounts cannot be auto-linked; a pending manual account can be verified and converted, discarding its old password and pending links. New Google identities receive no session until they choose one role and accept the terms. A Google reauthentication proof used for deletion must match the linked subject and have been issued within five minutes.

When `twoFactorEnabled` is true, sign-in returns a five-minute challenge instead of tokens. Completing it requires a valid TOTP or unused recovery code. The first-party Nest MFA verifier uses encrypted secrets, atomic time-step claims, single-use recovery codes, and independent action locks with a full 15-minute block after five wrong codes. An enabled account with no confirmed authenticator fails closed. The optional new `TOTP_ENCRYPTION_KEY` is a stable 32+ character encryption secret; without it, the development fallback derives an encryption key from `SIGNATURE_USER_TOKEN`. Configure a dedicated stable key before enabling authenticators; changing the fallback signing secret also changes the encryption key. Enrollment, recovery-code management, and disabling MFA are the separate US-72 scope and have no public endpoints here.

### Permanent deletion and future domain integration

Deletion is immediate and permanent, without a grace period. It requires an active regular user, explicit confirmation, and the current password or matching fresh Google proof; enabled MFA is also required. The policy is checked before and after identity confirmation. The account and its email are physically removed, sessions/challenges and MFA data are purged, and a confirmation email is attempted afterward. Email failure cannot restore a deleted account. The deleted email can be registered again.

Developer profiles and portfolio assets now participate in account deletion through `ProfileDeletionAdapter`, revision checks and persisted S3 cleanup jobs. Teams now register deletion blockers and durable cleanup for memberships/invitations/notifications. Projects now register running-project blockers and durable cleanup. Messages, applications, notification devices, moderation records, and other future domains use extension contracts in `AccountDeletionPolicy` through `ACCOUNT_DELETION_ADAPTERS` or `register()`. Those future domains are not simulated. Modules must coordinate writes/deletion so a blocker cannot appear between the final check and cleanup. No GDPR-compliance claim is made.

`SessionEventsService` exposes teardown adapters for future messaging, notification, and push modules. Socket.IO messaging registers immediate session/user teardown; mobile push and device registration remain US57. MongoDB session revocation already prevents subsequent authenticated requests.

### Existing account migration

Startup waits for the unique email index, then backfills only missing `provider`, `accountType`, `authVersion`, and `twoFactorEnabled` fields on legacy US-01 accounts. Existing provider choices and admin privileges are preserved. This makes conditional reset/resend/Google/deletion operations compatible with accounts created before the new fields existed. No plaintext passwords or tokens are migrated or returned.

## Postman and verification

Import `postman/DevSync.postman_collection.json`. Its single `US01-US55 - All APIs` folder contains all 118 JSON APIs with JSON/multipart and authentication variants (162 requests including password reset web assets). Set `test_email`, `test_password`, and a different `new_password` for identity password tests, then send requests individually. The default base URL is `http://localhost:5000`. Login and refresh save returned session tokens; Developer login also saves `developer_id`. Client and invitee logins use separate token variables. Email tokens, Google proof, and MFA codes are supplied manually. Account and portfolio deletion default to unconfirmed.

```sh
npm run build
npm run lint
npm test
npm run test:e2e
```

The unit and HTTP suites cover the identity stories, real JWT signing/rotation, account status, neutral responses, attempt limits, password/session revocation, and encrypted TOTP/recovery behavior. `test/identity-mongo.e2e-spec.ts` additionally runs the actual repositories against an isolated MongoDB Memory Server, covering uniqueness races, migrations, conditional updates, leases, expiry, and atomic token consumption. It prefers the workspace-cached Windows binary and otherwise downloads a pinned binary into `.tmp/mongodb-binaries` on first use. Mongoose 9 aggregation updates explicitly enable `updatePipeline`. Tests do not load `.env`, contact the configured database, send Gmail, or call Google. Live Gmail/Google credential delivery still requires manual testing with configured services.

US21–US28 add removal/leave, immediate leadership transfer, permanent team disbanding, public team profiles, full team portfolio management and Client project posting. Drafts are private and capped at10. Lifetime publication quota is2 and counts Closed/Cancelled projects; direct publication uses a stable UUID requestId for retries. Refer to [the current API guide](docs/team-lifecycle-projects-us21-us28.md) for confirmations, index migration, storage bounds and deferred Applications/Chat integration contracts.

US29–US37 add project editing/closure/Draft deletion, contextual project details, paginated My Projects, scanned private reference files and directory search/filter/sort. See [the current project/search guide](docs/projects-search-us29-us37.md) for API examples, ClamAV Docker setup, private S3 policy and deferred Applications/Chat contracts. Live reference uploads require the scanner and private prefix configuration; `PROJECT_FILES_PRIVATE` defaults false.

US38–US45 add indexed typeahead, saved searches/daily Cairo9AM digests, individual/team applications, withdrawal, private review/history, transactional acceptance/automatic rejection and a stored conversation foundation. See [the current applications/discovery guide](docs/applications-discovery-us38-us45.md). New writes require a MongoDB replica set; `npm run dev:db` starts the persistent local replica and `npm run db:check` verifies it. US46–US55 now implement manual rejection, direct invitations, Socket.IO messaging and a unified notification center. See [the messaging guide](docs/messaging-invitations-us46-us55.md). The separate HTML/CSS/JS frontend lab is `E:\DEVSYNC\FE`, outside this backend repository; run `node server.mjs` there and open http://127.0.0.1:5500.
