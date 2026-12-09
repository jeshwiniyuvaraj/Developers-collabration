# Module 05 — GitHub Repository Integration & Sync

[Module overview](MODULE_OVERVIEW.md) · [Architecture PDF](../../Codesync%20sys%20arch.pdf#page=13), pp. 13–14, 23, 27–28, 33–34, 39, 42, 44 and 47–49 · FR-05

## Purpose and boundary

Connect existing GitHub repositories to authorized projects and keep repository, commit and PR metadata synchronized. GitHub is the source of truth. This module owns GitHub App installation, shared provider transport and webhook processing. Module 01 owns verified user identity links, and Module 06 owns reviewer assignments and review actions/history.

## Functionalities and submodules

| Submodule | Workflow and responsibilities |
| --- | --- |
| GitHub App connection | Start the approved connect flow, verify the callback, resolve allowed installations and repositories, and let a lead link an existing repository to a project. Use Module 01 for local user-to-GitHub identity links where applicable. |
| Repository browsing | Provide repository details and browse files, branches, commits and pull requests with scoped pagination and rate-limit handling. |
| Initial and webhook sync | Import metadata after linking. Verify webhooks against the raw body, deduplicate provider delivery IDs, upsert by GitHub identifiers, and process/retry failed deliveries through a bounded database-backed worker. Route review events to Module 06. |

**Advanced delivery.** Background reconciliation for missed events and a sync retry dashboard (pp. 14, 49). Durable processing and bounded retries for received deliveries are core.

## Inputs and outputs

- **Inputs** include session, workspace/project scope, approved callback parameters, `installation_id`, `github_repo_id`, branch/path, cursors, and signed GitHub event payloads with delivery ID and event type.
- **Outputs** include authorized repository and browse DTOs, sync state and last sync time, durable processing outcomes, stable local PR IDs and provider-capability handoffs, and scoped commit/PR projections.

## API requirements

| Method | PDF path | Operation |
| --- | --- | --- |
| GET | `/github/connect`, `/github/callback` | Start and complete the applicable approved GitHub connection flow. |
| POST | `/repositories` | Link an authorized GitHub repository to an eligible project. |
| GET | `/repositories/:id`, `/repositories/:id/files`, `/repositories/:id/pulls` | Read repository details, browse files or list PR metadata. |
| POST | `/github/webhooks` | Authenticate an event and register its durable delivery for processing. |

Q03 governs repository listing, branches and commit history paths/DTOs. Q06 governs App ownership, installation scope, credential lifecycle, permission/event matrix, repository sharing and retry limits. Confirm archive and revocation effects in Q04–Q05.

## Database requirements

Own `github_installations` with workspace FK and unique provider installation ID, `repositories` with project and aligned installation, `commits` keyed by repository and SHA, `pull_requests` with repository-scoped number, and `webhook_deliveries` keyed by provider delivery ID. Store the PDF sync, commit and PR author/state/timestamp data, and delivery status, event, payload and receive time under approved retention. Scope repository lookups and index pending delivery queries. Reference user identity through Module 01.

## Frontend requirements

Build RepositoryList, FileBrowser, CommitHistory and PullRequests under `/repositories` and `/repositories/:id`. Provide a scoped repository picker, branch/path navigation and paging. Show initial or stale sync, missing repository, revoked access and rate-limit recovery. Route detailed review workflows to Module 06.

## Backend requirements

Own the GitHub adapter and connect/callback routing. Delegate verified identity-link policy and storage to Module 01. Use installation-scoped credentials for repository reads. Mount the raw webhook route before JSON parsing. Validate signature, event and installation before durably registering the delivery. Bound processing and retries, honor upstream pagination and rate-limit reset, keep network calls outside database transactions and record redacted outcomes. Mirror upstream PR state.

## Dependencies and handoffs

[Module 01](MODULE_01.md) supplies identity, [Module 02](MODULE_02.md) tenant scope, and [Module 03](MODULE_03.md) project scope and write eligibility. Requires approved GitHub App test access. Provide scoped PR resolution and transport to [Module 06](MODULE_06.md). Send synchronized review events to its service through composition. Provide scoped contributions to Module 01 and source rows/freshness to [Module 08](MODULE_08.md).

## Security and acceptance

Validate state, callback targets, provider data and repository paths. Use fixed upstream destinations, verified TLS and least-privilege credentials. Compare the raw-body HMAC in constant time and restrict stored webhook payload access. Protect App private keys, user credentials and webhook secrets.

Demonstrate install → link → initial sync → webhook update and authorized browsing. Reject bad signatures, foreign project/installations and unauthorized repo IDs. Verify duplicate delivery/retry leaves stable row counts and exercise revoked installations, missing repos, upstream throttling and recoverable worker failures.
