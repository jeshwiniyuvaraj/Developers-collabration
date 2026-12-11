# Module 07 — Real-Time Team Communication

[Module overview](MODULE_OVERVIEW.md) · [Architecture PDF](../../Codesync%20sys%20arch.pdf#page=19), pp. 19–20, 23–31, 35, 37, 40–44 and 47–50 · FR-08

**Status** The owner explicitly approved Phase 3 and the FR-08 core on 2026-12-11. The [decision log](../ASSUMPTIONS_AND_QUESTIONS.md) records the approved scope. The [OpenAPI contract](../openapi.yaml) specifies the REST interface and [migration 008](../../database/migrations/008_team_communication.sql) defines persistence. Presence, typing, search and multi-instance infrastructure remain deferred.

## 1. Purpose and release scope

Module 07 owns workspace and project channels, one-to-one direct messages, message history, safe text and code snippets, and realtime delivery. A conversation is one channel of type `workspace`, `project` or `dm`. The workspace is the tenant boundary for all three types.

| Release classification | Functionality and source |
| --- | --- |
| Core scope established by the PDF | Workspace and project channels, direct messages, authorized history, live send, durable deduplication, reconnect recovery, code snippets, and author-only edit and delete (pp. 19–20, 35, 40, 42, 47). |
| Q01 decision required | Presence, typing and search appear on pp. 19 and 42. Page 20 classifies presence, typing and full-text search as advanced. Page 49 lists richer search as an enhancement. Recommend deferring all three from initial delivery, with literal single-conversation search as the first optional increment. |
| Conditional infrastructure | The initial deployment uses one backend instance (p. 27). Page 49 calls for a shared Socket.IO adapter and shared sessions when multiple instances are required. Adapter selection and scaled deployment require approval. |

The scope excludes group or cross-workspace DMs, attachments, executable snippets, threads, reactions, read receipts, notifications and AI agents. Figure 8 informs the channel list, DM list and conversation layout. The repository groups identity and profiles into Module 01, so PDF domain 08 maps to delivery Module 07. React and Express use TypeScript per the owner's directive. Figure 8 and the PDF's JavaScript examples do not establish additional contracts. [Architecture](../../ARCHITECTURE.md) · [Project structure](../../PROJECT_STRUCTURE.md)

## 2. Channel policy and workflows

All actions require a live, verified Module 01 session and current Module 02 membership in the conversation's workspace. Evaluate visibility before action permissions and lifecycle conflicts. The following rules are proposed under Q04–Q05.

| Conversation | Browse, history and live subscription | Create or open | Archive and write eligibility |
| --- | --- | --- | --- |
| Workspace | Any current workspace member. Membership is inherited from Module 02. | Workspace Owner or Admin in that workspace. | Owner or Admin can archive. Any current member can send while Active. |
| Project | Anyone with current Module 03 project visibility, including Owner/Admin inheritance. | Workspace Owner or Admin, or assigned Project Lead with the Module 03 write guard. | Same managers can archive while the parent is Active. Anyone with current project visibility can send while both project and channel are Active. |
| DM | A participant in the fixed pair who holds a current DM grant. Workspace or project roles convey no DM access. | Any current member can start a DM with another current verified member of the same workspace. | Both participants must be current, verified and granted for ordinary writes. There is no manual DM archive action. A remaining authorized participant can read history while the peer is unavailable. |

- **Browse and join.** Pick a workspace, load the visible channel/DM catalog, select one conversation, authorize its live subscription, then load the current history page. Joining a socket subscription does not grant channel membership. Leaving a subscription affects that connection only. Named channels inherit authorization without separate join, invite or removal routes.
- **Create a named channel.** Validate the parent and creation role in one transaction. The creator inherits access from the parent. An Active channel can become Archived once. Keep its name reserved and retain history for currently authorized readers, including members granted access after a channel was created. A parent-project archive makes child conversations effectively read-only through Module 03, without copying the project's archive timestamp into channel rows. No rename, hard deletion or restore action is proposed.
- **Open a DM.** Use the Module 02 directory to pick a peer. Resolve both current grants and verified identities in the workspace before using the canonical pair. A first open creates the conversation and both grants atomically. Repeated and reversed opens return the same conversation. Workspace exit removes the departing participant's grant in the exit transaction. A later workspace rejoin alone confers no access to prior DMs. If both participants are again eligible, the returning participant may explicitly reopen the previous conversation and regain its retained history. Reopening can restore only the caller's grant. The other participant cannot restore it on their behalf. If both grants were removed, each returning user must reopen independently before writes resume. Show the retained-history notice before submitting the directory open action so the caller confirms the same behavior even when no catalog entry is visible. Q04–Q05 must confirm this history policy.
- **Send and retry.** The client allocates a new UUID for an intentional send and preserves it for retries of that send. Validate and commit before publication and success acknowledgement. A replay by the same author in the same channel returns the latest durable representation, including later edits or a tombstone, without another insert or publication. The first accepted payload wins for that key even when a later request supplies different valid content. To intentionally send different content, generate a new ID.
- **Edit and delete.** Only the current author can mutate an eligible message. Edit replaces the body and snippet language as one operation. Delete clears both fields and retains a tombstone with stable ordering and deduplication identity. Repeated deletion of an eligible tombstone is a successful no-op. Managers have no override. No edit revision history or undelete action is exposed.
- **Recover.** After connection or acknowledgement failure, re-establish authorization, reconcile the durable stream, and retry unresolved sends using their original IDs. For an uncertain edit or deletion, fetch current state before offering a retry. A stale edit or delete must never overwrite a newer version.

## 3. Inputs, outputs and validation

REST and sockets share the same domain validators. REST path/query schemas and socket event schemas independently allowlist their fields. Reject duplicate fields, extra fields, invalid UUIDs, disallowed content types, and malformed or oversized data through the shared error contract. Derive identity, roles, timestamps and authorization from server state.

| Input | Proposed rule |
| --- | --- |
| IDs | Shared UUID parser with lowercase canonical form. Require `workspace_id` for collection calls. Resolve scope from stored parents for resource paths. |
| Channel name | Trim and NFC-normalize, then require 2–80 Unicode code points. Reject line breaks and control characters. Use a key formed by locale-independent lowercasing followed by NFC normalization for uniqueness inside the workspace or project namespace, including archived rows. |
| Message content | Require a nonblank string, up to 4,000 Unicode code points and 8 KiB UTF-8. Normalize CRLF and CR to LF. Reject NUL, unpaired surrogates and control characters other than LF and TAB. Trim ordinary text. Preserve snippet whitespace after normalization and use a trimmed view to validate that a snippet is nonblank. |
| Snippet language | Nullable `text\|javascript\|typescript\|json\|sql\|bash\|html\|css`. Omission on send and explicit null mean ordinary text. `text` represents a plain code block. The body contains the entire text or snippet. |
| Message version | Integer from 1 through 2,147,483,647. Required for edit and delete. Initial version 1. Each changed write increments it. A normalized no-op edit at the current version leaves it unchanged. |
| Paging | Default 25, maximum 100, positive integer. Use signed opaque cursors via the existing cursor mechanism, bound to the actor, workspace, resource, mode and applicable filters. Wrong-scope, malformed and expired cursors return 400 after visibility is established. Cursors confer no authorization. |

Instants use UTC ISO 8601. Sequences are nonnegative PostgreSQL bigint values encoded as canonical decimal strings for JSON precision. Entity IDs and exposed author/participant IDs are UUIDs. Use explicit DTO field allowlists.

| DTO | Fields |
| --- | --- |
| `Channel` | `id`, `workspace_id`, `project_id: UUID \| null`, `type: "workspace" \| "project" \| "dm"`, `name: string \| null` (null for DM), `peer: { user_id, display_name: string \| null } \| null` (DM only), `created_at`, `archived_at: instant \| null` (direct archive only), `write_state: "active" \| "channel_archived" \| "project_archived" \| "peer_unavailable"`, `actions: { can_send: boolean, can_archive: boolean }`. For an authorized historical DM with an unavailable peer, return only the stored peer ID and a null display name. Module 02's authorized minimal directory projection supplies current peer labels. |
| `Message` | `id`, `channel_id`, `author_id`, `client_message_id: UUID \| null` (filled only for the author), `body: string \| null`, `snippet_language: string \| null`, `created_at`, `edited_at: instant \| null`, `deleted_at: instant \| null`, `version: integer`, `created_seq`, `change_seq`. A tombstone has null body and language. Resolve labels only from authorized directory data. Use a neutral fallback where a projection is unavailable. |
| `Page<T>` | `{ items: T[], next_cursor: string \| null }`. |
| `HistoryPage` | `Page<Message>` plus `sync_cursor: string` on the initial page and null on older pages. The initial cursor anchors the conversation revision in the same PostgreSQL snapshot as the returned page. Use one scoped statement or one repeatable-read transaction for that initial read. |
| `ChangePage` | `{ items: Message[], next_cursor: string \| null, sync_cursor: string \| null, write_state: Channel["write_state"], actions: Channel["actions"] }`. A nonterminal page returns only a continuation cursor. A terminal page returns only the new sync cursor. |

## 4. REST API

Paths below are relative to `/api/v1`. Use `{ "success": true, "data": ... }` or `{ "success": false, "error": { "code": "...", "message": "..." } }`. A successful DELETE returns 204 with an empty body. All routes require the Module 01 session cookie. Reads use the shared Origin/fetch-metadata policy. POST, PATCH and DELETE also require the approved Origin and `X-CSRF-Token`, including bodyless writes. Responses containing chat data use `Cache-Control: no-store`. JSON bodies use the shared strict parser. A dash means no input of that kind. The four method/path pairs printed in full on pp. 20 and 40 carry forward.

| Method and path | Query | Body | Authorization, result and route-specific failures |
| --- | --- | --- | --- |
| GET `/channels` | Required `workspace_id`. Optional `type=workspace\|project\|dm`, `project_id` with `type=project`, `limit`, `cursor`. | — | Current workspace member. 200 `Page<Channel>`, filtered for visibility before paging. Include authorized archived/read-only conversations. Foreign or hidden project filter returns 404. |
| POST `/channels` | — | `{ workspace_id, type: "workspace" \| "project", name, project_id? }`. Project ID required only for `project` and forbidden for `workspace`. | Named-channel creation policy. 201 `Channel` with `Location: /api/v1/channels/{id}`. 409 duplicate name or archived project. |
| GET `/channels/:id` | — | — | Conversation visibility. 200 `Channel`. Used for deep links and policy refresh. |
| POST `/channels/:id/archive` | — | — | Named-channel archive policy. 200 `Channel`. An authorized repeat on a directly archived channel returns the original archive timestamp. An otherwise permitted ordinary archive on an archived project returns 409. |
| POST `/channels/direct-messages` | — | `{ workspace_id, recipient_id }` | DM open policy. 201 `Channel` with Location for first creation, 200 for open or caller-grant restoration. Self-DM returns 400. Missing, foreign and ineligible peers return the same 404. |
| GET `/channels/:id/messages` | Optional `limit`, `cursor`. | — | Conversation visibility. 200 `HistoryPage`. Initial page returns newest messages in descending order. Cursor pages fetch older messages. |
| GET `/channels/:id/messages/changes` | Required `cursor`, optional `limit`. | — | Conversation visibility. 200 `ChangePage`. Accepts a sync cursor or a continuation from this route. |
| POST `/channels/:id/messages` | — | `{ client_message_id, body, snippet_language? }` | Send policy. 201 `Message` after a new commit, 200 with the current `Message` for an authorized replay, 409 if new writes are blocked. |
| PATCH `/messages/:id` | — | `{ version, body, snippet_language }`, including null language for ordinary text. | Resolve the message's actual channel and enforce author policy. 200 `Message`, 409 for stale version, deleted message or write restriction. |
| DELETE `/messages/:id` | Required `version`. | — | Same scope and author policy. 204 after commit or for an authorized repeat of a tombstone. 409 for stale live version or write restriction. |

### Ordering, recovery and errors

Channel catalog order is `(created_at DESC, id DESC)`. History order is immutable `created_seq DESC` within the conversation. The history cursor binds to the initial high-water mark and exclusive older boundary, so concurrent sends cannot shift the older window. Reads return current versions of matching rows. Fetch `limit + 1` rows to establish page boundaries after authorization and filtering.

For changes, capture a committed upper conversation sequence when opening a window. Return current rows whose `change_seq` is greater than the cursor's exclusive lower bound and at most the window's upper bound, in ascending sequence order. Keep the upper bound on continuations. An update can move a row already read or pending outside the window. Its newer representation is covered by the next window, and a delete still has a recoverable row. A terminal response advances the checkpoint to the window's upper bound, even with no items. Return current write eligibility on every page so a missed archive notice cannot leave the composer enabled through the next successful reconciliation. The protocol converges on current state and does not replay every intermediate edit.

- Common errors are 400 `VALIDATION_ERROR`, 401 `AUTHENTICATION_REQUIRED`, 403 `CSRF_REJECTED` for rejected Origin/CSRF checks (the current verified-session guard maps missing or unverified principals to 401), 429 `RATE_LIMITED` with `Retry-After` in seconds, 503 `SERVICE_UNAVAILABLE`, and 500 `INTERNAL_ERROR`. Malformed, incorrectly typed and oversized REST bodies use the foundation's safe 400 mapping when rejected by the application. Edge or transport size rejection can occur before the application response.
- An explicit inaccessible workspace uses 404 `WORKSPACE_RESOURCE_NOT_FOUND`. Missing and concealed chat objects or targets use uniform 404 `CHAT_RESOURCE_NOT_FOUND`. A visible resource with denied action or a nonauthor mutation uses 403 `CHAT_ACTION_DENIED`.
- Conflict codes are `CHANNEL_NAME_TAKEN`, `CHANNEL_ARCHIVED`, `PROJECT_ARCHIVED`, `DM_PEER_UNAVAILABLE`, `MESSAGE_VERSION_CONFLICT` and `MESSAGE_DELETED`. Apply current visibility and applicable role/author checks first. For send, check the existing deduplication key after visibility and before applying new-write lifecycle rules. Deny ordinary mutations on an archived parent or channel. An authorized repeat of a deletion on a read-only conversation returns 409 under the same write guard.
- Stable chat error messages are “This conversation or item is unavailable.” for `CHAT_RESOURCE_NOT_FOUND`, “You cannot perform this chat action.” for `CHAT_ACTION_DENIED`, “This channel name is already in use.”, “This channel is archived.”, “This project is archived.”, “This direct message is read-only.”, “This message changed. Refresh and try again.”, and “This message was deleted.” for the conflict codes in the order listed above. The foundation owns shared errors. Chat has no upstream provider call.

### Examples

As the author, send `POST /api/v1/channels/00000000-0000-4000-8000-000000000010/messages` with the session cookie, allowed Origin, CSRF header and this JSON body.

```json
{
  "client_message_id": "00000000-0000-4000-8000-000000000011",
  "body": "const ready = true;",
  "snippet_language": "typescript"
}
```

201 response. An authorized replay returns 200 with the current representation.

```json
{
  "success": true,
  "data": {
    "id": "00000000-0000-4000-8000-000000000012",
    "channel_id": "00000000-0000-4000-8000-000000000010",
    "author_id": "00000000-0000-4000-8000-000000000013",
    "client_message_id": "00000000-0000-4000-8000-000000000011",
    "body": "const ready = true;",
    "snippet_language": "typescript",
    "created_at": "2026-12-11T10:00:00.000Z",
    "edited_at": null,
    "deleted_at": null,
    "version": 1,
    "created_seq": "7",
    "change_seq": "7"
  }
}
```

Read the latest page with `GET /api/v1/channels/00000000-0000-4000-8000-000000000010/messages?limit=25`. Pass the returned `next_cursor` to the same route for older messages. Pass the initial `sync_cursor` to `GET /api/v1/channels/00000000-0000-4000-8000-000000000010/messages/changes` as the `cursor` query parameter. For a resolved window, use the terminal response's `sync_cursor` for the next changes request.

Open a DM with `POST /api/v1/channels/direct-messages` and body `{"workspace_id":"00000000-0000-4000-8000-000000000001","recipient_id":"00000000-0000-4000-8000-000000000014"}`. A subsequent open can return this 200 response.

```json
{
  "success": true,
  "data": {
    "id": "00000000-0000-4000-8000-000000000020",
    "workspace_id": "00000000-0000-4000-8000-000000000001",
    "project_id": null,
    "type": "dm",
    "name": null,
    "peer": {
      "user_id": "00000000-0000-4000-8000-000000000014",
      "display_name": "Sam"
    },
    "created_at": "2026-12-11T09:00:00.000Z",
    "archived_at": null,
    "write_state": "active",
    "actions": { "can_send": true, "can_archive": false }
  }
}
```

Edit with `PATCH /api/v1/messages/00000000-0000-4000-8000-000000000012` and body `{"version":1,"body":"const ready = false;","snippet_language":"typescript"}`. A successful changed edit returns 200 with the same identity and creation sequence, an edit timestamp, version 2 and the allocated change sequence. Delete with `DELETE /api/v1/messages/00000000-0000-4000-8000-000000000012?version=2`. A stale request to delete that still-live version 2 message with `version=1` returns 409.

```json
{
  "success": false,
  "error": {
    "code": "MESSAGE_VERSION_CONFLICT",
    "message": "This message changed. Refresh and try again."
  }
}
```

## 5. Socket.IO protocol

Use the common HTTP server and origin, `/socket.io` and the default namespace. Authenticate with the existing session cookie and pass the current synchronizer token as `auth: { csrf_token: string }` in the connect packet. Validate exact Origin on initial transport admission, including WebSocket upgrades. Reject missing or null Origin for upgrades. A same-origin polling GET may omit Origin. In that case require affirmative `Sec-Fetch-Site: same-origin` under the shared browser policy, and still require the session and CSRF proof before accepting application events. Apply Origin/fetch-metadata controls to polling POSTs and subsequent requests. Transport rejection may be a generic connection failure. Application handshake rejection uses `connect_error` with a safe message and `data: { code, retry_after_seconds? }` using the common auth/CSRF/rate/temporary-failure codes.

Each client command takes one object and requires an acknowledgement callback before work begins. Success is `{ success: true, data: T }`. Failure is `{ success: false, error: { code, message }, retry_after_seconds?: number }`, with the optional integer used for throttling. Send at most one acknowledgement per command. A missing callback, unknown event or extra arguments must cause no mutation. Budget malformed events. Server notices require no acknowledgement. Never expose room names, transport/session IDs or CSRF material in chat payloads.

| Event | Direction | Payload | Result |
| --- | --- | --- | --- |
| `chat:join` | Client → server | `{ channel_id }` | `{ channel: Channel, subscription_id: UUID }`. Check read scope and replace the socket's current chat subscription. A repeated join to the same live subscription returns its ID. Derive the room on the server from workspace and channel. |
| `chat:leave` | Client → server | `{ subscription_id }` | `{ subscription_id }`. Remove the matching subscription owned by this socket. A stale leave is a no-op. |
| `chat:send` | Client → server | `{ subscription_id, client_message_id, body, snippet_language? }` | `{ message: Message, created: boolean }`. Use the joined channel and the REST send use case. |
| `chat:edit` | Client → server | `{ subscription_id, message_id, version, body, snippet_language }` | `{ message: Message }`. Match the message to the joined channel and use the REST edit use case. |
| `chat:delete` | Client → server | `{ subscription_id, message_id, version }` | `{ message: Message }` with the current tombstone. The HTTP adapter maps the same service outcome to an empty 204. |
| `chat:changed` | Server → client | `{ channel_id, subscription_id, change_seq }` | Post-commit hint to authorized subscribers, including the originating socket if eligible. Trigger a changes read. |
| `chat:access_changed` | Server → client | `{ channel_id, subscription_id, state: "revoked" \| "refresh" }` | A content-free control notice. Evict the revoked subscription and clear scoped state on receipt. On refresh, reload detail and action eligibility before enabling writes. |
| `chat:session_ended` | Server → client | `{ code: "AUTHENTICATION_REQUIRED" }` | Best-effort notice followed by disconnect. Stop retries for the invalid session and clear private state. |

Every command checks the durable session, including leave and replay. Room membership is a routing hint. Recheck authorization against current server state. A missing/stale subscription uses `CHAT_SUBSCRIPTION_REQUIRED` with “Open the conversation again.” Conceal a message outside the joined channel. Use shared validation, visibility, conflict and retry errors. A failed join leaves the current subscription unchanged. Serialize per-socket subscription changes and capture the current subscription ID when a command is admitted. An admitted write may finish against its original scope if the database guard still permits it. Recheck access and subscription before returning protected data. The client ignores late acknowledgements for obsolete subscriptions.

### Delivery and recovery

1. Commit the message and change sequence atomically. Schedule post-commit publication before replying or acknowledging. A replay or no-op schedules no new publication. Send a durable success after rechecking access. Never wait for browser receipt or adapter confirmation.
2. Use rooms as candidate sets and gate each recipient at local enqueue. Deliver only the change hint. Recipients fetch current content, edits and tombstones through the authorized changes endpoint. Socket.IO may lose packets on disconnect. PostgreSQL is the recovery authority. [Socket.IO delivery guarantees](https://socket.io/docs/v4/delivery-guarantees/)
3. Register listeners before joining. While initial history loads, remember the highest hint sequence. After history, run changes from the returned checkpoint and rerun if a newer hint arrived. Advance the checkpoint only after applying the complete durable window. On reconnect use a fresh authenticated connection and join, with no automatic restoration of rooms or buffered commands. Resume from the last completed checkpoint if scope is still authorized. If it is missing or rejected, reset history and take a fresh checkpoint.
4. Reconcile on focus and at the fallback interval even without a hint. Coalesce triggers and consume one page at a time. This covers publisher failure, process restart and dropped hints. A missing acknowledgement is uncertain. Retry a send with the original ID through either transport after confirming access. For an edit/delete timeout, read current state first. REST fallback is available while the socket is down if REST confirms scope. Use bounded backoff for temporary failures. Discard queued commands on logout, access loss and scope changes.
5. Merge by durable message ID and newest version, and reconcile optimistic sends using the author's scoped client ID. Insert new messages after the history boundary. Update loaded items and skip isolated edits to messages below the loaded history. Keep the highest observed version while history reads overlap changes, or refresh before merging a stale older page. Clear body and snippet on tombstones. Reinitialize active history if the bounded merge buffer is exceeded.

Example `chat:changed` notification for the send above. Its subscriber then reads authorized changes.

```json
{
  "channel_id": "00000000-0000-4000-8000-000000000010",
  "subscription_id": "00000000-0000-4000-8000-000000000030",
  "change_seq": "7"
}
```

A command with a stale subscription receives this acknowledgement if its session is still live.

```json
{
  "success": false,
  "error": {
    "code": "CHAT_SUBSCRIPTION_REQUIRED",
    "message": "Open the conversation again."
  }
}
```

### Immediate access enforcement and cleanup

- Consume committed logout, password reset/change and rotation from Module 01, workspace exits and role changes from Module 02, and grant/lifecycle changes from Module 03. Index local subscriptions by internal session, user and scope. Revoke only affected subscriptions. Recheck effective project visibility after role changes and remaining DM participants' write eligibility after a departure. Archive preserves authorized reads and refreshes write flags.
- The durable gate denies protected operations and outbound enqueues after the relevant revocation commits, even if its notification is lost. For strict enqueue ordering, acquire compatible short workspace/project shared row locks in the approved order, then coordinate with Module 01's session-row guard that conflicts with revocation. Read current grants under those locks and check both expiry bounds and subscription generation at enqueue. Enqueue locally and synchronously while the gate is held. Never await network I/O or adapter delivery under a database lock. A packet already handed to the transport while authorized can arrive later. Apply the same gate to protected socket acknowledgements. Verify lock, runtime privilege and integration compatibility before delivery. [PostgreSQL row locking](https://www.postgresql.org/docs/18/explicit-locking.html)
- Use known expiry deadlines and bounded idle-socket revalidation for notice-loss convergence. Heartbeats, reconnects, recovery polling and notifications do not extend idle expiry. Fail closed when durable authorization cannot be verified. Stop delivery and require fresh authorization after a safe temporary failure or disconnect. Remove subscriptions, references, listeners, pending timers and temporary state on leave, disconnect, revocation, rotation or shutdown. [Security policy](../../SECURITY.md) · [OWASP WebSocket guidance](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html)

## 6. PostgreSQL schema and concurrency

Use `codesync`, application-generated UUIDs and an ordered migration. All fields are `NOT NULL` unless marked nullable. All FKs use `ON DELETE RESTRICT`. Existing parent keys come from [migration 003](../../database/migrations/003_workspaces.sql) and [migration 004](../../database/migrations/004_projects.sql).

| Relation | Columns | Keys and constraints |
| --- | --- | --- |
| `channels` | `id uuid`, `workspace_id uuid`, nullable `project_id uuid`, `type text`, nullable `name text`, nullable `name_key text COLLATE "C"`, nullable `dm_user_low_id uuid`, nullable `dm_user_high_id uuid`, `created_by uuid`, `created_at timestamptz DEFAULT now()`, nullable `archived_at timestamptz`, nullable `archived_by uuid`, `last_change_seq bigint DEFAULT 0`. | PK `id`, unique `(workspace_id, id)`. FK to workspace, composite workspace/project FK to `projects(workspace_id, id)`, and creator, archive actor and pair FKs to `users(id)`. Type CHECK limits values to `workspace`, `project`, `dm`. Project ID is present iff Project type. Named rows require a name and key and null pair fields. DM rows require two non-null ascending UUIDs and creator in the pair, with null name, key and archive fields. Archive fields appear together and archive time ≥ creation. Check name length/basic trim and nonnegative sequence. Partial unique indexes on `(workspace_id, name_key)` for Workspace, `(workspace_id, project_id, name_key)` for Project, and `(workspace_id, dm_user_low_id, dm_user_high_id)` for DM. |
| `channel_members` | `workspace_id uuid`, `channel_id uuid`, `user_id uuid`, `joined_at timestamptz DEFAULT now()`. | PK `(channel_id, user_id)`. Composite FKs to `channels(workspace_id, id)` and `workspace_members(workspace_id, user_id)`. The sole grant service holds the parent lock before insert and checks DM type and fixed-pair membership. Two grants on first creation, zero to two after exit/reopen. |
| `messages` | `id uuid`, `channel_id uuid`, `author_id uuid`, `client_message_id uuid`, nullable `body text`, nullable `snippet_language text`, `created_at timestamptz DEFAULT now()`, nullable `edited_at timestamptz`, nullable `deleted_at timestamptz`, `version integer DEFAULT 1`, `created_seq bigint`, `change_seq bigint`. | PK `id`. FKs to channel and stable user ID. Unique `(channel_id, author_id, client_message_id)` is the proposed dedupe scope across transports. Unique `(channel_id, created_seq)` and `(channel_id, change_seq)` index history and changes. Check `version >= 1`, `created_seq > 0`, `change_seq >= created_seq`, allowlisted language or null, and live body present with 1–4,000 characters and at most 8 KiB. Tombstones require null body/language. Edit time ≥ creation and deletion time ≥ creation and any edit time. |

Use catalog index `(workspace_id, created_at DESC, id DESC)`, grant index `(workspace_id, user_id, channel_id)`, and assess `(workspace_id, project_id)` for FK actions and scoped project lookup. Use the unique message indexes for keyset scans. Scope messages through their stored channel and bind workspace, project and DM authorization predicates before data is returned. Review plans and add indexes only for measured query needs.

- Use one checked-out client per use case. Resolve IDs as routing hints, lock workspace then project where required by the approved mutation protocol, then channel and message, with ascending IDs inside each lock class when taking several. Check current identity/session and scope under those guards. Coordinate session-row admission with Module 01. Verify no inverse acquisition of session and workspace/project locks in composition. Keep network calls outside the transaction.
- Under the channel lock, resolve send replay or check the current message version. Advance `last_change_seq` only for a changed write, on the same client. Inserts set both sequence fields. Edits and deletes keep creation sequence and replace change sequence. Use database time, bounded to preserve timestamp order. Roll back the counter and row together on failure. A retry after an uncertain commit uses the original send ID. Map timeouts/overflow to safe temporary failure and report saturation internally.
- Open/reopen a canonical DM under the workspace lock. The pair unique key provides a final concurrency constraint. On a concurrent uniqueness outcome, reload the authorized existing conversation through the same invariant checks. Delete active DM grants on the workspace exit transaction client before removing the parent membership. Cleanup failure rolls back the exit. Project channels need no persisted project grants because membership is inherited.
- Retain authorized archived history and tombstone identity under the proposed no-scheduled-purge policy pending Q05/Q07. Delete clears live body and language. Historical backups and copies already received follow their retention policies. Keep no edit revision store or chat logs with content. Any later approved purge must address both dedupe memory and cursor invalidation. Apply the daily encrypted backup and isolated restore controls. Invalidate active checkpoints on a restore that can rewind the stream, for example by rotating the existing cursor signing generation during restore. Document an additive migration, compatible app rollback and forward repair. [Database rules](../DATABASE_RULES.md) · [Security policy](../../SECURITY.md)

## 7. Frontend and UI behavior

Use `/channels` and `/channels/:id` under the protected shell. Share the workspace switcher, Inter typography, navy surfaces and professional teal accent for focus and primary actions. Check contrast with the actual tokens. Keep compact rows, usable target sizes, named controls and reduced-motion support. Use side-by-side navigation and conversation at wide widths, and a drawer or full-width conversation with a labeled back action at narrow widths. Restore focus after drawer close and keep the composer visible above the mobile keyboard. [Frontend rules](../FRONTEND_RULES.md) · [Shared styles](../../frontend/src/styles/global.css)

| Component | Behavior |
| --- | --- |
| `ChannelList` | Group permitted Workspace and Project channels. Show selection, read-only state, loading, empty, retry and load-more. Gate create by workspace/project policy. On deep links resolve detail through the API and validate scope before rendering. |
| `DirectMessages` | List visible DMs. Reuse the authorized workspace directory to pick a peer. Explain retained history when explicitly reopening and use a neutral label for an unavailable peer. |
| `ChatWindow` and `MessageHistory` | Show heading, scope, status and paged history. Preserve the scroll anchor while prepending. Follow new messages only near the end and provide an accessible “Jump to latest” control. Distinguish empty, pending and recoverable states. |
| `MessageComposer` | Labeled multiline input, text/snippet selector, send button and optional Ctrl+Enter or Cmd+Enter submit. Preserve standard Enter and input-method composition. Show validation, pending, failed and uncertain states. Keep retries and drafts in memory for the current scope. Disable writes after access loss or on a read-only conversation. |
| `MessageBubble` and `CodeSnippet` | Author label, timestamp, edited/deleted status and permitted author actions. Use text nodes and `pre`/`code` with bounded horizontal scrolling. Confirm deletion, refresh on a conflict and retain an edit draft in the current scope. Remove content on tombstone without shifting history order. |
| `ConnectionStatus` | Distinguish connecting, live, disconnected, reconnecting, unauthorized, read-only, temporary failure and expired session. Announce transitions concisely without reannouncing the entire timeline. |

Scope state and delayed work by identity, workspace, channel and subscription generation. Drop obsolete results and buffer entries. On logout, revocation or workspace switch, clear private DOM content, cached data, drafts and queued commands, and release subscriptions. Channel switches isolate old channel data and drafts. During unverified disconnection hide history until an authorized REST response or fresh join confirms scope. A known denial gets a generic unavailable state and safe navigation. Separate tabs/devices have independent drafts and subscriptions. Keep buffers bounded, use semantic controls and keyboard/focus behavior throughout, and use modest CSS motion with reduced-motion support. Presence, typing and search UI follow Q01.

## 8. Backend ownership and integration contracts

| Boundary | Responsibility |
| --- | --- |
| `backend/src/modules/channels/` | Routes wire shared middleware and operation schemas. Controllers map inputs, DTOs and outcomes. Services own policy, transactions, sequencing and post-commit outcomes. Repositories own tenant-scoped parameterized SQL. Express and Socket.IO reuse the same validators and use cases. |
| `backend/src/realtime/`, `app.ts` and `server.ts` | Compose sockets with the HTTP server and shared identity/scope services. Own transport ingress, subscription registry, acknowledgements, local publication, readiness and shutdown. Keep framework types out of use cases. |
| [Module 01](MODULE_01.md) | Owns verified identity, cookie, synchronizer token, idle/absolute expiry and durable revocation. Reuse its authorization and request a narrow transaction-bound session guard and post-commit session/user signals. Preserve peer-profile concealment. Strict live delivery stays gated until session coordination is verified. |
| [Module 02](MODULE_02.md) | Owns current workspace grants, directory and workspace lock. Compose DM cleanup on the existing exit transaction client before grant deletion. Current minimal directory projection supplies eligible peers and labels. A committed signal drives eviction. |
| [Module 03](MODULE_03.md) | Owns project visibility and write eligibility. Reuse `checkVisibility`, `requireWriteEligibility` with the transaction client and committed access changes. Preserve role inheritance, project archive and workspace-first locking. [Module 03 operations](../MODULE_03_OPERATIONS.md) |
| SPA, API and database | Place the feature in `frontend/src/features/channels/`, reusing the shared HTTP/CSRF layer and theme. Reuse server cursor infrastructure. Register [OpenAPI](../openapi.yaml) and migrations after approval. |

Use narrow public interfaces for cross-module calls. Centralize rules in scoped services, with repositories and transport adapters behind those boundaries. Compose the cleanup and access-change handoffs at application assembly. Upstream modules supply existing seams but chat-specific wiring and strict recipient gating still require verification. Chat supplies no analytics or GitHub provider integration.

- **Initial single instance.** Use PostgreSQL for history and sessions, and bounded in-process subscription/rate/expiry state. Share the HTTPS/WebSocket-capable proxy and the Vite dev proxy. Track redacted publish failures, reconnects, latency and pool pressure. At shutdown stop admission, drain bounded in-flight work, disconnect sockets, remove timers/listeners and close the pool. Durable recovery handles process failure without another broker or outbox.
- **Conditional multiple instances.** Share PostgreSQL session and history authority and compatible signing/cursor configuration. Approve an adapter before scale-out. Use session affinity if polling is enabled, or approve a WebSocket-only profile. Distribute committed access-change and message hints and gate delivery on each receiving socket's owning instance. Require shared rate and connection budgets. Test cross-node revocation, adapter partitions, rolling restarts and recovery. [Socket.IO multi-node deployment](https://socket.io/docs/v4/using-multiple-nodes/)

## 9. Security and proposed operational limits

Protect every entry point against guessed IDs and scope substitution. Use exact origins, trusted proxy configuration, HTTPS, CSP and shared CSRF/credentials handling. Apply strict allowlists to all payloads and bind all SQL values. Render messages, snippets and names with contextual text encoding. Do not execute snippets, inject raw HTML or infer URLs from chat text. Logs and telemetry may contain request/correlation ID, safe route/event name, outcome, duration and approved audit identifiers. Exclude message/snippet content, body-derived values, search terms, peer private fields, credentials, cookies, token material, raw cursors and session identifiers. Use least-privilege grants with no runtime DDL or ordinary hard-delete grants for channels/messages. [Security policy](../../SECURITY.md) · [Backend rules](../BACKEND_RULES.md)

Apply proposed Q07 bounds below and existing network and tenant budgets with a shared bounded limiter across transports and tabs. Do not accumulate work in unbounded queues.

| Resource | Proposed starting limit |
| --- | --- |
| Payload | 12 KiB REST JSON body, matching the shared parser, and 12 KiB Socket.IO packet including envelope. Both wire and decoded field limits apply independently, including when escaping expands JSON. Reject binary chat events. Transport caps can close oversized frames before an application error. |
| Admission | 30 socket connect attempts per minute per trusted network key, eight chat sockets per authenticated user and one chat subscription per socket. |
| Commands and mutations | 120 socket command attempts per minute per user. 60 message mutation attempts per minute per user/workspace across REST and sockets, including replays. 10 create/archive/open attempts per minute per user/workspace. |
| Reads | 120 chat reads per minute per user/workspace. History and changes use 25 default and 100 maximum. Cursor lifetime 24 hours. One request at a time per active conversation view's history or changes workflow. |
| Recovery and expiry | 5-second command acknowledgement timeout. Temporary failure backoff with jitter up to 30 seconds, respecting longer retry delays. Recheck active conversations on focus and every 15 seconds while visible. Revalidate idle sockets on a bounded schedule of at most 15 seconds and at known expiry deadlines. |
| Transactions and fan-out | Use existing bounded pool, 1-second lock and 3-second statement limits for chat. Coalesce pending hints and bound local fan-out concurrency within the pool budget. Drop recoverable hints under saturation and recover through authorized reads. |

## 10. Conditional Q01 contracts

If literal search is approved, expose `GET /channels/:id/messages/search?q=...&limit=...&cursor=...` with the same session and visibility contract as history. Require `q` trimmed and NFC-normalized to 2–80 code points. Use case-insensitive literal matching after NFC normalization of the current body and query, including snippet text. Treat percent and underscore as text. Exclude tombstones, order by `created_seq DESC` within a fixed initial high-water bound and bind the signed cursor to the normalized query. Return 200 `Page<Message>` or common errors. Use a maximum of 50 results per page and 10 searches per minute per user/workspace. Bound query time and verify realistic plans before choosing indexes. The UI debounces by 300 ms, clears stale scope/results, provides loading/empty/retry states and refreshes results after relevant changes. Richer and full-text search require separate approval.

If presence is approved, track whether a verified user has at least one eligible socket subscribed in the conversation. Keep counts internal, signal online at the first and offline at the last. If typing is approved, expire each socket's typing flag after five seconds or on send, leave, disconnect or revocation. Aggregate by user across tabs. Typing is available only for writable conversations. Gate recipients as with core notices. Expire stale client indicators and clear them on reconnect or scope change.

| Conditional event | Direction | Payload and behavior |
| --- | --- | --- |
| `chat:presence:list` | Client → server | `{ subscription_id, limit?, cursor? }`. Success `Page<{ user_id: UUID }>`, ascending ID and cursor scoped to the subscription. Return current eligible users. Refresh on reconnect. |
| `chat:presence` | Server → client | `{ channel_id, subscription_id, user_id, online: boolean }`. Recompute presence on publication and remove state on access change. No global presence, counts or last-seen timestamps. |
| `chat:typing:set` | Client → server | `{ subscription_id, typing: boolean }`. Success `{ typing: boolean }` for that socket. Current send eligibility required. Allow 12 attempts per minute per user/conversation. |
| `chat:typing` | Server → client | `{ channel_id, subscription_id, user_id, typing: boolean }`. Auto-clear on the client after five seconds if no new true notice arrives. |

Use common event validation, authorization and throttling errors. Expose UI controls and register routes/events only for approved features. Keep announcements for transient indicators concise.

## 11. Acceptance and test evidence

Use synthetic fixtures, Vitest for domain rules, Supertest and real Socket.IO clients with disposable PostgreSQL, coordinated competing transactions for races, and component/browser coverage for user-visible behavior. Record environment, commands, expected and actual results, fixture size and defect owner.

| ID and layer | Scenario and measurable outcome |
| --- | --- |
| M07-01 Unit | Cover every permission combination, including workspace inheritance, another project's Lead, admin outside a DM pair, departed participant, archived parent and nonauthor mutation. Test UUIDs, normalization, code whitespace, payload limits, cursor scope and no-op edits. |
| M07-02 REST | Create and browse Workspace and Project channels, open a DM, read detail/history, archive, send, edit and delete. Check response shapes, no-store, Location where defined, tombstones and durable rows. Reject malformed or oversize inputs and missing cookie/CSRF or disallowed Origin. |
| M07-03 Socket | Join, replace and leave. Cover unknown events, missing acknowledgements, invalid origin/token and mismatched subscriptions. Verify success/error envelopes and one post-commit hint per changed operation. Rollback produces zero rows, notifications and success acknowledgements. |
| M07-04 Database and concurrency | Race reversed DM opens and assert one pair and two grants. Race 20 identical sends across REST/socket and assert one row, one sequence allocation and one canonical ID. Concurrent unique sends yield distinct positions. The same client ID works in separate channel or author scopes. |
| M07-05 Paging | Seed at least three pages with tied timestamps. Interleave sends, edits/deletes and page reads. Assert stable order, no duplicate IDs and convergence to committed versions/tombstones. Reject tampered, expired and cross-scope cursors. |
| M07-06 Mutation races | Race edit/edit, edit/delete, archive/send and workspace exit/chat send in both lock orders. Check version conflict, archive-first blocking, and full rollback on cleanup failure. |
| M07-07 Isolation | Guess foreign workspace/channel/message/recipient IDs, reuse cursors, join hidden rooms and read another pair's DM. Verify uniform concealment and zero unauthorized data, rows or live hints. |
| M07-08 Revocation | Test logout, password reset/change, expiry, workspace exit, project grant removal and role loss with active sockets. Drop committed notices. Confirm no later protected enqueue or newly authorized operation after durable revocation, eviction within the reconciliation bound, unaffected grants and read-only authorized archive history. Test DM reopen after rejoin. |
| M07-09 Recovery and devices | Use two tabs and a separate browser session. Drop an acknowledgement, a hint and the connection around committed writes. Restart the server with the database intact. Retry a send and verify one row and one rendered bubble per view. Converge to the edit/tombstone. With no later hint, recover within one fallback interval plus the successful change-read time in normal local conditions. |
| M07-10 UI and content safety | Test keyboard, focus, status announcements, contrast and reduced motion at narrow and wide widths. Switch scope during delayed requests and verify that old data does not reappear. Exercise safe code rendering, mobile composer, scroll anchoring and redaction of content and credentials. |
| M07-11 Performance | Under normal local network, measure sender submit to visible message in a second authorized browser. Verify visibility within one second (PDF p. 43). Record per-sample latency, p95, commit and recovery timing. Proposed fixture uses at least 30 chat samples, the local CRUD target of p95 below 500 ms at 30 concurrent clients, and separate hot-channel contention measurements. |
| M07-12 Migration and operations | Apply fresh and previous-schema upgrades, verify constraints and actual runtime grants, review plans and prove isolated restore and bounded shutdown. Test proxy Origin checks and limits. If scaled, exercise cross-node authorization, affinity if polling, partitions and reconnect recovery. |
| M07-13 Conditional Q01 | Search stays literal and scoped, excludes tombstones and obeys limits. Presence/typing handle tabs, expiry, revocation and audience correctly. In a core-only release, deferred UI and routes/events are absent. |

## 12. Implementation completion checklist

- [ ] Record Q01–Q05, Q07/Q09 and explicit Module 07 Phase 3 approval. Freeze approved REST/OpenAPI and socket contracts, authorization matrix, retention and integration boundaries.
- [ ] Verify shared session and scope guards, workspace exit cleanup and project archive checks against the actual dependency implementations. Prove revocation with and without notifications.
- [ ] Review the additive migration, runtime grants, fresh and populated upgrade, bounded query plans and rollback or forward repair. Preserve durable data across a compatible app rollback.
- [ ] Deliver authorized REST flows and shared messaging services. Verify status codes, dedupe, versions, scoped pagination and errors through normal entry points.
- [ ] Deliver realtime publication and reconnect reconciliation. Validate admission, expiry, cleanup and committed changes despite publication or acknowledgement failures.
- [ ] Deliver accessible, responsive UI and scope cleanup, with conditional controls enabled only after approval.
- [ ] Run formatting, lint, strict type checks, unit/API/socket/browser tests, production build, and applicable dependency, secret and static scans. Review accessibility, tenant isolation, applicable ASVS evidence and the one-second local delivery target.
- [ ] Demonstrate staging proxying, health, monitoring, backup and isolated restore, and obtain peer review and separate release approval. [Development workflow](../../DEVELOPMENT_WORKFLOW.md)

## 13. Remaining owner decisions

| Decision | What carries forward | Proposed Module 07 approval |
| --- | --- | --- |
| Q01 · Release classification | PDF pp. 19, 20, 42 and 49 conflict on indicators and search. GitHub linkage is governed by its owning modules. | Defer presence, typing and search initially, or name the conditional features to ship. Approve literal conversation search before enabling it. |
| Q02 · REST and Socket.IO | The PDF fixes GET/POST `/channels` and PATCH/DELETE `/messages/:id`. The history GET is incomplete and the event contract is missing. Module 02 approval applies to its own resources. | Approve the routes, scope transport and socket commands above, including content-free hints and durable REST reconciliation. |
| Q03 · DTOs and paging | Shared envelopes, UUIDs and bounded cursor conventions carry forward. Module 03 approval governs its own API. | Approve projections, list filters, sequence and version fields, history/changes windows and chat errors. |
| Q04 · Authorization and integrations | Modules 01–03 establish verified sessions, current workspace/project permissions and archive guards. The chat implementation and cross-module handoffs are gated. | Approve inherited named-channel access and create/archive roles, participant-only DM access, strict recipient/session revocation gates, minimal identity projections and transaction-bound workspace exit cleanup. |
| Q05 · Integrity and lifecycle | The PDF requires dedupe and restrictive same-scope integrity. Upstream project archive and lock ordering carry forward. | Approve per-channel/per-author dedupe with first-payload wins, one pair per workspace, explicit caller-only DM reopening with retained history, read-only archives, versioned tombstones and no scheduled purge pending retention approval. |
| Q07/Q09 · Operations and verification | Shared security and local one-second delivery targets carry forward. Module 04/05 approvals apply to their respective scopes. | Approve chat limits, retention, audit ownership, browser/accessibility and load fixtures, and recovery targets. Keep initial deployment single-instance. Review adapter selection and scaled deployment separately. |

The [decision log](../ASSUMPTIONS_AND_QUESTIONS.md) records the approved core choices. Local verification used PostgreSQL 17 and two Chromium-based browser contexts. Thirty send-to-visible samples measured 105 ms p95 and 107 ms maximum. Thirty concurrent history requests measured 79 ms p95. An isolated restore preserved a deleted-message tombstone and its conversation sequence. Staging proxy verification and release approval remain pending.
