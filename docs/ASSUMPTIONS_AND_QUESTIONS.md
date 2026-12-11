# Assumptions and questions

Use the [architecture PDF](../Codesync%20sys%20arch.pdf) for product scope. Treat each open item as a decision for the owner. Block the affected implementation until the decision is recorded. The overall Phase 4 start also requires explicit Phase 3 approval.

## Confirmed directives and proposals

- The owner requires TypeScript for both apps. The PDF's JavaScript filenames and shell examples will be adapted to TypeScript and reviewed package scripts in Phase 4.
- The PDF scopes the MVP to nine modules. UI references inform layout. The text defines feature scope. Underlying security and accessibility controls apply to every shipped flow.
- Proposed engineering choices for approval include the release lines in [the architecture](../ARCHITECTURE.md), the same-origin deployment with one initial backend instance described in the PDF, and OWASP ASVS 5.0.0 Level 2 as a release verification target. PostgreSQL provider availability is still open.

## Open decisions

### Module 01 owner approvals

- On 2026-12-09, the owner approved Phase 3 for the Module 01 foundation and the Module 01 portions of Q03, Q04 and Q07 in the implementation conversation. The approved contracts include the uniform registration receipt, resend verification, reset confirmation, password change, current account/session summary, allowlisted profile editing, and the documented session and CSRF behavior.
- The owner approved concealing peer profiles and making project, contribution and activity data unavailable until their owning modules are implemented. Live socket revocation is deferred to Module 07. Module 01 revokes sessions in PostgreSQL.
- The owner approved the editable GitHub profile URL. Verified identity linking and the associated credential, callback, view and disconnect contracts are deferred to Module 05 integration under Q01/Q06. The approval applies only to Module 01.

### Module 02 owner approvals

On 2026-12-09, the owner approved Phase 3 and the following Module 02 portions of Q02, Q04, Q05 and Q07 in the implementation conversation.

- **Q02.** Adopt the explicit nested membership, team and invitation routes in the Module 02 specification, retain the five complete PDF routes, and embed scoped activity by request. Approve the ownership transfer variant, editable name and slug, optional team description, and signed pagination at 25 items by default and 100 maximum.
- **Q04.** Approve the Owner/Admin/Member matrix, including manager grant ceilings, current-member access to basic teams and minimal rosters, Owner/Admin activity, and uniform concealment. Preserve Module 01 peer-profile behavior.
- **Q05.** Approve Owner promotion, self-service leave and atomic transfer, workspace-first locking, invitation reissue and terminal revocation, issuance authority rechecks, recipient and issuer invalidation, scoped composite foreign keys, and restrictive team deletion.
- **Q07.** Approve a configurable 72-hour invitation expiry and 60-second workspace/recipient cooldown. Allow 5 workspace/recipient, 10 manager and 30 workspace attempts per rolling 15 minutes. Reuse the shared SMTP configuration and distinguish failed or uncertain delivery from durable invitation state. Keep terminal invitations for 30 days and the approved activity projection for 90 days by default.
- **Verification boundary.** Module 02 supplies authoritative current membership and a committed access-change handoff. Cross-module project, socket, channel and analytics verification belongs to Modules 03, 07 and 08.

### Module 03 owner approvals

- On 2026-12-09, the owner authorized starting Module 03 in the implementation conversation.
- On 2026-12-10, the owner explicitly approved the standalone Module 03 baseline in the implementation conversation. Q03 approves the proposed API, explicit workspace scope, routes, DTOs, validation, filters, paging and safe errors. Q04 approves the authorization matrix, role inheritance, creator lead assignment, grant ceilings and lead continuity. Q05 approves the work and milestone lifecycles, date rules, constraints, lock order, membership cleanup and archive protection.
- The approved baseline excludes optional milestone descriptions, deletion and task associations. Ordinary workspace exit that would remove the last eligible lead of an Active project returns `MEMBERSHIP_DEPENDENCY`; the Workspace Owner can appoint a replacement first. Existing identity revocation continues to take effect immediately. Integrations with unavailable owning modules remain gated.

| ID | Source | Owner decision needed |
| --- | --- | --- |
| Q01 | pp. 5–6, 13–14, 19–20, 42, 49 | Confirm whether GitHub account linking and chat presence, typing and basic search are core. They appear in FR-01 or FR-08 and also under advanced delivery. Confirm basic versus full-text search. Session/CSRF tests and a keyboard Kanban move remain baseline security/accessibility verification. |
| Q02 | pp. 9–10, 20, 38, 40 | Approve full workspace member role/removal paths and the chat history route. The PDF prints `PATCH /workspaces/:id/me`, `DELETE /workspaces/:id/m` and an incomplete chat history GET. Define contracts for invitation issuance, workspace/team browse and management, DM creation, message send/search and Socket.IO events/acknowledgements. |
| Q03 | pp. 7–8, 11–14, 15–18, 21–22, 37–40 | Approve contracts for profile settings/project/contribution views, milestone creation/listing, repository listing/branches/commits, task detail and review queue, and how review metrics are exposed. Confirm DTO fields, filter semantics, stable cursor ordering, and resource concealment policy. |
| Q04 | pp. 6–22, 28–30, 44 | Confirm the full action/resource matrix. Resolve owner versus admin inheritance, admin project access without project membership, who may invite or grant each role, lead and reviewer overlap, peer profile visibility, DM boundaries, and effects of project archive and membership removal on history and live delivery. |
| Q05 | pp. 9–16, 19–20, 28, 32–36 | Approve lifecycle and integrity rules. Confirm invitation expiry/reissue and role changes, supported transitions and reopen behavior, sprint overlap, past deadlines, task/message deletion visibility, DM uniqueness, record retention and cross-scope foreign-key design. |
| Q06 | pp. 13–18, 23, 28, 44, 48 | Confirm GitHub App ownership, organization/install authorization and repository sharing across workspaces, minimum permission/event matrix, identity linking and token refresh/revocation, webhook retry/dead-letter limits, and handling of unknown outcomes for review writes. |
| Q07 | pp. 5, 9, 24, 43–44, 48 | Confirm session idle/absolute timeouts, email verification/reset/invite expiry, allowed origins, endpoint rate limits, SMTP and hosting providers, operational owners, audit/payload retention, and recovery time and recovery point objectives. |
| Q08 | pp. 21–22, 36, 42 | Confirm eligible open statuses, date/filter defaults, historical treatment of deleted tasks, and how partial GitHub identity coverage should be surfaced. The PDF defines the core project-progress and team workload formulas. |
| Q09 | pp. 25–26, 43, 47–49 | Approve supported browsers/viewports, accessibility verification scope, performance fixture and measurement environment, and release evidence owners. Confirm the proposed ASVS Level 2 target and staged rollout requirements. |
| Q10 | pp. 23–24, 41, 48 | Approve the source repository/remote and deployment target. This working directory was supplied with the PDF and no root `.git` directory. Confirm the runtime/database compatibility choice with the target host during foundation. |

### Module 04 owner approvals

On 2026-12-10, the owner explicitly approved Phase 3 and the complete [Module 04 baseline](modules/MODULE_04.md) in the implementation conversation. The owner delegated selection of Q07–Q09 operational and verification defaults for this module.

- **Q03.** Approve explicit collection scope, task/sprint detail and paged task-event routes, DTOs and action flags, lowercase values, validation, filtering, version transport, placement, cursor semantics and safe errors.
- **Q04.** Approve manager inheritance, current-assignee field permissions, assignee eligibility, retained history visibility, archive and Closed restrictions, and the transaction-bound pre-removal cleanup callback.
- **Q05.** Approve task defaults, status transitions and reopening, soft deletion, independent sprint membership, sparse ranks and optimistic versions, calendar overlap, one Active sprint, atomic closure with frozen counts, and restrictive scoped FKs.
- **Q07.** Retain transition history with no automatic purge. Retain redacted security audit records for 90 days in the deployment log sink. Reuse the shared network, principal and workspace rate budgets and their bounded key store. Set a 1-second lock timeout and a 3-second statement timeout, with a transaction-local cap of 5,000 rows in any closure, cleanup or column rank batch. Return a temporary service error and roll back when a limit is exceeded. Use no automatic write retries.
- **Q08.** Expose authorized task and completion facts to Module 08. Preserve deletion metadata and defer historical eligibility of deleted tasks to Module 08. Project progress remains owned by Module 08.
- **Q09.** Verify WCAG 2.2 AA workflows with keyboard, focus, reduced motion and 375/1280-pixel layouts in Chromium. Measure local CRUD p95 against 500 ms with 30 concurrent clients and a representative 500-card project. Record closure and repack timings. Require dependency and secret scans, applicable ASVS 5.0.0 Level 2 evidence, and staged smoke and isolated restore evidence before production release. Use daily encrypted backups and record restore duration and recovery point in the staged drill.

### Module 05 owner approvals

On 2026-12-11, the owner explicitly approved Phase 3 and the standalone [Module 05 baseline](modules/MODULE_05.md) across its eight phases in the implementation conversation.

- **Q03–Q05.** Approve the standalone MVP paths, scoped DTO and authorization rules, repository lifecycle, database constraints and durable processing design. Conditional routes and features remain disabled, including local unlinking and separate sync-status or PR-detail endpoints.
- **Q01/Q06.** Approve selected-repository personal GitHub App installations and proof-only OAuth. Organization installations, durable GitHub identity linking, user-token storage, review permissions and review-event subscriptions remain outside this baseline.
- **Q07/Q09.** Approve the proposed operational limits and delegate unspecified verification defaults within existing security and engineering standards. Live verification requires an isolated GitHub App.
- **Q08 and integration boundary.** Gate Module 06 and Module 08 until their owning contracts are approved. Periodic missed-event reconciliation and the retry dashboard remain advanced.

### Module 06 owner approval

On 2026-12-11, the owner explicitly approved Phase 3 for the [FR-07 MVP](modules/MODULE_06.md), the proposed Module 06 contracts under Q01 and Q03–Q09, and the required Module 01 and 05 extensions in the implementation conversation. The owner delegated secure defaults and approved local fixtures with mocked GitHub responses while isolated GitHub verification is pending.

- **Q01/Q06.** A separate session-bound PKCE intent uses the existing GitHub App callback. Store expiring user access tokens with AES-256-GCM and bind them to the immutable GitHub account and credential generation. Require explicit reauthorization at expiry. Leave refresh tokens unstored. Module 05 installation tokens keep Pull requests read even when the App registration grants Pull requests write. Process signed review and user-authorization-revoked deliveries. Use authoritative, bounded review reads. Preserve possible GitHub side effects as unknown unless there is attributable evidence.
- **Q03/Q04/Q05.** Implement the queue, five PDF routes, active assignment removal and actor-owned receipt lookup. Embed the bounded roster, PR detail, actions, coverage, and unresolved references in the review-history response. Use up to ten active assignments per PR, three in queue previews, and project membership cleanup. A manager may remove an eligible assignment through the idempotent DELETE. Retain provider-confirmed history during archive while current repository and project authority permit it. Suspend interactive writes and live diff reads on archive. Omit optional conversation history, assignment intervals, and separate provider reviewer requests.
- **Q07/Q08.** Set a 30-second dispatch fence and never resend after committed dispatch intent. Use five bounded read attempts for evidence-based reconciliation. Protect unresolved and terminal submission keys indefinitely in the initial operational journal. Use a 16 KiB body, 64 KiB per displayed patch, 256 KiB patch content per result, and four 100-review pages for initial history coverage per comparison. Use Module 05 access gates and rate limits. Review coverage becomes stale after 24 hours without qualifying observations. Expose scoped facts to consumers with an explicit partial/unavailable indicator.
- **Repository verification.** The queue uses local Module 05 evidence no older than 60 seconds. The worker performs at most one access-only check every three seconds for a linked repository with PRs. Access verification may run for archived projects so current authorization can be checked before presenting stored history.
- **Q09.** Use WCAG 2.2 AA as the target and exercise keyboard navigation, reduced motion, and 375/1280-pixel Chromium layouts. Use synthetic local fixtures for PostgreSQL, transport, browser, and concurrency evidence. Use the isolated GitHub App, repository and accounts for separate provider validation before production activation.

### Module 07 owner approval

On 2026-12-11, the owner explicitly confirmed the [FR-08 core](modules/MODULE_07.md) and Q01–Q05, Q07 and Q09 in the implementation conversation. This approval includes the required Modules 01–03 handoffs and Socket.IO dependencies. Use the proposed REST and socket contracts, restrictive tenant relationships, caller-only DM reopening with retained history, versioned tombstones and no scheduled purge. Deliver on a single instance with bounded local subscriptions, durable REST reconciliation and the one-second local delivery target. Presence, typing, search and multi-instance infrastructure remain deferred.

When an item is resolved, record the approved behavior, date and source here and update affected architecture, security, API and tests.
