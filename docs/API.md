# Archive REST API v1

The local API base URL is `http://localhost:8787/api/v1`. For a configured
HTTPS deployment, append `/api/v1` to its origin. The same archive token works
over either route for that deployment.

The dashboard uses its HttpOnly session cookie. For state-changing session calls,
include the `csrf` returned by `GET /auth` in `X-CSRF-Token`, and the matching
local `Origin`. State changes accept JSON request bodies.

For future integrations, create a read-only token in Settings and send
`Authorization: Bearer <token>`. Tokens can GET only status, chats, messages, and
history-job reports. They cannot select chats, explicitly create imports, manage tokens,
access proof controls, or open the browser. A revoked token returns 401.

## Archive queries (session or read-only token)

| Method | Path | Result |
|---|---|---|
| GET | `/status` | LINE state, collector state, selected count, freshness, counts, coverage |
| GET | `/chats` | IDs, titles, kinds, unread counts, selection time and archived counts |
| GET | `/messages` | Descending message page, opaque next cursor and coverage |
| GET | `/history-jobs` | Latest 50 persistent import reports |
| GET | `/history-jobs/:id` | One import report |

Token-based chat discovery is restricted to selected chats or chats with archived
messages. The authenticated dashboard also sees unselected discovery candidates.

Message filters: `chatId`, `q` (literal substring; English ASCII case-insensitive
and Thai supported), ISO date/time `from` and `to`, `limit` (1–100, default 50), and
opaque `cursor`. Pagination orders by timestamp, chat ID, and message ID so two
messages sharing a timestamp are retained. Do not construct cursors yourself.

Each message includes `id`, `chatId`, `chatTitle`, `sender`, `direction`, `type`,
`text` (nullable), `createdAt`, `capturedAt`, `attachments`,
`platformContentType`, and `source`. Only metadata is returned for media. Message
IDs are strings. Storage/API timestamps use UTC; dashboard dates use Bangkok.

All message results include `coverage.complete: false`, an explicit unverified
offline-recovery status, and up to 100 relevant recorded gaps. An empty page or
closed gap is never a completeness guarantee.

## Dashboard mutations (session + CSRF only)

| Method | Path | JSON body / behavior |
|---|---|---|
| GET | `/events` | Latest 200 operational entries. Dashboard sessions only. Identical events in the same minute are grouped. |
| POST | `/chats/refresh` | Refresh contact/group IDs and names through the reviewed LINE client; preserves selections |
| POST | `/chats/selection` | `{ "chatIds": ["..."] }`; replaces selected set; new selections start now |
| POST | `/collection` | `{ "paused": true }` or false |
| POST | `/history-jobs` | `{ "days": 7, "chatIds": ["..."], "mode": "line" }`; 202 with persistent job |
| POST | `/history-jobs/:id/cancel` | Requests cancellation; committed data remains |
| GET/POST | `/email` | Read or save dashboard SMTP settings. Responses indicate if a password is saved without returning it. |
| POST | `/email/test` | Send a test message to the saved maintainer address. |
| GET/POST | `/tokens` | List token metadata / create with `{ "label": "..." }`; raw token shown once |
| POST | `/tokens/:id/revoke` | Revokes read access immediately |
| POST | `/password` | `currentPassword`, `newPassword`; revokes all browser sessions |
| POST | `/logout` | Revokes current browser session |
| POST | `/revoke-sessions` | Revokes all browser sessions |
| POST | `/archive/delete` | `{ "confirm": "DELETE" }`; removes archive messages/checkpoints and resets selected-chat activation times |

History jobs accept whole days 1–36500 and only currently selected chats. Omitted
`chatIds` means all selected chats. One import runs at a time; concurrent starts
return 409. The resolved UTC range is fixed when the server creates the job.
Modes are `line` (default, older-page requests) and `cache` (existing cache only).
Jobs report mode, status, pagesProcessed, per-chat chatReports, processed/total chats, inserted/duplicate counts,
earliest/latest timestamps, errors, cancellation state, and cache limitations.

A completed LINE-history job means each chat reached the requested cutoff or LINE
returned no more available history. A completed cache job means the cached
snapshot was processed. Neither asserts complete history. `partial` indicates
that a chat request failed, a page repeated, no anchor was available, or a safety limit was reached.
Limits are 100 pages per chat and 300 per job. Reports retain each chat’s stopReason
and page count. The pager starts at the newest cached anchor and follows returned
page anchors so older isolated cached entries do not skip intermediate history. Duplicates may enrich
existing nullable fields without creating extra rows. Service restarts mark
unfinished imports `interrupted`; rerunning them is safe. Archive deletion is
rejected while an import is active.

Source failures stop new live writes and record uncertain gaps. Returning to the
original account is required after an account change; no data from another
account is mixed into this archive. Reconnection may replay available cache
records, but offline recovery remains unverified.

History paging requires the reviewed LINE extension 3.7.2 bundle, the original
account, and a closed chat-room view in the actual LINE client. It invokes only reviewed history/metadata getter actions. Previously uncached
conversations can first load message-box metadata and recent messages, then use
fetchPrevMessageList for older pages. Before/after checks stop further paging when read markers
change, unread decreases, or read acknowledgements/sends are observed. Nothing is
blocked or suppressed. A pending page can take up to 20 seconds to settle before
cancellation; previously committed pages stay saved. Changed extension builds
fail explicitly, with cache-only import still available.

Chat responses also include `historyReady`. When false, no message-box metadata
is loaded for that contact/group and `unreadCount` is null. Selecting it is allowed.
A LINE-history job can initialize its metadata/recent messages without opening
the chat. A missing anchor after those reads is reported as partial availability.
Directory refresh and imports cannot run concurrently. Existing learned titles
are retained if a later runtime snapshot temporarily lacks name metadata.

## Automatic catch-up and precise time ranges

`GET /messages?from=2026-11-25T09%3A30%3A00%2B07%3A00&to=2026-11-25T12%3A00%3A00%2B07%3A00&limit=50`
returns only records in that inclusive platform-message timestamp range. URL-encode
`+` offsets (or use UTC `Z`). Times require seconds and an explicit timezone;
date-only values remain accepted as midnight UTC. Dashboard time controls use Bangkok.

By default message reads (including API-token reads) also request a background
LINE catch-up across all currently selected chats. This updates internal archive
state but grants no settings, selection, send, or browser-control permissions.
The response `sync` object reports `state`, and when running, `jobId` and a
persistent history `job`. Results are the current archive snapshot, not a promise
that catch-up has finished. Poll `/history-jobs/:id`, then repeat the query with
`sync=false` to read updated data without requesting another catch-up. Pagination
may use `sync=false` too. Existing filters and cursors still apply.

Catch-up also checks once a minute while the service is running. Concurrent
requests share an active import; new attempts are limited to once per minute.
Paused or disconnected collection reports that state and retries later. Each
attempt refreshes recent LINE messages before paging backward, from each chat’s previous
completed catch-up minus five minutes. If a checkpoint falls inside a recorded
interruption, the next attempt includes the start of that interruption. Automatic
catch-up respects each chat’s activation time. The first attempt starts at activation. Completed paging advances a chat’s checkpoint
even when another chat fails and the overall result is partial. Failed, interrupted,
and cancelled jobs keep their prior checkpoints. Stable IDs
deduplicate overlaps. These are best-effort recovery attempts: LINE availability,
retention, page limits, and unread-state guards still apply, and recorded gaps
remain visible. Offline recovery is still not proven complete.

## Direct MCP (recommended for Codex)

The archive service exposes Streamable HTTP MCP at `http://localhost:8787/mcp`
or at `/mcp` on the configured HTTPS origin.
Use the same revocable archive token as `Authorization: Bearer <token>`.
Authentication is checked on every request; dashboard cookies alone do not grant
MCP access. Host and browser Origin checks remain enforced. No CORS is enabled.
A browser navigation is not an MCP call; GET returns 405 after authentication.

Tools: `archive_status`, `list_chats`, `fetch_messages`, and `sync_job`.
`fetch_messages` accepts the REST query filters, a numeric limit, and boolean
`sync` (default true). `list_chats` exposes selected or previously archived chats.
No settings, send-message, token-management, or browser-control tools are exposed.
Stateless JSON responses avoid connection/session persistence across container
restarts. Connect through Codex Settings → MCP servers → Streamable HTTP.
The configured server URL and Authorization header live in Codex's native
`mcp_servers.line_archive` configuration; treat that configuration as sensitive.
See [Codex setup](CODEX-MCP.md) for connection instructions.

## Coverage evidence

`coverage.gaps[].recoveryState` is `unresolved` or `catch_up_completed`.
A closed interval gets `catch_up_completed` only when completed LINE paging jobs
span the entire interval for every chat in its scope, with per-chat reports ending
at the requested range or available history end. Different jobs may cover different
chats. Cache-only, failed, partial, cancelled, undersized-range, and still-running
jobs do not satisfy this check. Open intervals remain unresolved. Evaluation uses
all persisted completed reports, including those older than the latest-50 job list.

New gaps record the selected chat IDs at interruption start. Legacy gaps lacked
that information and use the current selection with
`scopeBasis: current_selection_unverified`; this is explicitly weaker evidence.
A scope snapshot does not establish coverage for chats selected later in an outage.
`catchUpChecks` lists the supporting job ID and completion time for each chat.
Existing interruption records are retained, never erased as proof of recovery.

`coverage.summary` reports unresolved and catch-up-completed counts for the returned
gaps. `gapsTruncated` signals the 100-record limit. `confirmedMissingMessageCount`
and each gap's `confirmedMissingMessages` are null: message loss is not measured.
No confirmed-missing state is inferred from outages, empty results, or history
exhaustion. `complete` remains false and offline recovery remains unverified.
MCP responses use this same evidence; describe interruptions as uncertainty,
not confirmed lost messages.

## Diagnose a rejected chat history request

Open **Fetch history** and find the per-chat details in the job report, or use
`GET /history-jobs/:id` or MCP `sync_job`. A chat report with
`stopReason: line_request_failed` also includes `diagnostic` with the stage
(`conversation_details`, `recent_messages`, or `older_page`) and outcome
(`rejected`, `timeout`, or `aborted`). It includes a recognized error code
or HTTP status when the LINE client exposes one. Upstream exception messages
and response bodies are excluded.

Other chats continue after a chat-specific rejection. Mixed results are
reported as partial, and an automatic run only advances checkpoints for
chats whose paging finished. Shared connection, account, or read-state
guard failures still stop the job.

History request failures can also include a `network` list. It contains only
HTTP status codes and allowlisted browser network errors observed in the LINE
extension during that action. Recognized history request names are mapped to
the stage. An entry without an operation is a candidate from the same window
and may be unrelated. `httpStatusSource` distinguishes a status reported by
the LINE client from one observed on a matched response. An empty list means
no relevant response or network failure was seen during the action. The Event
log never stores the network URLs, headers, request bodies or response bodies.
