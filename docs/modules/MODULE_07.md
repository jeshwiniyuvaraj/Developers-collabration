# Module 07 — Real-Time Team Communication

[Module overview](MODULE_OVERVIEW.md) · [Architecture PDF](../../Codesync%20sys%20arch.pdf#page=19), pp. 19–20, 23, 27–30, 35, 40, 42–44 and 47–49 · FR-08

## Purpose and boundary

Own workspace/project channels, direct messages, durable chat history and live Socket.IO delivery. Module 01 supplies session policy, Module 02 supplies current workspace scope, and Module 03 supplies project scope. This module enforces those decisions at channel, DM and socket boundaries.

## Functionalities and submodules

| Submodule | Workflow and responsibilities |
| --- | --- |
| Channels and direct messages | Browse and create permitted channels, open approved DMs, and join only rooms allowed by current membership and channel/DM policy. |
| Messages and snippets | Send messages and formatted-as-text code snippets. Persist and deduplicate by client message ID before broadcast and acknowledgement. Allow only the current author to edit/delete their message in an authorized context. |
| History and reconnect | Page through authorized history. On reconnect, re-check access, fetch missed messages and reconcile duplicate live/history results by stable ID. Revoke affected room access promptly after membership or session changes. |
| Presence, typing and search | Track presence from socket counts, let typing expire, and provide scoped message search under the approved release classification. FR-08 includes presence, typing and search. Page 20 labels presence, typing and full-text search advanced. Q01 resolves the classification and search depth. |

**Advanced delivery.** Full-text and richer message search (pp. 20, 49). A shared Socket.IO adapter and shared session integration apply when multiple instances are required (p. 49).

## Inputs and outputs

- **Inputs** include session and handshake origin, workspace/project/channel or participant scope, `channel_id`, body, `client_message_id`, `snippet_language`, target message ID, history cursor and approved search/indicator inputs.
- **Outputs** include permitted channel and DM lists, paginated history, durable acknowledgement, authorized room updates, reconnect recovery and approved presence/typing/search results.

## API requirements

| Method | PDF path | Operation |
| --- | --- | --- |
| GET, POST | `/channels` | List or create permitted channels. |
| PATCH, DELETE | `/messages/:id` | Edit/delete an authorized author's message. |

Page 20 prints an incomplete history GET. Q02 governs its path, DM creation, send/search and Socket.IO event/acknowledgement contracts. Q04–Q05 govern DM scope/uniqueness, archive and revocation effects, and edit/deletion visibility.

## Database requirements

Own `channels` with workspace, optional aligned project, type and name, `channel_members` keyed by channel and user, and `messages` with channel, author, client ID, body, snippet language and create/edit/delete timestamps. Enforce a unique client-ID deduplication key at approved scope. Use deterministic scoped history ordering by time and unique message ID. Apply approved DM and deletion constraints.

## Frontend requirements

Build ChannelList, ChatWindow and DirectMessages under `/channels` and `/channels/:id`. Provide an accessible composer, snippets, paginated history, send/retry feedback and connection status. Merge acknowledged and live messages without duplicates and clear subscriptions and private state on scope change. Add indicators/search when approved.

## Backend requirements

Authenticate handshakes with current sessions and exact origins. Recheck room scope at joins, protected events, history reads and revocation. Share message write rules across REST and Socket.IO. Validate and persist before publishing and acknowledging. Recover missed history on reconnect. Bound payloads, history, event rates and, when approved, transient indicator state.

## Dependencies and handoffs

[Module 01](MODULE_01.md) supplies session and revocation policy. [Module 02](MODULE_02.md) supplies workspace membership, and [Module 03](MODULE_03.md) supplies project membership and lifecycle. Socket.IO runs behind the common HTTPS origin and WebSocket-capable proxy. Chat has no analytics source requirement in the PDF.

## Security and acceptance

Demonstrate join → send → persist → broadcast → acknowledge, author-only edits/deletes, and authorized reconnect/history in channels and DMs. Test empty messages, unauthorized rooms and peer mutations, repeated client IDs, revoked membership/sessions, and safe snippet rendering. Verify retries create one persisted message, reconnect restores missed history, removal stops protected delivery, and normal local test messages become visible within one second.
