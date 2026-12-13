# Project invitations messaging and notification center US46 to US55

This batch implements manual application rejection, direct project invitations, Socket.IO chat, project/team history, private attachments, delivery/read receipts, chat search and a unified notification center. MongoDB must support transactions; the existing development replica and all existing `.env` names are preserved.

Import `postman/DevSync.postman_collection.json`: **one folder, US01–US55, 162 individual requests**. The backend exposes118 JSON API operations plus three password-reset web assets. Swagger documents the HTTP operations at `/api/docs` and `/api/docs-json`. Socket.IO has its own event contract below; OpenAPI does not describe a Socket.IO connection.

## Independent frontend lab

The experimental frontend is **`E:\DEVSYNC\FE`**, outside `E:\DEVSYNC\dev-sync` and outside its Git repository. It contains `index.html`, `styles.css`, `app.js`, `server.mjs`, and a README. There is no frontend framework and no install step. The backend repository does not contain a tracked copy of this frontend.

```powershell
# Terminal 1, only if the local replica is not already running
cd E:\DEVSYNC\dev-sync
npm run dev:db

# Terminal 2
cd E:\DEVSYNC\dev-sync
npm run start:dev

# Terminal 3
cd E:\DEVSYNC\FE
node server.mjs
```

Open **http://127.0.0.1:5500**, set the backend origin (normally `http://localhost:5000`), and log in with an existing verified account. A user access token can also be pasted; MFA login is supported. Open a different browser/private window for the second account. The lab performs real actions against the selected backend: use test accounts.

Create complete profiles/teams/projects using the existing Postman requests. A project conversation appears after acceptance of an application or direct invitation. A team chat appears for current members, including a read-only chat for a newly created single-member team. The lab also supports known application acceptance/rejection, direct invitations, received invitation replies, notification read state, files, read receipts and search.

Tokens remain in tab sessionStorage; refresh tokens rotate through the existing API. Passwords are cleared after login and never saved. Unsent text is localStorage data scoped to account+conversation. Gmail/AWS/signing credentials remain exclusively in the backend. The local server binds to loopback and serves only application assets. It is a test utility, not a deployment target.

## US46 final application rejection

`POST /applications/:id/reject` by the owning Active Client:

```json
{ "confirm": true, "reason": "We selected a different technical approach" }
```

Pending/Open only; optional trimmed reason <=500 without links/HTML. The rejection date/history are saved, pending capacity is released, and rejected actor history prevents reapplication. Only authorized application readers see the reason, never notification text. The applicant or current Team Lead and selected participants receive in-app notices only. A direct invitation can reconnect after rejection. Concurrent accept/withdraw/reject commits one outcome; the other returns409. No bulk rejection or undo endpoint is added.

## US47 and US48 direct project invitations

| Method | Route | Use |
| --- | --- | --- |
| GET | `/project-invitations/options?type=Individual&targetId=:id` | Owner's suitable Open projects and disabled reasons. |
| POST | `/projects/:id/invitations` | Owner sends invitation. |
| GET | `/projects/:id/invitations` | Owner history, status/page. |
| GET | `/project-invitations` | Received individual/team invitations, status/page. |
| GET | `/project-invitations/:id` | Authorized details and member capacities. |
| POST | `/project-invitations/:id/respond` | Individual/current Team Lead accepts or declines. |

Send example:

```json
{
  "type": "Individual",
  "targetId": "developer-object-id",
  "message": "We would like you to build this project with us.",
  "proposedBudget": { "amount": 350.50, "currency": "USD" },
  "estimatedDuration": { "value": 3, "unit": "weeks" }
}
```

Message20–1000, trimmed, without website URLs/HTML/email/phone numbers. Proposed budget is optional, positive, up to two decimals; its currency must equal the project's budget currency when specified. Without a project budget, choose USD/EGP. Duration is an optional positive integer in days/weeks. Existing application duration fields retain their earlier enum contract.

Only Active complete Developers or live Active Teams with >=2 members qualify. Availability/recommendation opt-out does not block invitations. Sending checks no Pending/Accepted application for the same actor and no Pending invitation. Rejected/Withdrawn applicants can be invited. Max10 Pending invitations per project;14-day expiration. No publication or application quota is consumed. Running-project capacity is checked at acceptance, not sending. Decline permits a fresh invitation; no cancellation or pre-acceptance chat endpoint is introduced.

```json
{ "response": "Accept", "confirm": true }
```

For a Team add `participantIds` with2–10 distinct eligible current members; Lead participation is optional. Every selected member needs fewer than3 running projects. Invitation acceptance uses the same assignment routine and User/Team/Project transaction fences as application acceptance. It starts In Progress immediately, rejects competitors, withdraws a matching actor's later Pending application, expires other Pending invitations, and creates a conversation with an invitation source. It does not fabricate an Accepted application. Application acceptance also expires outstanding direct invitations in its transaction.

Decline uses `{ "response":"Decline", "confirm":true, "reason":"Optional <=300" }`, without links/HTML. Only the Client sees the reason in invitation details. Invitation lists have10/page and Pending/Accepted/Declined/Expired/All filters. Other current Team members can read, but cannot respond. The current Lead controls replies after leadership transfer.

Expiration checks run on reads/writes and periodically. Closed/unavailable projects, deleted targets or disbanded Teams end Pending invitations. Temporary suspension/Inactive status blocks acceptance without silently expiring the invitation; eligible users can still decline. Duplicate acceptance or stale/expired responses return409. In-app/email tasks commit with business changes. Invitation received and Client acceptance emails use existing Nodemailer templates and email preferences; rejection/decline/expiry notices are in-app only. HTTP does not await SMTP.

## US49 to US51 conversation and membership contracts

| Method | Route | Use |
| --- | --- | --- |
| GET | `/conversations?tab=Active&unread=false&page=1` |20/page, newest activity, unread totals. |
| GET | `/conversations/:id` | Details, participants, status, permissions, quotas. |
| GET | `/conversations/:id/messages` | Latest30, ascending stable sequence. |
| POST | `/conversations/:id/messages` | JSON text or multipart text/files. |

Project room ID is the existing conversation UUID. Team room ID is **`team:<team UUID>`**. A project conversation contains the Client and chosen participants; a nonparticipating Lead has no project-chat access. Team chat contains team members and never the Client. The original acceptance first message is migrated once into message history. Team events are stored system lines and are excluded from search/unread counts.

Text is trimmed plain text1–2000, with newlines/emojis/URLs allowed. HTML is data; clients must render text, not `innerHTML`.20 user messages per rolling60 seconds per conversation. System lines are not user messages. No message edit/delete, mentions, pins or direct profile-to-profile conversations are included.

```json
{ "requestId": "client-generated-uuid", "text": "Hello from the project conversation" }
```

Generate a request UUID once per logical send and reuse it for every retry. The server stores a content fingerprint and unique `(room,sender,requestId)`. Same ID/content returns the original message; changed content returns409. Do not generate a new ID after an uncertain acknowledgment. Sequence allocation, message persistence, quota/rate checks and outbox state are transactional. Failed final writes leave no partial message.

History query accepts **one** of `before=<sequence>`, `after=<sequence>`, or `around=<message UUID>`. Reconnect repeatedly requests `after` until caught up. `around` returns older/target/newer context, without changing read status. `hasOlder/hasNewer/firstUnreadId` help the UI open the right location. Cursor sequences avoid offset drift while messages arrive.

Approved membership policy:

- Departed project participants retain read-only text history strictly before departure, zero unread, no later activity and no file downloads.
- Departed team-chat members lose all chat access. A new/rejoining membership starts at its join boundary; messages from periods without access are never exposed.
- A disbanded team's members at disband retain frozen read-only history; members who departed earlier do not regain access.
- Closed projects and Inactive Teams are read-only. A Team becoming Active re-enables sending for current eligible members.
- Suspended accounts can read permitted history and the notification center, but cannot send, download files or search.

Canonical current membership/project state is checked on every mutation, history/search/download and real-time delivery, even before delayed lifecycle consumers run. Shared revision writes serialize sends with closure/departure. No Admin conversation access is invented for a future dispute feature.

## Socket.IO contract

Use Socket.IO client4.x, the same backend origin, namespace **`/realtime`**, default path **`/socket.io`**. The backend serves its matching browser client at `/socket.io/socket.io.js`.

```js
const socket = io(`${baseUrl}/realtime`, {
  auth: { accessToken },
  retries: 2,
  ackTimeout: 8000
});
socket.emit('message:send', {
  conversationId,
  requestId: crypto.randomUUID(),
  text: 'Hello'
}, result => {
  // { ok:true, data } or { ok:false, error:{statusCode,code,message} }
});
```

| Client event | Payload | Purpose |
| --- | --- | --- |
| `conversation:open` | `{conversationId}` | Authorize and open room details. |
| `conversation:close` | `{}` | Leave the current view. |
| `message:send` | `{conversationId,requestId,text}` | Same domain operation as HTTP. |
| `message:delivered` | `{conversationId,messageIds}` | Device acknowledgment, max100. |
| `message:read` | `{conversationId,messageIds}` | Explicit displayed IDs, max100. |

| Server event | Data | Client response |
| --- | --- | --- |
| `session:ready` | `{userId}` | Ready for authenticated use. |
| `session:expired` | `{}` | Refresh/login and reconnect. |
| `message:new` | `{conversationId,messageId,sequence}` | Fetch authorized history after last sequence. |
| `receipts:changed` | `{conversationId}` | Refresh status/unread. |
| `notifications:changed` | notification ID/count hints | Refresh bell/notification page. |
| `preferences:changed` | `{}` | Refresh account-wide messaging preferences. |

Events contain identifiers/change hints; actual message/file data is fetched through authorization again. Authentication is revalidated for commands, deliveries and periodic connection checks. Logout/revocation cannot continue writing on an old socket. The initial limit is5 connections per user per process. No long-lived token is embedded in a URL. Development CORS allows loopback4300/5500; production uses the existing `FRONTEND_URL` origin.

MongoDB persists history and a delivery outbox. Server events can repeat during retry; deduplicate message ID and resync after reconnection. Device offline push delivery is **US57**, not implied by Socket.IO. This release uses one backend Socket.IO process. Multiple application instances require a shared adapter/presence fan-out; no Redis or horizontal-scale guarantee is implied.

## US52 private chat files

Multipart `requestId`, optional `text`, up to5 `files`, each nonempty <=10 MiB. Allowed JPG/JPEG/PNG/GIF/WebP/PDF/DOCX/XLSX/PPTX/TXT/CSV/ZIP. General ZIP entries are bounded and type-checked; executable/script/nested archives, traversal/symlinks, duplicate/encrypted entries, excessive expansion and oversized entries are rejected. Office packages retain the existing bounded structure checks. Original bytes are scanned. No archive is extracted onto disk.

Images are decoded and get a small WebP preview; originals remain downloadable. Filename paths/control characters are stripped and names are bounded to100 characters. Names are metadata; keys are server-generated. All files must pass before a message is committed/delivered. Scanner failure rejects delivery, never assumes clean. The frontend displays upload progress then a scanning/wait state; cancelling before completion produces no partial message. A lost final acknowledgment must be retried with the same request ID.

**Live setup remains an operator step**:

1. Run the existing real ClamAV service; see `docs/projects-search-us29-us37.md` and `compose.clamav.yml`.
2. Deny anonymous/CDN access to **`AWS_APPLICATION/private/chat/*`**, including previews. `infra/s3-private-chat-files.policy.json` is a merge template, not an applied AWS policy.
3. Verify unsigned requests fail and the backend IAM principal works. Only then set `CHAT_FILES_PRIVATE=true` and restart.

```dotenv
CHAT_FILES_PRIVATE=false
CHAT_STORAGE_LIMIT_BYTES=524288000
```

Defaults are validated in backend config and documented in `.env.example`; existing `.env` secrets are untouched. Quota is500 MiB per conversation, including previews. At the cap, text and old downloads still work; new attachments are refused. Stored files/messages have no user deletion/automatic eviction.

`GET /conversations/:id/messages/:messageId/files/:fileId` streams an authenticated attachment; `?preview=true` streams a reduced image. Every request rechecks current membership and suspension. The response is private/no-store/nosniff. There is no transferable public/presigned S3 URL. The frontend fetches with Authorization and creates a local Blob URL.

A pre-upload journal exists before S3 writes. Failed writes clean uploaded objects with durable retries; an hourly-abandoned upload can be swept. Reference checks protect committed messages if an acknowledgment is lost. Concurrent duplicate file retries remove unused generated keys instead of orphaning them.

## US53 delivery read and unread

`POST /conversations/:id/delivered` and `/read` accept `{ "messageIds":["uuid"] }`. Saving/emitting means Sent. A receiving device acknowledgment means Delivered. Read requires the client to report messages actually displayed while foreground; notification previews or GET/search do not count. Acknowledgments are account-wide across devices and idempotent. Own messages and system events never increment unread.

`GET /conversations/:id/messages/:messageId/info` is sender-only. Group state waits for all currently eligible original recipients; later joiners are excluded and departed users no longer hold up group state.

GET/PUT `/me/preferences/messaging` uses `{ "readReceipts":true }`, defaulttrue. Off is reciprocal: no new public read receipts and no viewing others' Read status, but own unread still clears. Existing published receipts are retained. Re-enabling does not retroactively publish a previously hidden read; displaying a message again may acknowledge it then.

Reading a search result affects only explicitly displayed IDs; newer unseen messages remain unread. The server cannot prove that a human paid attention to the screen. The frontend lab uses viewport intersection and foreground/focus checks.

## US54 chat search

`GET /messages/search?keyword=invoice&conversationId=:id&filesOnly=true&page=1`.

Keyword2–100; all normalized word prefixes must match. Case/Arabic diacritics/tatweel/Alef/Ya/TaMarbuta/digit variants follow shared normalization. No spelling guesses, stemming or translation. This differs intentionally from directory substring matching. Indexed normalized message/file tokens are stored; original text/file names remain unchanged. Files-only matches filenames, not captions or file contents; system lines are excluded.

Optional `senderId` only inside a specified conversation; `from/to` are ISO timestamps, start<=end. Results newest first20/page.30 searches/min/user. Every query is scoped by current/history membership intervals. A suspended or foreign user cannot search. Search GET has no receipt side effects. `around` loads a result's context; the frontend owns highlighting/navigation state.

## US55 notification center

GET `/notifications?filter=All&page=1&language=ar` returns20/page and exact unread count/99+ label. Language both/ar/en changes presentation of stored bilingual messages. Existing Team, Project and Activity sources are combined with namespaced IDs and their original read state. Opening the list does not read anything. Platform preferences affect email/push only.

- PUT `/notifications/:id/read-state` with `{ "read":true }` or false.
- PUT `/notifications/read-all` marks all existing rows, including unloaded ones; a concurrent later arrival remains unread.
- POST `/notifications/:id/open` marks read and resolves authorized subjects; inaccessible/deleted subjects return `available=false`, preserving the row.

The bell excludes chat messages. Chat has its own unread counters/change events; mobile push belongs to US57. Notification retention is90 days: queries apply an exact cutoff, MongoDB TTL handles physical deletion. Email verification and owner publication/closure notices are materialized idempotently from actual canonical timestamps, with the original event time, not an invented new event on each visit. New event families from future Admin/profile-view stories are not fabricated.

## Verification and practical limits

Run `npm run build`, `npm run lint`, `npm test`, `npm run test:e2e`. Native Node ESM import is also checked to catch runtime-only import issues. Integration tests use isolated MongoDB replicas, actual HTTP/JWT/Socket.IO clients, fake SMTP and in-memory S3; scanner doubles are explicit. Existing ClamAV protocol tests exercise real byte framing with a local peer. No tests load live `.env`, send Gmail or modify AWS policies.

The frontend module was exercised against an isolated backend using two independent DOM/browser-client environments, real Socket.IO, safe text rendering, drafts and notification-center navigation. The actual installed-browser automation bridge was unavailable; no manual visual-browser acceptance is claimed. Real ClamAV plus verified private S3 still needs a live operator acceptance test before attachments are enabled.
