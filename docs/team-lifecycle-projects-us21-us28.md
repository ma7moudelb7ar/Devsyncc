# Team lifecycle and project posting US21 to US28

This is the US21–US28 implementation guide. Project editing/closure, In Progress public visibility, references and directory search are now implemented; see [US29–US37](projects-search-us29-us37.md) for the current project API contracts. Applications/Chat remain deferred.

Implements the approved US21–US28 backend scope, including the approved extension to edit/delete team portfolio items. Swagger is at `/api/docs`; OpenAPI JSON at `/api/docs-json`. There are **67 API operations including health**, plus three password-reset web routes. `postman/DevSync.postman_collection.json` remains the only collection, with one `US01-US28 - All APIs` folder and **83 requests** including role and multipart variants. Existing environment names, credentials and Postman variable values are preserved. No additional environment settings or packages are required.

## Team membership and leadership

| Method    | Route                               | Purpose                                                                  |
| --------- | ----------------------------------- | ------------------------------------------------------------------------ |
| GET       | `/teams/:id/management/eligibility` | Member-only action flags, transfer candidates and disband blockers       |
| DELETE    | `/teams/:id/members/:memberId`      | US21 remove another member; `{ "confirm": true }`                        |
| POST      | `/teams/:id/leave`                  | US22 non-Lead member leaves; `{ "confirm": true }`                       |
| POST      | `/teams/:id/leadership`             | US25 transfer; `{ "confirm": true, "memberId": "..." }`                  |
| DELETE    | `/teams/:id`                        | US26 disband; `{ "confirm": true, "teamName": "Current Team Name" }`     |
| GET / PUT | `/me/preferences/team-membership`   | Independent membership email switch; `{ "teamMembershipEmails": false }` |

Management requires an active regular Developer. Remove/transfer/disband require the current Lead; a Lead cannot remove themselves or leave before transferring/disbanding. All decisions are rechecked against current membership/revision before writing. Remove and leave immediately recompute skills and mark the team Inactive below two members. Reinvitation after departure/removal has no cooldown; the seven-day declined-invitation rule still applies to actual declines.

Transfer is immediate without recipient acceptance. Target must be another active member leading fewer than three live teams. Previous Lead remains a Member, keeps their account's Developer role and can then leave. Pending invitations remain valid and are managed by the new Lead, even if the previous Lead subsequently deletes their account. Responses notify the current Lead.

Removal notifies the removed member in-app and by email, and remaining members in-app. Voluntary departure notifies remaining members in-app only. Transfer notifies the new Lead in-app/by email and other members in-app. Disband notifies every member in-app/by email. `teamMembershipEmails` defaults true and is separate from `teamInvitationEmails`. In-app notifications are always enabled. The existing `/notifications/team-invitations` list/read routes remain compatible and now also return membership event kinds and bilingual `message` fields.

## Public team profile and portfolio

| Method             | Route                                  | Purpose                                                 |
| ------------------ | -------------------------------------- | ------------------------------------------------------- |
| GET                | `/teams/:id/profile`                   | US23 public profile with optional viewer authentication |
| GET                | `/teams/:id/profile/portfolio/:itemId` | Public portfolio details                                |
| GET / POST         | `/teams/:id/portfolio`                 | Lead list/add item                                      |
| GET / PUT / DELETE | `/teams/:id/portfolio/:itemId`         | Lead read/edit/delete item                              |

An Inactive team remains public with its badge. Public responses explicitly include safe fields: logo/default-logo flag, name, status, member count, about when present, live skills, active member names/photos/headlines, Lead marker, stable links and portfolio. Suspended/deleted member profiles are omitted. Emails, invitation history, internal events, storage keys and recommendation preferences are excluded. Empty portfolio includes bilingual copy. Public responses use `noindex, nofollow` as previously approved.

An active Client sees Invite to Project only for an Active team and Report as a non-member. Current Lead sees management actions, another member sees Leave, other active users see Report, visitors see the login hint. These flags prepare later project-invitation/report workflows; they do not create those unrelated routes.

Only the Lead manages team items; Inactive teams may add them. Limits match personal items: title 1–100, description <=1000, 1–10 unique active skill IDs from `/skills`, optional HTTP(S) links, <=5 JPEG/PNG/WebP images <=2 MiB each. Uploads are decoded/re-encoded as WebP. First image is cover. Team maximum20 is atomic. Team items are independent from personal portfolios.

Edits are last-save-wins, retain creation date/list position and use the same opaque `retainedImageIds`/optional `imageOrder` contract as personal items. Arrays in multipart are JSON strings. Omitted retained IDs are removed; new files use `new:0`, `new:1` order references. Deleted items/removed images cannot be resurrected by stale saves. Deletion requires `{ "confirmDeletion": true }`, frees capacity and schedules image cleanup after commit. Lead and account permissions are rechecked after uploads.

## Disbanding and durable processing

Disbanding is permanent in product behavior, confirmed with the current team name, case-insensitive. A running project or suspended Lead blocks it. The successful single-document update sets `live=false`, clears memberships/skills/portfolio/logo, expires Pending invitations, and stores notification, cleanup and integration work before hiding the team. No public link or management route can reopen the team. Former Lead's leadership slot and normalized name become reusable immediately.

A private tombstone retains the identifiers/history/work needed for reliable delivery. Closed project detail can show `Disbanded Team` with no link. Physical image removal is retried; `cleanupPending` means background work remains. Cleanup checks live references before deleting to protect a committed upload whose database acknowledgement was lost. Stable cleanup task IDs avoid duplicate queue entries. Downloaded or previously cached copies cannot be revoked by deleting their source.

Startup builds partial unique indexes for live team names and `(leaderId, leadSlot)`, backfills the missing legacy `live` field, and then drops only the two known legacy unconditional unique indexes. It preserves existing teams and their membership. This permits multiple tombstones without reserving names/leadership slots.

Membership changes and their notification events commit in the same Team-document update. The worker resumes persisted events on startup and every30 seconds; SMTP is dispatched through the existing event-based Nodemailer service and never awaited by the HTTP request. In-app IDs deduplicate notifications. SMTP remains at-least-once when an acknowledgement is lost. Durable domain events are archived upsert-before-pull and track acknowledgement per registered adapter name. A failing integration adapter does not stop team email delivery.

## Projects and publication

| Method | Route                                       | Purpose                                                            |
| ------ | ------------------------------------------- | ------------------------------------------------------------------ |
| GET    | `/projects/me`                              | Own projects, draft capacity and publication quota                 |
| POST   | `/projects/drafts`                          | US27 create private draft                                          |
| GET    | `/projects/:id`                             | Own Draft or public published project detail                       |
| GET    | `/projects/:id/publish-eligibility`         | Validate saved draft and preview confirmation/quota                |
| POST   | `/projects/:id/publish`                     | US28 complete/publish existing draft                               |
| POST   | `/projects/publish`                         | US28 create/publish directly                                       |
| GET    | `/projects?search=platform&page=1&limit=20` | Public Open projects, title search, stable newest-first pagination |

An active regular Client can create projects without completing optional Client profile fields. Only title5–100 is required for Draft. Supplied fields are validated: description <=3000, <=10 unique active catalog skills, engagement type `Individual`, `Team` or `Either`, optional positive budget `{min,max,currency}` with both amounts and `max>=min`, currency USD/EGP, optional duration from the four documented values. Budgets are informational; no payment processing exists here.

Publication requires title5–100, description50–3000, 1–10 skills and engagement type. It needs `confirm=true`. The owner aggregate atomically stores project changes, publication count and revision in one MongoDB document. This [single-document atomic design](https://www.mongodb.com/docs/manual/core/write-operations-atomicity/) works on standalone MongoDB; it does not require enabling multi-document transactions or adding infrastructure.

Per Client the aggregate holds <=10 Drafts and <=2 lifetime published projects. Drafts consume no free posting. Closed/Cancelled publications still count and never refund quota. Third publication is blocked pending subscriptions. Ten Drafts prevent saving another Draft but do not prevent direct publication if quota remains. Each owner aggregate is therefore bounded at12 projects under the approved v1 limits. A later subscription feature must explicitly evolve this bounded storage model and limits together.

Publish existing draft:

```json
{
  "confirm": true,
  "expectedRevision": 0
}
```

Use current `project.revision` from GET, or `expectedRevision` from eligibility. Send optional new project fields in the same body to complete a title-only Draft before publishing. Omitted fields retain saved values. Stale confirmation returns409. Duplicate publication returns409 and consumes one posting only. A failed persistence operation leaves the Draft and quota unchanged.

Direct publication sends the required project fields plus `confirm=true` and a UUID `requestId`. Generate it once per new form submission and keep it for retries/double clicks. A duplicate ID within the same Client aggregate returns409 rather than creating a second project. Postman generates `publish_request_id` only when empty; clear it manually for a genuinely new project form. Direct publication creates no intermediate Draft or draft-capacity usage.

Drafts are owner-only; another Client, a Developer or a visitor receives the same unavailable404. Public lists contain only Open projects. Published Closed history can still be read by stable ID. Public Client data is canonical displayName, not email or profile details. Private participant IDs, posting counters, request IDs and internal catalog fields are never returned publicly.

## Current scope and later integrations

`TeamIntegrationService.register()` accepts named idempotent adapters for `member-departed`, `leadership-transferred` and `team-disbanded`. Events are durable even before the Applications/Chat modules exist. Future adapters must authorize from live membership/assignment state, apply causal/version checks and deduplicate by event ID. Enqueuing an event is not a claim that those future subsystems have been implemented.

The Projects adapter supports the future assignment fields `assignedTeamId`, `activeParticipantIds` and `historicalParticipantIds`. Departure removes current participation while preserving historical participation and the In Progress state. Historical/current participation blocks account deletion until Closed; client ownership of an In Progress project also blocks deletion. Running projects block team disbanding. Future application acceptance must coordinate assignment with the live Team revision/`runningProjectIds` and User operation fences before granting project access, so disband/deletion cannot race an assignment.

Application withdrawal/participant-count rules, direct project invitations, chat access/history, chat read-only events, freeing the actual concurrent-project counter and notifying the Client about staffing changes require their later domain implementations. They must consume the durable events; no fake Applications/Chat models or endpoints are supplied. The former-member chat read-access duration after disband remains deferred to the Chat story, as approved. Leadership transfer leaves projects unchanged.

Client account deletion removes private Drafts, closes Open projects, keeps anonymous closed history and leaves lifetime publication counts intact. Project cleanup jobs are recorded before final User deletion and retried after crashes. Team and project operations share the User revision/lease fence used by account deletion; short database operations occur under the lease, with S3 uploads prepared first.

## Verification

The extended isolated HTTP suite covers current Lead/membership checks, cancellation/confirmation rules, removal/leave/transfer, leadership-cap races, transfer followed by former-Lead deletion, public privacy/viewer actions, portfolio limits/cleanup, legacy index migration, accept-versus-disband races, outbox retry, private Drafts, field limits, publication failures/double-click IDs, simultaneous final-quota publication, running-project blockers, historical participation and closed Team labels. In Progress/Closed assignment data in these tests is seeded directly to verify future integration contracts; no assignment/close API is implied.

Tests use MongoDB Memory Server, real JWT/HTTP, fake mail and in-memory S3. They do not read `.env`, send Gmail or contact the configured MongoDB/AWS services. Test confirmations and data changes manually with disposable accounts before using production data.
