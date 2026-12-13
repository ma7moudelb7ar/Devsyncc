> Current status: US46–US55 add manual rejection, direct invitations and full messaging. See [the current messaging guide](messaging-invitations-us46-us55.md). The foundation/deferred notes below describe the earlier batch. Activity delivery now polls every second.

# Discovery and applications — US38–US45

The backend now has **97 JSON API operations including Health**, plus the three password-reset web assets. Swagger: `/api/docs`; JSON: `/api/docs-json`. The single `postman/DevSync.postman_collection.json` contains **one folder, US01–US45, 131 individual requests**. US46 manual rejection and full Messaging are separate stories.

## Local MongoDB is now a replica set

The previous local database was Standalone. Application and saved-search mutations now use Mongoose transactions, which require a replica set or sharded deployment. The local data was copied into a persistent single-node development replica at **127.0.0.1:27018**, with BSON document verification, and `DB_URI` was updated. The original database was not modified or deleted. All other existing configuration values and names, including Gmail/S3/signing secrets, were preserved.

Runtime database files and the original environment backup are in **`.local/dev-mongo-rs/`**, ignored by Git. This is persistent database data, separate from `.tmp` caches. The development helper uses a real `mongod` with WiredTiger; it does not discard its files on stop.

```powershell
# Check the currently configured database without printing its URI/credentials:
npm run db:check

# On subsequent PC restarts, keep this running in another terminal:
npm run dev:db

# In the backend terminal:
npm run start:dev

# Graceful local database stop, preserving files:
npm run dev:db:stop
```

The helper is already running in the current session. After restarting Windows, start it before the backend. `db:check` should report `transactionsSupported: true`. The helper binds loopback only and is for local development; production should use a properly managed authenticated replica set. It requires development dependencies and a cached/downloadable MongoDB binary.

For a fresh workstation with an existing local Standalone database, `npm run db:migrate:local` performs the initial copy and activates `DB_URI`. Stop the backend first. It refuses an active backend port, an occupied replica port, a nonlocal source, a nonempty destination, concurrent source changes, or concurrent `.env` edits. It copies collection options/indexes and verifies BSON content. It never deletes the source. Do not rerun initial migration against the already migrated database; use `dev:db` for normal startup. The original settings backup is `.local/dev-mongo-rs/original.env`.

Unsupported Standalone deployments fail application/saved-search writes with a sanitized503 `APPLICATION_TRANSACTIONS_REQUIRED`; existing unrelated routes are not disabled. See [MongoDB transaction requirements](https://www.mongodb.com/docs/manual/core/transactions-production-consideration/) and [Mongoose transactions](https://mongoosejs.com/docs/transactions.html).

## US38 — Typeahead

```text
GET /search/suggestions?keyword=ahm
```

Public, trimmed2–100 characters. Up to3 entries in each of `groups.Developers`, `groups.Teams`, `groups.Projects`. Developer entries have name/headline/photo/path; Team entries name/logo/path; Project entries title/path. Empty groups may be hidden by the frontend; an empty response includes the bilingual no-suggestions message. `seeAll` contains full-search URLs for each type.

Matching uses the same Arabic/case/digit normalization as `/search`, but **name/title word-start phrase prefixes only**. It does not suggest skills, headlines, past searches or fuzzy matches. All three groups are returned regardless of selected tab. Active complete regular Developers, live Active Teams and Open projects only; recommendation opt-outs/Not Available remain eligible. Indexed materialized prefixes avoid rerunning the full directory scan per keystroke. Startup backfills missing prefixes without changing public recency; normal profile/team/project writes update them.

`@nestjs/throttler` uses Mongo-backed shared counters, hashed tracker keys and TTL cleanup:120 requests/fixed minute and10/fixed second per IP.429 is bilingual. Configure trusted reverse proxies explicitly if deployed behind one; untrusted forwarding headers are not accepted as client identity. This controls this endpoint, not a claim that the entire public directory cannot be enumerated.

Frontend contract: wait300ms after typing, send no request below2 characters, cancel/ignore stale responses, keyboard/pointer navigation, Escape/outside/clear closes the dropdown. Enter without selection uses the selected full-search tab. Failures/timeouts close suggestions silently while full search remains usable. This repository provides the backend; no search-box UI was added.

## US39 — Saved searches and daily alerts

| Method | Route | Behavior |
| --- | --- | --- |
| POST | `/saved-searches` | Save name/query/alerts. |
| GET | `/saved-searches` | Owner list/count/limit/open paths. |
| GET | `/saved-searches/:id/open` | Current results with saved state. |
| PATCH | `/saved-searches/:id/alerts` | Immediate on/off; re-enable resets baseline. |
| DELETE | `/saved-searches/:id` | Confirmed deletion and delivery cancellation. |

```json
{
  "name": "Backend daily search",
  "query": {
    "type": "Developers",
    "keyword": "backend",
    "skills": ["nestjs", "mongodb"],
    "skillsMode": "all",
    "sort": "most-experienced"
  },
  "alerts": true
}
```

Active regular registered Users may save at most10 searches. Name2–60, trimmed and required. Type/keyword/filters/resolved sort are stored; page resets1. A canonical fingerprint normalizes keyword case/Arabic and unordered filter arrays, so another name/page/alerts value cannot bypass duplicate prevention. Different sorts remain distinct searches, as specified. Opening evaluates current data; no rename/edit-query endpoint is included.

Alerts default on. Daily time is **09:00 `Africa/Cairo`**, configurable without renaming existing variables:

```dotenv
SAVED_SEARCH_ALERT_TIME=09:00
SAVED_SEARCH_ALERT_TIMEZONE=Africa/Cairo
```

The Nest scheduler checks once/minute, using the configured IANA timezone including DST. A startup after the scheduled time catches up that day's eligible searches. Searches saved/re-enabled after today's scheduled time start with the next daily run. A persisted per-search/day marker and transaction prevent multiple workers from creating duplicate digests. A no-results check sends nothing.

Current matching IDs at save/re-enable form a baseline. Newly matching older records count too: e.g. an existing Developer adds NestJS. Observations are separate indexed records, not an unbounded ID array embedded in the saved-search document. Already notified IDs do not repeat. Only currently eligible matching results at evaluation time count; fleeting changes between daily checks are not a change-feed history.

One bilingual in-app notification with the new count and saved-search link is created per digest, plus branded email unless `savedSearchEmails=false`. Email includes an actual frontend link/button. Turning alerts off cancels queued old-generation delivery; enabling creates a fresh baseline with no off-period backlog. Deleting a search removes observations and cancels pending deliveries. Deleting the account removes its saved searches, observations and notifications.

## US40–US41 — Submission and eligibility

| Method | Route | Actor |
| --- | --- | --- |
| GET | `/projects/:id/application-eligibility` | Developer; form/counter/member availability. |
| POST | `/projects/:id/applications/individual` | Individual Developer. |
| POST | `/projects/:id/applications/team` | Current Team Lead. |

Individual example:

```json
{
  "coverMessage": "I can build this project using NestJS and MongoDB.",
  "proposedBudget": { "amount": 300, "currency": "USD" },
  "estimatedDuration": "1 to 3 months"
}
```

Only `coverMessage` is required (20–1500 trimmed characters). Proposed budget is one positive amount with USD/EGP, not the project's min/max interval. Budget and one of the existing four duration values are optional. Applications cannot be edited.

Individual: Active regular Developer, complete profile, Open Individual/Either project, fewer than5 Pending individual applications and fewer than3 In Progress projects. Team: current Active Lead/Active Team, Open Team/Either, fewer than3 Pending applications for that Team. Add `teamId` and **2–10 distinct `participantIds`** from current eligible members. Every selected participant must have capacity below3 at submission and acceptance. The Lead need not be selected. Team Pending slots do not consume members' individual Pending slots.

Eligibility returns individual counters plus led teams with `canApply`, current member availability and `defaultTeamId` when exactly one is eligible. Show/select teams where `canApply=true`. Defaults tick available members; full members cannot be ticked. Eligibility is informational, not a capacity reservation.

```json
{
  "teamId": "server-team-uuid",
  "participantIds": ["developer-object-id", "another-developer-object-id"],
  "coverMessage": "Our team can build this project using NestJS and MongoDB."
}
```

The same actor can have one Pending/Accepted application per project. A partial unique index plus transactional checks prevents duplicates. A Withdrawn application permits a new application; any Rejected history blocks reapplication to that project. The first submission permanently records the project's engagement lock, including after withdrawal/account cleanup. Each new application notifies the Client in-app/email according to preference; selected team members other than the submitting Lead receive in-app notices.

## US42 — Withdrawal

```text
POST /applications/:id/withdraw
```

```json
{ "confirm": true, "reason": "My availability changed" }
```

Pending only. Individual applicant or current Team Lead only; participating members cannot withdraw. Reason optional, trimmed, <=300, without URLs/HTML tags. History/cover/budget remain; withdrawal date/reason are stored. The reason is visible in authorized details, never notification text. Client and team participants get in-app notices only. No pending conversation currently exists to block withdrawal. A competing acceptance/withdrawal commits one outcome; the other returns409.

## US43–US44 — Private lists and details

```text
GET /applications/me?status=All&type=All&sort=newest&page=1
GET /projects/:id/applications?status=Pending&type=All&sort=lowest-budget&page=1
GET /applications/:id
```

Ten/page. Statuses: Pending, Accepted, Rejected, Withdrawn, **Project Closed**. My list defaults All; Client list defaults Pending. Type All/Individual/Team. Counts reflect saved states and permitted visibility. Sorts newest/oldest/status-changed; Client review also supports lowest-budget/highest-budget. Budget order is USD group then EGP group, numeric order inside each, no-budget last; no conversion.

Individual applicants see their own history. Current Team Leads see their teams' applications, selected current members read-only, nonparticipants do not get the application. Former selected members retain applications Accepted before departure, with read-only conversation history. Client lists/details require project ownership. Owner detail opening marks `seenAt` and clears `isNew`. Lists expose selected participants only, up to5 skills in each profile summary, no email/phone/internal actor keys. An unavailable project remains an unavailable read-only history entry for the applicant.

Responses include permitted actions/counters and preserve query filters/sort for the frontend. The frontend resets page on filter changes and keeps state when returning from details. Manual Reject is intentionally `reject=false` with `rejectAvailableInStory=US46`; the rejection endpoint was not invented for this batch.

## US45 — Acceptance and the conversation foundation

```text
POST /applications/:id/accept
```

```json
{ "confirm": true, "message": "Welcome aboard. Let's start with the requirements." }
```

Project owner only; Open project and Pending application. Message optional, trimmed, <=500. Every selected Developer must still be Active/eligible and working on fewer than3 projects. The Team must still be Active with >=2 current selected participants. Unavailability errors do not reveal other project names.

One transaction accepts the chosen application, moves the project to In Progress, writes the canonical assigned Individual/Team and participant IDs, rejects all other Pending applications with the system reason, creates the conversation/first message and durable notification tasks. Pending slots are freed by the committed statuses. Individual and Team applications for the same Developer may coexist; only one can win. No undo/payment/contract is created.

Shared User/Team/Project writes serialize capacity checks across different Clients/projects, preventing snapshot write skew and overbooking. No parallel operations run inside the transaction. Failure rolls back every business change; double acceptance or acceptance after withdrawal/status change returns409.

```text
GET /conversations/:id
```

This is an actual stored conversation foundation with Client/selected participants, optional first message, `readOnly` and **`messagingAvailable=false`**. The nonparticipating Lead cannot read it. Departed selected participants retain accepted history but cannot write; project closure makes it read-only. Current team membership/project status are checked even before delayed events finish. Sending/receiving, WebSockets, attachments and the full chat UI belong to later Messaging stories. The optional acceptance message is not placed in notification text.

Accepted applicant/current Team Lead gets in-app/email as applicable; selected members get in-app notices; competitors get in-app only. Emails have the actual frontend review link and use existing Gmail/Nodemailer credentials and escaped branded templates.

## Team/project/account lifecycle and delivery

Team departure/removal/disband events now have a real Applications consumer. Pending selected participants who leave/are removed/are suspended are removed from the application; >=2 retains Pending and notifies the Lead, otherwise auto-Withdrawn notifies Lead/Client. Current leadership controls actions immediately. Scheduled reconciliation backs up the event path, including direct status changes while Admin APIs are still deferred; reads/mutations also reconcile relevant applications.

After acceptance, departure does not cancel the project. Current participation/conversation write access is removed, historical participation remains until closure. Canonical In Progress projects enforce the global3-project limit even after departure and continue the existing account-deletion/disband blockers. Closing releases the running capacity; Pending applications become Project Closed and conversations read-only. Material project edit notifications target applications submitted before that revision, not newer applicants. The previous placeholder integration is now backed by real application state.

Account deletion cancels/anonymizes individual applications, removes selected-member references and saved-search data through the existing deletion policy plus a durable retry job. It preserves required unavailable history. In Progress work remains blocked by the existing project policy until Closed.

Notification endpoints:

```text
GET /notifications/activity
PUT /notifications/activity/:id/read
GET /me/preferences/discovery-applications
PUT /me/preferences/discovery-applications
```

Preferences body: `{ "applicationEmails": true, "savedSearchEmails": true }`. Independent from existing Team/Project closure preferences; in-app remains enabled. Existing `/notifications/projects` and Team routes remain. The new recipient-only activity list returns newest100 and rechecks application access/search generation before delayed delivery.

Tasks commit with business transactions; the worker polls every30 seconds with leases, retries and deterministic in-app IDs. HTTP never awaits SMTP. Email is at least once: provider acceptance followed by a crash before acknowledgment can duplicate email. In-app notifications deduplicate. No real Gmail was sent during implementation/tests.

## Testing with Postman

Use an existing verified complete Developer (`access_token`), another Developer (`invitee_access_token`) and the owning Client (`client_access_token`). Create an Open Individual/Team/Either project using existing requests; remember the lifetime2-publication limit. Create/join an Active team for Team scenarios. Keep `application_id`, `team_id`, `project_id` and participant IDs consistent.

1. GET application eligibility and check counters/member availability.
2. Submit individual or Team application. Team `participant_ids` is a JSON array; the pre-request helper fills it from Developer/invitee IDs only when empty, but check eligibility before sending.
3. As Client, list project applications/open details; as selected Developer, open My Applications.
4. Set the specific acceptance/withdrawal confirmation variable true and send one action. Acceptance saves `conversation_id` and rejects competitors automatically.
5. Read the real conversation foundation with Client/selected-participant tokens.
6. Read notifications; worker delivery can take up to30 seconds before SMTP time.

To exercise saved alerts, save a search, then create/update a Developer/Team/Open project so it newly matches. Initial matches do not trigger an alert. The default run is the next eligible Cairo9AM. Isolated automated tests exercise clock boundaries without waiting or sending real mail; there is no public “run jobs now” endpoint.

The previous ClamAV/private-S3 setup for references is unchanged; this batch does not bypass scanning or enable public attachment URLs.

## Verification

`npm run build`, `npm run lint`, `npm test`, `npm run test:e2e`. New tests use isolated MongoDB replica sets, real HTTP/JWT, in-memory S3 and fake mail. They cover transactional rollback, concurrent pending/final-capacity limits across Clients, accept/withdraw races, automatic rejection, selected-member privacy, leadership/departure, account cleanup, canonical duplicates, daily alert deduplication/generation/timezone, typeahead eligibility and rate limiting. No test loads live `.env` or uses the migrated application database. Local migration separately verifies BSON copies/readiness without changing the original database or sending notifications.
