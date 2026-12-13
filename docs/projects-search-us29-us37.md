# Projects, reference files and directory search — US29–US37

This guide covers US29–US37. Applications, typeahead, saved searches and the acceptance/conversation foundation are now implemented; see [US38–US45](applications-discovery-us38-us45.md) for current integration/setup. Full Messaging and US46 remain deferred.

The backend now exposes 78 JSON API operations (including Health), plus the three password-reset web assets. Import `postman/DevSync.postman_collection.json`: **one folder, US01–US37, 107 individual requests**. Swagger is at `/api/docs`, JSON at `/api/docs-json`.

Existing MongoDB/Mongoose, Gmail/Nodemailer, S3 and signing variable names are preserved, including `AWS_SECRET_ACCESS_KEY_ID`. Four nonsecret settings were added to `.env` and `.env.example`; existing values were not replaced.

## Project editing and lifecycle

| Method | Route | Behavior |
| --- | --- | --- |
| PUT | `/projects/:id` | Owner Client edits Draft/Open. Full form plus `expectedRevision`. |
| POST | `/projects/:id/close` | Owner permanently closes Open/In Progress. |
| DELETE | `/projects/:id` | Owner permanently deletes a confirmed Draft. |
| GET | `/projects/:id` | Public Open/In Progress/published Closed; Draft owner only. |
| GET | `/projects/me?status=All&page=1` | Owner tabs/counts, 10 per page, newest update first. |

Use the current `project.revision` from GET for editing. A concurrent edit, publication or status change returns409. Drafts require title5–100 only; supplied optional fields are validated. Open projects require description50–3000, 1–10 active unique skill IDs and engagement type. Optional budget/duration are cleared by omitting them from a full edit. Draft publication still merges omitted form fields with the saved Draft.

```json
{
  "title": "Updated project title",
  "description": "We need an application where developers can collaborate and clients can hire individuals or teams.",
  "requiredSkills": ["nestjs", "mongodb"],
  "engagementType": "Either",
  "expectedRevision": 0
}
```

After the first application, engagement type stays locked even if every application is later withdrawn/rejected. Material changes to title, description, skills, budget or duration notify Pending applicants in-app only. Attachment-only changes do not notify them. An edit uses no publication quota.

Close body:

```json
{ "outcome": "Cancelled", "reason": "Optional reason, at most 300 characters", "confirm": true }
```

`Completed` requires In Progress. `Cancelled` allows Open/In Progress. Drafts cannot be closed. A repeated close returns409, preserving the first outcome and notification event. Closed projects cannot be reopened or edited; lifetime publication quota is never refunded. Close reason is included for the owner/hired party only, never in public cards, visitor details or pending-applicant notifications.

Delete Draft body: `{ "confirm": true }`. No password/undo/trash. A deleted Draft returns404 and frees one Draft slot. A published project returns409. Publish/delete races commit only one transition.

`GET /projects/me` supports `All`, `Draft`, `Open`, `In Progress`, `Closed`. Counts are computed over all owned projects before filtering/paging; each row includes owner actions, Pending application count, and hired party for In Progress/Completed projects. Deleted/disbanded hired parties have an unavailable label and no link. The 25-project pagination fixture uses deliberately seeded legacy data; the actual limits remain **10 Drafts and 2 lifetime publications**, with no subscription added.

Project details return contextual `actions` and bilingual `hints`. A Developer needs a complete profile for Apply; matching Individual/Either engagement and no prior matching application. ApplyAsTeam additionally needs a led Active team and Team/Either engagement. A team's existing application is visible to its members. Visitors get login guidance, public Client display name and no file names/application counts. Signed-in viewers get a Client profile path. Owner actions follow status; Report is for signed-in nonowners. Detail pages send `X-Robots-Tag: noindex, nofollow`.

## Reference files: local setup required

The implementation is ready, but live attachment uploads remain disabled until the scanner is running and the S3 prefix is actually private. Docker was not available on PATH in this workspace, so a real ClamAV container was not started here. The tests use an isolated protocol server or explicit scanner double, never a fake production clean result.

1. Install/start Docker Desktop if needed, then run from the repository:

   ```powershell
   docker compose -f compose.clamav.yml up -d
   docker compose -f compose.clamav.yml ps
   docker compose -f compose.clamav.yml logs --tail=50 clamav
   ```

   Wait for the signature database and healthy scanner. The official image runs FreshClam for updates. Plan enough Docker RAM for signature loading/reloading; the official guide recommends 3–4 GiB. See [official Docker setup](https://docs.clamav.net/manual/Installing/Docker.html).

2. Keep the scanner private. The supplied Compose binds **127.0.0.1:3310 only** for the backend running on this PC. If the backend is containerized, connect both services on a private Docker network, set `CLAMAV_HOST=clamav` and remove the host port. ClamD TCP has no authentication/encryption; do not publish3310 to the internet. The client implements [the official INSTREAM protocol](https://docs.clamav.net/manual/Usage/ClamdProtocol.html) with bounded chunks, backpressure, complete replies and an absolute deadline.

3. Deny public/CDN access to the physical S3 prefix **`AWS_APPLICATION/private/projects/*`**. The generic S3 service still serves existing public profile images; making an attachment URL signed does not make an otherwise public bucket/prefix private. `infra/s3-private-project-files.policy.json` is a **template statement**, not an applied bucket policy. Replace bucket/application/backend principal placeholders and merge it with the existing bucket policy, preserving unrelated access rules. Use the actual backend IAM role or IAM user ARN. A CloudFront/OAI path or existing public cache must not bypass the restriction. Never paste AWS credentials into Postman.

4. Verify unsigned S3/CDN GETs for an attachment key return403/404, while the backend IAM principal can read/write/delete it. Only then set `PROJECT_FILES_PRIVATE=true` and restart the backend. This switch is an operator assertion, not an automatic bucket-policy audit. No AWS policy was changed by this implementation.

Settings added, with safe defaults:

```dotenv
CLAMAV_HOST=127.0.0.1
CLAMAV_PORT=3310
CLAMAV_TIMEOUT_MS=30000
PROJECT_FILES_PRIVATE=false
```

Scanner unavailable/error/incomplete/timeout => upload503; detected threat or incomplete security scan => rejection. Existing projects continue working without ClamAV. Final uploads never bypass scanning. The supplied config rejects encrypted/oversized/unscannable content rather than treating it as clean. Antivirus detects known threats; it cannot guarantee every file is harmless.

File limits: **5 per project, 10 MiB each, nonempty**, PDF/DOCX/XLSX/PPTX/TXT/PNG/JPG(JPEG). Executables/general ZIP files are rejected. Office files are ZIP containers internally: `yauzl` validates their actual directory/entries, bounded expanded sizes, duplicate/encrypted entries and Office structure, rather than accepting an arbitrary ZIP renamed.docx. Macro/ActiveX/embedded-object packages are refused. Images are decoded, text must be UTF8, PDF has its header/trailer checked, and **the original bytes are scanned** before upload. No file is extracted to disk by the backend.

| Method | Route | Use |
| --- | --- | --- |
| POST | `/projects/files/validate` | Authenticated Client; multipart `files`, per-file validation results, no S3 storage. |
| POST | `/projects/drafts` | JSON or multipart fields + optional `files`. |
| POST | `/projects/publish` | JSON or multipart fields + optional `files`; existing confirm/requestId rules. |
| POST | `/projects/:id/publish` | JSON or multipart + optional files/retainedFileIds. |
| PUT | `/projects/:id` | JSON or multipart + optional files/retainedFileIds. |
| GET | `/projects/:id/files/:fileId` | Authenticated streaming download, no redirect/presigned URL. |

In Postman use Body→form-data. Enable the disabled `files` row and select files; do not manually set multipart Content-Type. Encode `requiredSkills`, `budget` and `retainedFileIds` as JSON strings. Scalars such as `expectedRevision` and `confirm` may be form strings.

On selection, the frontend can call `/files/validate`, display each accepted/rejected result, and keep accepted local File objects. Validation stores nothing and returns no upload token. Final SaveDraft/SaveChanges/Publish sends those files again and scans again. Cancelling the form needs no server cleanup. Failed final save preserves committed project data; already uploaded new objects are cleaned through durable retry.

Owner GET returns opaque `files[].id`. Omit `retainedFileIds` to keep every current file; send `[]` to remove them all, or an array of IDs to retain a subset. IDs belonging to another project or already removed are rejected. Retained+new cannot exceed5. In Progress/Closed files are immutable and remain downloadable while present.

Downloads require a bearer token on every request, use `Content-Disposition: attachment` with the original filename, and send `private, no-store`/`nosniff`. Any signed-in user can download a published reference; Draft downloads require ownership. Anonymous requests401, foreign private files404. A frontend should fetch with its Authorization header and download the returned Blob; an ordinary unauthenticated anchor will not add a bearer token.

Removed files/Draft files and deleted Client account files use cleanup tasks committed atomically with the project mutation. A separate pre-upload journal records server-generated keys before S3 writes and sweeps abandoned uploads after one hour, including interrupted/lost S3 responses. Reference checks protect files attached by a successful write whose acknowledgment was lost. Physical cleanup retries while the logical removal takes effect immediately.

## Search, filters and sort

`GET /search/options` returns active skills/countries, experience labels, availability, sizes, currencies, durations and type-specific sorts. `GET /search` is public:

```text
/search?type=Developers&keyword=backend%20nestjs&skills=nestjs,mongodb&skillsMode=all&sort=most-experienced&page=1
/search?type=Teams&teamSize=2-3&sort=largest-teams&page=1
/search?type=Projects&engagementType=Individual&budgetMin=100&budgetMax=1000&currency=USD&publishedWithin=7d&sort=newest&page=1
```

Empty keyword browses; otherwise trimmed2–100 characters. Every word must match some searchable field, using literal substrings. English is case-insensitive; Arabic marks/tatweel, Alef/Ya forms, Ta Marbuta/Ha and Arabic/Persian digits are normalized. No fuzzy matching, stemming, synonyms or translation. Skill IDs and human labels are searchable, including `csharp`/`C#` and `nodejs`/`Node.js`.

Eligibility is read from current canonical records: Active complete regular Developers (including Not Available/recommendation opt-outs), live Active Teams, Open projects only. Cards are explicit safe DTOs, with no emails, security fields, application counts or storage keys. Team skills are the current eligible member union, not a stale recommendation cache.

AND across filter categories; skills choose `any` (default) or `all`. Multi-select availability/durations use OR within the category. Comma-separated arrays accept at most10 distinct IDs/values. Inapplicable nondefault filters and invalid skill IDs return localized field400s; omit unused optional query parameters.

| Type | Filters | Sort values |
| --- | --- | --- |
| Developers | skills/mode, experience `Any/0/1-2/3-4/5-10/>10`, availability, ISO country, verifiedOnly | `best-match`, `most-experienced`, `newest-members`, `available-first` |
| Teams | skills/mode, size `Any/2-3/4-6/7-10` | `best-match`, `largest-teams`, `newest-teams` |
| Projects | skills/mode, Individual/Team (Either matches both), budgetMin/budgetMax/currency, durations, publishedWithin `Any/24h/7d/30d` | `best-match`, `newest`, `oldest` |

Experience is an integer, so the approved disjoint labels avoid overlapping3/5 boundaries. `verifiedOnly` is Admin Developer verification, not email verification. A project's entire budget interval must fit inside the selected bounds and currency; one-sided filter bounds are allowed, but creating a project budget still requires both min/max. No conversion or budget sorting.

Ranking: primary explicit sort, then relevance (name/title10, skill6, description/headline/about2 per matching word), newest public update, then stableID. Default best-match with an empty keyword uses newest public update. Newest Members uses account creation; project newest/oldest uses publication date. Available first orders Available→Busy→Not Available. Unknown sort defaults best-match. The entire matching set is ranked **before** fixed10-item pagination.

`stateUrl` round-trips keyword/type/filters/sort/page. Frontend behavior: keep keyword when changing type, clear filters and reset sort/page; Apply/clear/remove filters resets page1; changing sort resets page1. A shared URL with page2 remains page2. Deterministic ties do not promise a snapshot if data changes between requests.

The initial engine uses canonical MongoDB cursors and persisted normalized content fields for new profile/team/project saves, with normalization on read for legacy records. Normalization/scoring is shared for future Typeahead/Chat. It scans eligible records and holds matching cards for global ranking; there is no Elasticsearch/Atlas/Redis dependency or latency claim. Revisit indexed candidates/top-k or a dedicated engine when measured dataset size/traffic warrants it. Legacy `GET /projects?search=...` remains its older title-only listing contract; new directory clients should use `/search?type=Projects`.

## Events, notifications and later domains

`GET /notifications/projects`, `PUT /notifications/projects/:id/read`, and GET/PUT `/me/preferences/projects` provide private durable notifications and the independent `projectUpdateEmails` preference (defaulttrue). In-app notifications cannot be disabled. Only hired-party closure notices send branded bilingual email; Pending applicants get in-app notices only. HTTP mutation responses do not wait for Gmail.

Project edit/close events commit in the same owner-aggregate write. The background worker archives them before acknowledgment, uses per-adapter leases and delivery receipts, and retries failures. SMTP is at least once: a crash after provider acceptance and before receipt persistence can duplicate an email. In-app notifications deduplicate by event+recipient. Team running-project references are released on close with durable retry; canonical project Closed status releases current account deletion blockers immediately.

`ProjectIntegrationService.register()` is the contract for future Applications/Chat adapters. `applications()` supplies ever-applied state, Pending count/recipients and viewer-specific application state. Until those modules exist, actual counts are0 and there are no invented applications. Future first-application/assignment writes must use the same ProjectCatalog/project revision fence, record `firstApplicationAt`, and preserve the engagement lock after withdrawal. Acceptance must also coordinate User/Team fences and canonical assigned Developer/Team IDs.

Consumers must deduplicate eventID, respect revision/current state, turn Pending applications into ProjectClosed, expire direct invitations, make chat read-only and release their actual concurrency counters. Those domains/endpoints were not silently implemented in this batch. Reviews/disputes remain their separate future stories.

## Verification

Run `npm run build`, `npm run lint`, `npm test`, `npm run test:e2e`. Tests use isolated MongoDB, actual HTTP/JWT, in-memory S3 and fake SMTP. ClamAV protocol tests use a local TCP peer for exact byte framing, FOUND/error/incomplete replies and deadlines; file tests use real ZIP/image fixtures. No test loads live `.env`, sends Gmail, contacts AWS or uses the configured application database. A live Docker+private-S3 acceptance test remains necessary after the operator setup above.
