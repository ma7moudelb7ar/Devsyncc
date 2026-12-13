# Developer profiles US10 to US12

The backend implements developer profile creation/editing, immediate availability updates and portfolio addition. UI forms, banners, dropdown rollback and navigation belong to the frontend. Public JSON is available now; the separate public-profile page, portfolio edit/delete, teams, project applications, search UI and AI ranking are not implemented here.

## API routes

| Method | Route                         | Purpose                                                                            |
| ------ | ----------------------------- | ---------------------------------------------------------------------------------- |
| GET    | `/skills?search=Nest`         | Public active skill catalog, optional escaped substring search up to 80 characters |
| GET    | `/countries`                  | Public ISO two-letter codes with English and Arabic names                          |
| GET    | `/developers/me/profile`      | Own profile or completion prompt and defaults                                      |
| PUT    | `/developers/me/profile`      | Create/edit the complete profile, JSON or multipart                                |
| PATCH  | `/developers/me/availability` | Persist `Available`, `Busy` or `Not Available` immediately                         |
| GET    | `/developers/me/portfolio`    | Newest-first items, count, limit=20 and `canAdd`                                   |
| POST   | `/developers/me/portfolio`    | Add an item, JSON or multipart; returns 201                                        |
| GET    | `/developers/:id/profile`     | Safe public profile and portfolio JSON                                             |

All `/developers/me/*` routes require a current access token and an **active regular Developer** account. Clients, Admin accounts and suspended developers get 403 with `nextAction=user-dashboard`. User/owner IDs, roles, completion flags, image URLs/keys and security data cannot be set through request bodies. Writes re-check role/status in their MongoDB predicates. Public reads return 404 for missing/inactive/non-developer profiles, with no account email, password, tokens, storage keys or recommendation settings.

## Shared catalog and countries

The 67 stable skill IDs from `src/skills/initial-skills.ts` are seeded automatically by idempotent upserts when `SkillsModule` starts. `$setOnInsert` preserves later edits/deactivation; there is no Admin catalog-management API in these stories. Profile `skills` and portfolio `technologies` use the same active IDs, with no duplicates or free text. Country values must be uppercase two-letter codes returned by `/countries`; names use Node's bundled ICU/CLDR data.

## Profile lifecycle

```json
{
  "fullName": "Sara Hassan",
  "headline": "Backend Developer",
  "skills": ["nestjs", "mongodb"],
  "yearsOfExperience": 0,
  "about": "Developer biography",
  "country": "EG",
  "links": ["https://github.com/example"],
  "appearInRecommendations": true
}
```

Full name (1–100 trimmed characters), headline (1–80), 1–20 skills and whole-number experience (0–50) are mandatory. Optional about is at most 1000 characters, links at most three HTTP(S) URLs (2048 characters each, no embedded credentials), country and photo optional. Zero experience is valid. Invalid required fields reject the whole save; there are no drafts. Full name is the account's canonical name and changes atomically with profile fields. Registration keeps its existing minimum-name validation.

The initial PUT returns 200 `PROFILE_CREATED`; later PUTs return `PROFILE_UPDATED`. PUT is a full field save: omitting about/country/links clears them. Omitting photo retains it. `removePhoto=true` removes it, and cannot be combined with a new photo. Omitting `appearInRecommendations` retains the previous setting, defaulting to true on creation. Availability defaults to Available only on creation; editing fields never resets availability or portfolio items. Optimistic revisions prevent an older in-flight save from overwriting newer profile/availability/portfolio changes; a conflict returns 409 `PROFILE_CHANGED` and discards its newly uploaded photo.

Before creation, GET returns `profile=null`, `isComplete=false`, account-name defaults, missing fields, a bilingual completion banner and `nextAction=create-profile`. Login (including Google and completed MFA) and `/auth/me` add `profileComplete` and `requiresProfileCompletion` for regular Developers. While incomplete they also include `profilePrompt` and `profilePath=/developers/me/profile`. The frontend checks these flags to show its banner on each page and navigate to its own profile form; `profilePath` is an API path, not an HTML page. Future applications/team modules must enforce profile completion before accepting applications or joins.

## Availability and recommendations

PATCH requires an existing saved profile and body `{"availability":"Busy"}`. No separate Save request, expiry, automatic project-count transition or available-from date exists. If persistence fails, the previous value remains stored and the API returns `AVAILABILITY_SAVE_FAILED`; the frontend restores its dropdown from the prior value.

`ProfilesService.recommendationCandidates(ids)` re-reads live flags when opening previously cached/ranked IDs. It excludes recommendation opt-outs and Not Available developers, while retaining Busy developers. `searchCandidates(ids, availability?)` permits opt-outs and Not Available developers when no availability filter is supplied. Neither setting changes account permissions, prevents portfolio editing or blocks login. No search/AI endpoints or ranking engine are introduced by these helpers.

`ProfileEventsService.registerTeamSkills(adapter)` connects profile changes to the implemented Teams module. Its adapter recomputes teams containing the changed member from current member data; a skill-set change invokes it, while a name/headline-only change does not. Adapter failure cannot undo a committed profile; it returns `teamSkillsRefreshPending=true` and emits a sanitized diagnostic. The team worker also repairs aggregates after interrupted delivery.

## Images and multipart

For PUT, use file field `photo`. For POST portfolio, use repeated file field `images`, at most five. Each input file must be JPEG/PNG/WebP up to **2 MiB**. Multer buffers within per-file/count/field limits. Before S3 writes, all supplied images are checked by signature and MIME, fully decoded and re-encoded using Sharp to static WebP, removing metadata and appended data. Static images are supported, with a 40-million-pixel decoder limit. Rejected images keep the old saved photo and no partial portfolio item is created. This image-processing policy is not a general antivirus scanner.

Multipart arrays (`skills`, `links`, `technologies`) are JSON strings, for example `["nestjs","mongodb"]`. Experience can be text `0`; booleans must be `true` or `false`. Do not set a multipart `Content-Type` manually in Postman; it generates the boundary. Text-only requests also work as application/json.

Opening/cancelling the UI form sends no upload: uploads occur only in the final save/add request. The frontend keeps entered fields/valid selected files after validation or save failure, drops a rejected selection and prevents a sixth image from being added. The API validates again and rejects an invalid batch atomically. Cancelling a form before submitting creates neither data nor S3 files.

## Portfolio and concurrency

```json
{
  "title": "Example project",
  "technologies": ["nestjs", "mongodb"],
  "description": "An example project",
  "projectLink": "https://example.com",
  "sourceCodeLink": "https://github.com/example/project"
}
```

Title (1–100) and 1–10 unique active technologies are required; description is optional up to 1000 characters, and both links are optional HTTP(S) URLs. Empty optional fields are omitted from public responses. Items have server-generated UUIDs and timestamps. Selection order is preserved for images; `cover` is the first image. New items are pushed to array position zero.

The profile and bounded portfolio array are embedded in the existing user document. One conditional MongoDB write enforces profile existence, current account permissions and `array length < 20`, then pushes the complete item and increments `profileRevision`. Concurrent requests cannot exceed 20. No multi-document transactions/replica-set configuration are needed. Failed writes never commit partial items; uploaded assets are cleaned up. Profile edits, availability and portfolio changes increment a revision independently of `authVersion`, so normal profile editing does not sign users out.

## Asset cleanup and account deletion

Only server-generated relative S3 keys are persisted; public URLs are computed from current S3 configuration and never used as authorization. Old/rejected uploads are removed after the relevant database decision. Cleanup re-reads the owner's current references before deleting, so a committed image is retained if a database acknowledgement was lost. `ProfileAssetCleanup` records pending keys in MongoDB, processes deletion immediately where possible, and retries pending jobs every 30 seconds with backoff (one minute up to one hour). Claims use a two-minute lease and S3 deletion is idempotent. Successful cleanup removes its job. No AWS/SMTP secrets are recorded in jobs or logs.

Account deletion captures current profile asset keys, then compares both auth and profile revisions in the final conditional user deletion. A concurrent profile edit causes 409 before any referenced asset is removed. Successful deletion removes the embedded profile/portfolio with the account and then schedules/removes the captured S3 files. `cleanupPending=true` reports cleanup that did not complete; normally a persistent job will retry it. If MongoDB and S3 both fail during cleanup submission, the service attempts a direct fallback, logs a sanitized operational error and reports pending cleanup; reconciliation is required for this dual failure or ambiguous remote writes. S3/MongoDB are not a single distributed transaction.

## Manual testing

Start with `npm run start:dev`, then open `/api/docs`. Import `postman/DevSync.postman_collection.json`; its single `US01-US28 - All APIs` folder contains identity, profiles, teams and invitations. Use the Login request with a verified Developer account to populate tokens and `developer_id`. Send individual requests; profile writes and uploads are real only when you click Send. Test profiles before permanently deleting their test accounts. File rows default to disabled until selected.

`test/profiles.e2e-spec.ts` uses isolated MongoDB Memory Server, real JWT/session checks, real multipart validation and Sharp image decoding, and in-memory S3. It verifies field boundaries, privacy/permissions, defaults, cleanup/failures, cached recommendation filtering, concurrent limits, revision conflicts, deletion coordination and durable asset retry. Tests never read the real `.env`, send Gmail or contact AWS.

# Updates through US20

Portfolio editing/deletion, Client profiles, public viewer actions and the Teams integration are implemented. See [US13–US20](collaboration-us13-us20.md) for current routes and contracts. New image uploads use `Cache-Control: no-store` so replaced/deleted user images are not retained in new shared caches.
