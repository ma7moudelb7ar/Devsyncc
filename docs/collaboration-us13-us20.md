US21–US28 extend these routes. See [team lifecycle and projects](team-lifecycle-projects-us21-us28.md) for current capabilities and scope.

# Portfolio, Client profiles and teams (US13–US20)

The backend implements the eight approved stories. Existing MongoDB/Mongoose, Gmail/Nodemailer, S3 configuration names and account roles are preserved. The approved invitation link opens Angular at `FRONTEND_URL/team-invitations/:id`; development defaults to `http://localhost:4300`. Configure an HTTPS `FRONTEND_URL` in production. This is separate from the backend `APP_URL` used by email verification and password reset. Angular implements the forms, confirmation dialogs and navigation; this repository provides their APIs and permission flags.

Swagger: `/api/docs`, JSON: `/api/docs-json`. There are **67 API operations including health**. Import `postman/DevSync.postman_collection.json`: one folder, `US01-US28 - All APIs`, contains every implemented story. Its 83 requests include JSON/multipart and authentication variants, plus the password reset HTML/CSS/JavaScript routes. Existing collection variable values are preserved.

## Routes

| Method     | Path                                       | Purpose                                                 |
| ---------- | ------------------------------------------ | ------------------------------------------------------- |
| GET        | `/developers/me/portfolio/:itemId`         | Owner's edit form data                                  |
| PUT        | `/developers/me/portfolio/:itemId`         | Full item edit, JSON or multipart                       |
| DELETE     | `/developers/me/portfolio/:itemId`         | Permanent deletion, `{ "confirmDeletion": true }`       |
| GET        | `/developers/:id/portfolio/:itemId`        | Public item details                                     |
| GET / PUT  | `/clients/me/profile`                      | Client baseline and profile save                        |
| GET        | `/clients/:id/profile`                     | Safe Client details, login required                     |
| GET        | `/teams/me`                                | Joined teams, Lead/Member role and led count            |
| POST       | `/teams`                                   | Create a team                                           |
| GET / PUT  | `/teams/:id`                               | Member details / current Lead edits                     |
| GET        | `/teams/:id/invite-candidates?search=Sara` | Lead search by Developer name                           |
| GET / POST | `/teams/:id/invitations`                   | Lead history / send invitation                          |
| GET        | `/team-invitations`                        | Recipient's pending invitations                         |
| GET        | `/team-invitations/:id`                    | Recipient-only invitation and current team details      |
| POST       | `/team-invitations/:id/respond`            | `{ "response": "Accept" }` or `"Decline"`               |
| GET        | `/notifications/team-invitations`          | Newest 100 incoming invitation/response notifications   |
| PUT        | `/notifications/team-invitations/:id/read` | Mark own notification read                              |
| GET / PUT  | `/me/preferences/team-invitations`         | `{ "teamInvitationEmails": false }` to opt out of email |

## Portfolio editing and deletion

Title 1–100, description up to 1000, 1–10 unique active catalog technologies, optional HTTP(S) links, at most five images including retained images, each up to 2 MiB. New image bytes are decoded and re-encoded as WebP. Editing preserves the creation date and array position. `updatedAt` records the edit. Deletion does not clear profile completion and frees a slot immediately after the database commit. An empty portfolio includes a bilingual message. Missing/deleted items return 404 `PORTFOLIO_NOT_FOUND`; another owner's item is unavailable through owner routes.

Each returned image has an opaque `id`, derived from its server-owned key, plus URL/type/size. To edit:

```json
{
  "title": "Updated project",
  "technologies": ["nestjs", "mongodb"],
  "description": "Updated description",
  "retainedImageIds": ["image ID from GET"],
  "imageOrder": ["image ID from GET"]
}
```

In multipart, arrays are JSON strings. Upload new files under `images`. `imageOrder` can interleave retained IDs and `new:0`, `new:1` etc, each exactly once. The first is the cover. Omit `imageOrder` to keep retained IDs in the submitted order followed by new uploads. Omitted `retainedImageIds` means retain none, so the frontend must populate it from GET when keeping photos. Never submit storage keys or image URLs as authority.

**Last save wins** for item fields. The server retries internal revision conflicts, always re-reading the current item. A stale image ID already removed by another edit returns 409 `PORTFOLIO_IMAGES_CHANGED`; a deleted item cannot be recreated by an edit. Database failures preserve the previous item. Asset deletion happens after commit, with durable retries and current-reference checks for ambiguous acknowledgements. Direct S3 deletion cannot erase copies already downloaded; new image uploads use `Cache-Control: no-store`. Previously cached images may require CDN invalidation according to the deployment's cache configuration.

## Client and public Developer profiles

A Client always has a logical baseline using the registered full name, without creating a draft on GET. Only `fullName` is required (1–100). Company up to 100, about up to 1000, ISO country, HTTP(S) website and photo/logo are optional. `displayName` is company when present, otherwise current full name. Future project/application/message modules must resolve this canonical value through `ClientsService.displayName`, rather than copy stale names. Optional fields never become publishing requirements.

Client details require a valid login and edits require an active regular Client. Public project responses should use displayName only. Photo downloads use five-minute signed URLs. **Deployment prerequisite:** keep the S3 `clients/` prefix private in the bucket/CDN policy; signing a URL does not override a public bucket policy. This change does not mutate live AWS access policies. Photo replacement/removal participates in reference-aware cleanup and account deletion.

The existing public Developer endpoint now returns safe profile fields, all portfolio images, availability, an independent `verified` flag, team names/links, `defaultAvatar`, empty portfolio copy and viewer `actions`:

| Viewer                                  | Actions                                             |
| --------------------------------------- | --------------------------------------------------- |
| Visitor                                 | Login hint                                          |
| Owner                                   | Edit profile                                        |
| Active Client viewing another Developer | Invite to project, report                           |
| Active Developer leading teams          | Invite to team, report; selectable `invitableTeams` |
| Other active Developer                  | Report                                              |

Admin profile verification is separate from email verification and defaults false; only a future Admin workflow should set `developerVerified`. No write endpoint for that field is exposed here. Missing, inactive, suspended and deleted Developer pages share a generic unavailable response. `X-Robots-Tag: noindex, nofollow` and response `robots` guide the frontend. Invalid supplied bearer tokens return 401; no token is a valid visitor request.

## Team rules and concurrency

Active Developers with complete profiles may create teams. Account role remains Developer: Lead/Member is specific to a team. Leading is limited to three teams, joining is unlimited. Name is trimmed, 3–60, globally unique after Unicode normalization and case folding; description up to 1000; optional logo has the same 2 MiB image checks. Team edits are last-save-wins and recheck the current Lead at persistence. Server-managed members, status and skills cannot be supplied through the body.

Creator is first member/Lead. Inactive at one member, Active from two, maximum ten including Lead. Skills are the union of current active members' catalog skills. Member joins, account deletion and profile edits refresh the union; the background worker repairs missed refreshes after a crash. Inactive teams are ineligible for projects, search and recommendations; recommendation opt-out is represented separately and must not hide an Active team from ordinary search. Future ranking/search modules must recheck these live flags through `TeamsService.candidates(ids, recommendations)`.

MongoDB unique indexes enforce normalized team names and three leadership slots per user. Membership, invitation response, derived status/skills and their notification event commit together in **one conditional Team-document update**. This works on standalone MongoDB and does not require a replica set or cross-document transactions. Concurrent acceptance for a final place yields exactly one new member; the other invitation becomes Expired and returns 409 `TEAM_FULL`.

Short User-document leases increment `profileRevision` before/after team operations and fence the final account-deletion write while active. Lead deletion is blocked until a later transfer/disband workflow completes. An ordinary member's deletion removes membership, recomputes status/skills, expires/anonymizes invitations and removes own notifications/preferences. A durable cleanup job is recorded before final deletion and retried after a crash. Lease expiry is two minutes; business writes under the lease contain only database work, with uploads completed first.

## Invitations and notifications

Direct invitations target existing active complete Developers, even if Not Available or opted out of recommendations. Current Lead only, optional message up to 300. Maximum ten unexpired Pending invitations per team. Existing membership, duplicate live pending invitations and a decline within the previous seven days block sending. Pending invitations reserve no seat. Inactive teams can invite. Expiry is 14 days and evaluated from timestamps on every read/respond, without deleting historical records through TTL.

Recipient details include current team/Lead data, message, skills, member count, expiry, team path and `canRespond`. Acceptance joins immediately without another Lead approval; decline requires no reason. Only the recipient can act. Answered invitations return 409, expired ones return 410, unavailable/deleted teams return 404. A failed persistence operation leaves the original Pending invitation unchanged. Cancellation and resend are outside these stories.

Invitation and response events are persisted within the Team document. A background worker claims events with MongoDB leases, upserts deduplicated in-app notifications and queues branded bilingual Gmail delivery through the existing event service. Requests wait for the database, not SMTP. Email preference defaults on and is checked when dispatching. Failures retry with backoff up to one hour, and startup resumes durable pending work. In-app events use stable unique IDs. SMTP delivery is **at least once**: if Gmail accepts a message but the acknowledgement/database update is lost, a retry may duplicate the email; no SMTP exactly-once guarantee is claimed.

Closed invitation history is archived by immutable invitation ID once the embedded history reaches 50, retaining 20 recent closed entries. Upsert-before-pull preserves history across crashes; history queries deduplicate both stores, and cooldown checks include the archive. Pending invitations remain in the canonical Team document for atomic responses. No Redis, external queue or new mail credentials are needed.

US21–US28 now provide public Team profiles, full team portfolio management, membership/leadership/disbanding and project drafts/publication. Angular pages, team chat, project invitations, reporting/moderation, full notification preferences and application workflows remain separate stories; see the current US21–US28 guide for durable integration contracts.

## Verification and manual flow

`test/collaboration.e2e-spec.ts` uses real HTTP, JWT authorization and standalone MongoDB Memory Server, with in-memory S3 and fake event mail. It covers image retention/cleanup, last-save behavior, Client privacy, viewer actions, team name/lead-limit races, final-seat acceptance, decline/expiry/history, durable notifications, account deletion and fault injection. Tests never read `.env`, send Gmail or contact AWS.

For manual testing, log in as a Developer and put that token in `access_token`; complete the profile and create a team. Log in as a second Developer using the Invitee request, which saves `invitee_access_token` separately. Invite using the Lead token, then read/respond using the Invitee token. Client requests similarly save/use `client_access_token`. Do not overwrite the Lead token when testing recipients. File rows are disabled until selected. Portfolio deletion defaults to unconfirmed.
