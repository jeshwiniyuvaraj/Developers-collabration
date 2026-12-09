# CodeSync four-day module implementation plan

**Status** The owner approved the standalone Module 01 foundation and contracts. The broader program remains a plan. The owner confirmed one developer and a hard four-day deadline. The [CodeSync System Architecture PDF, v1.0](../Codesync%20sys%20arch.pdf), pp. 1–50, is the product source. This plan keeps all nine functional requirements and groups Authentication & Authorization and User Profile Management into one delivery module. It keeps distinct owners for GitHub identity linking and repository installation, repository browsing and code review, and project/task writes and analytics. The stack is a React/TypeScript SPA, Express/TypeScript modular monolith, and PostgreSQL, with Socket.IO, GitHub App/REST and SMTP.

## Scope and requirement mapping

| Day | Delivery module | PDF coverage |
| --- | --- | --- |
| 1 | M1. Identity, Access & User Profiles | FR-01 and FR-02, pp. 5–8, 42 |
| 1 | M2. Workspaces, Teams & Membership | FR-03, pp. 9–10, 42 |
| 2 | M3. Projects & Milestones | FR-04, pp. 11–12, 42 |
| 2 | M4. Tasks, Kanban & Sprints | FR-06, pp. 15–16, 42 |
| 3 | M5. GitHub Repository Integration & Sync | FR-05, pp. 13–14, 42 |
| 3 | M6. Pull Request Review & Collaboration | FR-07, pp. 17–18, 42 |
| 4 | M7. Real-Time Team Communication | FR-08, pp. 19–20, 42 |
| 4 | M8. Developer Analytics & Dashboard | FR-09, pp. 21–22, 36, 42 |

Delivery module numbers are schedule identifiers. They map to existing feature boundaries in [PROJECT_STRUCTURE.md](../PROJECT_STRUCTURE.md). Auth and profile can retain separate internal code areas within M1. Shared infrastructure and verification are work across these eight modules. Bugs/issues, product notifications, jobs, independent Git hosting and in-product AI remain outside the PDF scope. Verification, reset and invitation emails remain in scope.

## One-developer deadline and full-scope estimates

The PDF proposes twelve weeks and a five-person allocation (pp. 45–46). The full core scope is estimated at **106–156 developer-hours**, including module tests, contract updates and integrated verification. That is roughly **14–20 eight-hour workdays for one developer**, even after the foundation and provider access are ready. Four eight-hour days provide 32 hours as a planning comparison. Actual daily availability is unconfirmed. Advanced and disputed scope is tracked below and requires separate estimates. Four-day completion of the full PDF scope is infeasible under these estimates.

| Requested day | Full-scope work packages | Estimated developer-hours | Handoff |
| --- | --- | ---: | --- |
| 1 | M1 and M2, 10 packages | 26–38 | Establish session/principal and SMTP contracts first. Integrate tenant authorization before enabling peer profile views. |
| 2 | M3 and M4, 10 packages | 24–34 | Give M4 an approved project ID, membership and archive contract. Integrate the progress view after task data lands. |
| 3 | M5 and M6, 10 packages | 26–38 | Establish PR identifiers and provider adapter interfaces before review integration. Verify review attribution after identity and installation are ready. |
| 4 | M7 and M8, 10 packages, plus integrated verification | 30–46 | Verify chat and analytics independently, then reserve 4–8 of these hours for regression and release-candidate checks. |

**Readiness.** Obtain explicit Phase 3 approval before implementation. The workspace currently contains the PDF and documentation, so foundation work remains outstanding. The [development workflow](../DEVELOPMENT_WORKFLOW.md) requires a reproducible React and Express setup, validated config, PostgreSQL roles and migrations, disposable database tests and CI. Provider-backed slices also require approved scoped test access and the affected decisions in the [decision log](ASSUMPTIONS_AND_QUESTIONS.md).

**Schedule approval required.** The table preserves the requested assignments. It is a sequence and effort estimate, with a capacity conflict on every day. No alternative scope, feature removal or deferral is approved. Agree on a feasible schedule or staffing before authorizing implementation. Module completion requires passing acceptance checks, including cross-module integration when a later day's data or adapter supplies a dependency. Advanced items below retain their PDF classification and each requires an explicit release decision.

**Write dependencies.** M1 sessions → M2 membership → M3 project lifecycle → M4 tasks and M5 repositories. M6 requires M5 repository/PR reads and the M1 GitHub identity when the provider requires an attributed action. M7 requires M1 sessions plus M2/M3 membership and revocation. M8 consumes approved read contracts from M2–M6.

**Read dependencies.** M1 consumes M2 for peer visibility, M3 for assigned projects, M4/M6 for approved activity sources where applicable, and M5 for synced contributions. The day-one profile contract may be verified with fixtures. Verify live source data after its owners ship, before final acceptance. M3 consumes project progress from the M8-owned metric over M4 data. M4 can expose a scoped read projection on Day 2. Wire the final progress result into M3 when M8 validates the canonical metric. Keep these read paths at the composition boundary to avoid cyclic module imports. M5 owns release of repository and PR metadata, while M6 owns review metadata. Pass webhook review events to the M6 service through an explicit contract. M1 owns user identity linking and M5 owns installation and shared GitHub connection transport.

**Common contracts and implementation rules.** Use [frontend](FRONTEND_RULES.md), [backend](BACKEND_RULES.md), [database](DATABASE_RULES.md) and [security](../SECURITY.md) rules. Keep React layout, feature state and transport separate. Use typed DTOs, semantic HTML, responsive layouts, visible focus, keyboard access and reduced motion. Use the PDF theme tokens, shared navigation and search/feedback patterns (pp. 25–26). Preserve separation of responsibilities with route → session/CSRF → validation → scoped authorization → controller → service → repository. Reuse policy and source queries through public contracts. Keep transactions in services and bound their work. Apply normalized relations, same-scope references, restrictive deletes, parameterized values and versioned migrations. Use explicit field allowlists, redacted logging, secure cookies, exact origins, limits, and verified TLS. Follow the reviewed OWASP controls and task-appropriate verification from the existing policy.

**API conventions.** All listed local product routes are relative to `/api/v1`. Parenthesized or grouped methods denote documented method/path pairs. Use p. 37 JSON success/error envelopes, 204 with no body, default list limit 25 and max 100, validated cursor/filter input, and safe error responses including 400, 401, 403/404, 409, 429, 502/503 and 500 where applicable. Record exact DTOs, role decisions and routes in OpenAPI after approval. Named operations with incomplete or missing paths are requirements awaiting contract approval. No route strings are inferred for them.

## M1. Identity, Access & User Profiles

**Objective.** Users can establish and recover a verified session, maintain their own profile, and see authorized peer profile fields.

**Core implementation.** Registration, email verification, sign-in/sign-out, recovery/reset, protected routes and current session. Profile view/edit, display name, bio, skills, HTTPS avatar URL, profile GitHub link, personal information and settings. Include scoped assigned projects, contributions and recent activity. FR-01 lists GitHub account connection through a verified, state-bound callback. Page 6 also labels the connection advanced. Keep it under FR-01 until Q01 resolves its release classification.

**Advanced enhancements.** SSO and avatar upload backed by object storage (pp. 8, 49). For SSO, verify provider identity and session lifecycle. For upload, verify file validation, ownership and storage access. Shared session storage for a future multi-instance deployment is owned by M1 and coordinated with M7 (p. 49).

1. **React.** Build Login, Register, Verify, Forgot, Reset, Profile, EditProfile and AccountSettings. Add session restoration and protected layout wiring. Implement validated controlled inputs and clear loading, errors and recovery states. Render owned and permitted peer fields and data-source loading/empty states.
2. **Express.** Implement password hashing with Argon2id, the PDF's 12–128 character policy, verification/reset via SMTP, atomic one-time token use, rotation on login and logout/reset revocation. Provide session principal and CSRF integration. Implement allowlisted profile updates and authenticated read projections. Own the identity-linking policy and use M5's shared provider adapter when linking is approved.
3. **PostgreSQL.** Own `users`, `sessions`, `auth_tokens`, `profiles`, `skills`, `profile_skills`, and the `github_accounts` mapping. Use unique email/token hash and local/external identity keys, a user-linked revocation mechanism, and scoped indexes for session and token lookups. Store encrypted GitHub user tokens when the provider flow requires persistence.
4. **API endpoints.** POST `/auth/register`, `/auth/login`, `/auth/logout`, `/auth/verify`, `/auth/forgot`, `/auth/reset`; GET `/auth/me`. GET/PATCH `/profile/me`; GET `/profile/:id` and `/profile/me/activity`. Confirm settings, projects and contribution views under Q03. Consume M2 peer policy, M3 assignments and approved activity/contribution data from the later modules.
5. **Dependencies.** M2 for peer visibility and workspace policies, M3 for assigned projects, M4/M6 for approved activity sources, and M5 for contributions and GitHub transport. SMTP supports verification and recovery.
6. **Testing and security requirements.** Test successful verification and recovery, duplicate email, invalid/expired/replayed tokens, session fixation, logout/reset revocation, CSRF and private field exclusion. Check invalid URL, excessive bio, scoped access and rejection of unverified GitHub linking. Keep email-recovery feedback generic and avoid arbitrary server-side avatar fetches.

**Expected output and estimate.** Five packages, **14–20 developer-hours**. Verified user signs in, updates profile and sees the approved fields. Demonstrate account lifecycle, protected UI and privacy controls on Day 1, then verify the live membership and GitHub projections after integration.

**Completion checklist**

- [ ] Demonstrate registration, email verification, sign-in, protected routes, sign-out, recovery and reset.
- [ ] Demonstrate permitted profile edit/view and settings. Verify assigned projects, contributions and recent activity against live data when their source modules are ready.
- [ ] Pass session rotation/revocation, token expiry/replay, CSRF and private-field tests. Verify GitHub identity linking per the approved Q01/Q06 classification and callback rules.
- [ ] Record the approved API contract, verified migrations or projections, test evidence and the explicit decision for the advanced enhancements.

## M2. Workspaces, Teams & Membership

**Objective.** Establish authoritative tenant and team membership with safe invitation, role-change and removal workflows.

**Core implementation.** Create and manage workspaces and teams. List members and activity, manage workspace settings, issue/accept/decline invitations, assign teams and roles, and remove members with project/channel access revocation.

**Advanced enhancements.** Team activity summaries and advanced team permissions (pp. 10, 49). Confirm the scope and test aggregate visibility and denied permission changes.

1. **React.** Build WorkspaceList, TeamOverview, Members and WorkspaceSettings with an accessible workspace switcher, team/member actions, invitation feedback and confirmations for removal.
2. **Express.** Enforce workspace policy and provide a scoped membership read contract for M1/M3/M5/M7/M8. Create workspace and initial owner atomically. Issue verified-email-bound invitations through the shared SMTP adapter. Handle Pending → Accepted/Declined/Expired and team assignment, and serialize changes that could remove the last owner. Notify dependent access paths through the approved revocation contract.
3. **PostgreSQL.** Own `workspaces`, `workspace_members`, `teams`, `team_members` and `invitations`. Use unique workspace slugs, scoped join keys and appropriate role checks, restrictive relationships, and invitation lookup/state indexes. Keep tenant checks on any linked team or member.
4. **API endpoints.** GET/POST `/workspaces`; PATCH `/workspaces/:id`; POST `/invitations/:id/accept` and `/invitations/:id/decline`. Confirm issuance, team/member browse and management, workspace activity, and the clipped role/removal paths `PATCH /workspaces/:id/me` and `DELETE /workspaces/:id/m` through Q02/Q04/Q05.
5. **Dependencies.** M1 for the authenticated principal, verified email and SMTP adapter. Publish tenant access decisions to M3–M8 and revocation to project/channel consumers.
6. **Testing and security requirements.** Test workspace-plus-owner rollback, invalid/expired/wrong-recipient invite, duplicate membership, role escalation, concurrent last-owner changes, cross-workspace IDs and access revocation. Audit membership changes with redacted fields.

**Expected output and estimate.** Five packages, **12–18 developer-hours**. An owner creates a workspace, invites a verified user, manages team membership, and safely removes access. Deliver the policy contract for every subsequent tenant-scoped module.

**Completion checklist**

- [ ] Demonstrate workspace creation, invitation acceptance and decline, team membership and role administration.
- [ ] Verify workspace, team and member views, settings and basic activity under the approved role matrix.
- [ ] Pass last-owner concurrency, invitation scope, tenant denial and cross-module revocation tests.
- [ ] Record the approved API contract, verified migrations or projections, test evidence and the explicit decision for the advanced enhancements.

## M3. Projects & Milestones

**Objective.** Establish project lifecycle and membership, and expose an authorized project overview and milestones.

**Core implementation.** Create, view, update and soft archive projects. Manage description, status, deadlines, project members and milestones. Provide project search, filters, overview and task-derived progress.

**Advanced enhancements.** Milestone timeline visualization (pp. 12, 49). Verify keyboard access and parity with the existing milestone data and membership policy.

1. **React.** Build ProjectList, ProjectDetail and Milestones with scoped search and filters, assignment and archive controls, deadline/status views and project progress display from the shared read contract. Present archived state and safe write failure feedback.
2. **Express.** Enforce approved workspace admin and project lead permissions and membership for assigned users. Implement project and milestone validation and soft archive. Expose project scope, membership and active-write checks for downstream use cases. Keep progress as an authorized read of the canonical aggregate.
3. **PostgreSQL.** Own `projects`, `project_members` and `milestones`. Enforce workspace-aligned memberships and project foreign keys. Preserve archived history and index scoped listing and deadline queries where query plans justify them.
4. **API endpoints.** GET/POST `/projects`; GET/PATCH `/projects/:id`; POST `/projects/:id/archive` and `/projects/:id/members`; PATCH `/milestones/:id`. Confirm milestone creation/listing and DTOs through Q03. Confirm historical reads, past deadlines and archive behavior through Q04/Q05.
5. **Dependencies.** M1/M2 for session and workspace membership. M4 and M8 provide the scoped task data and canonical progress calculation.
6. **Testing and security requirements.** Verify allowed create/update/member assignment, deny foreign-workspace members and access by guessed ID, and reject archived writes while preserving history. Exercise deadline rules once confirmed and race-sensitive archive/write paths.

**Expected output and estimate.** Five packages, **10–14 developer-hours**. An authorized lead can create and administer a project and milestones, while an assigned member can view permitted work. M4 can use a real authorized project and archived state on Day 2.

**Completion checklist**

- [ ] Demonstrate project create/update/view/archive, scoped search, member assignment and milestone operations.
- [ ] Verify history remains readable where allowed, archived writes fail, and cross-workspace membership is denied.
- [ ] Verify the canonical task-derived progress display against live M4/M8 data.
- [ ] Record the approved API contract, verified migrations or projections, test evidence and the explicit decision for the advanced enhancements.

## M4. Tasks, Kanban & Sprints

**Objective.** Deliver scoped task tracking, reliable Kanban ordering, and sprint planning and closure.

**Core implementation.** Create, read, update, assign and delete tasks with title, description, priority, status and due date. Support search/filter, backlog, Kanban drag/drop, an accessible keyboard move, and sprint planning and progress. Tasks move from Backlog through Todo and In Progress to Done, with reopen permitted. Sprint states are Planned, Active and Closed. Return unfinished work to the backlog on closure.

**Advanced enhancements.** Keyboard-driven drag/drop and sprint burndown (pp. 16, 49). Verify drag/drop parity and event-derived burndown fixtures. The core keyboard move alternative remains required.

1. **React.** Build Kanban, TaskDetail and SprintBacklog. Include scoped filters, task and sprint forms, drag/drop and keyboard move, version conflict rollback/refetch, and sprint-close feedback.
2. **Express.** Authorize leads and assigned members per approved action matrix. Validate assignee and sprint within project and reject blocked writes. Update task version, status and position and record events transactionally. Close sprints and return unfinished work to backlog atomically. Publish scoped task state/event data for M3/M8.
3. **PostgreSQL.** Own `tasks`, `sprints`, `task_events`. Represent nullable sprint/assignee, status, due date, position, deletion time and optimistic version. Enforce matching project scope and index task ordering/filter keys and event times used by analytics.
4. **API endpoints.** GET/POST `/tasks`; PATCH/DELETE `/tasks/:id`; GET/POST `/sprints`; PATCH `/sprints/:id`; POST `/sprints/:id/close`. Confirm task detail and lifecycle/delete rules through Q03/Q05.
5. **Dependencies.** M1/M2 for identity and authorization, and M3 for project scope, project membership and archive policy.
6. **Testing and security requirements.** Test task/sprint writes, invalid assignee and sprint, denied tenant, closed sprint, archived project, keyboard move and simultaneous updates. Verify stale version returns 409, task events commit with status and position, and sprint-close failure rolls back both lifecycle and task moves.

**Expected output and estimate.** Five packages, **14–20 developer-hours**. A lead plans and closes a sprint. A permitted member moves a task, stale moves recover, and unfinished work appears in the backlog. Deliver event and state fixtures for analytics.

**Completion checklist**

- [ ] Demonstrate task CRUD, assignment, search/filter, backlog and Kanban using pointer and keyboard.
- [ ] Verify stale-version recovery and atomic task status, position and event changes.
- [ ] Demonstrate sprint planning, progress and closure. Verify unfinished tasks return to the backlog and failures roll back.
- [ ] Record the approved API contract, verified migrations or projections, test evidence and the explicit decision for the advanced enhancements.

## M5. GitHub Repository Integration & Sync

**Objective.** Link approved GitHub repositories to projects and maintain authorized repository and PR metadata.

**Core implementation.** Install and connect the GitHub App, link existing repositories to projects, and browse authorized repository details, files, branches, commits and PR metadata. Support pagination, rate limits, initial sync, signed webhook sync and bounded retry of failed deliveries. M1 owns account linking and user identity.

**Advanced enhancements.** Background reconciliation and the sync retry dashboard (pp. 14, 49). Verify reconciliation after missed events, deduplication and authorized retry control. Core webhook processing and bounded delivery retries remain required.

1. **React.** Build RepositoryList, FileBrowser, CommitHistory and PullRequests with authorized repository selection, branch/path navigation, pagination, sync freshness and rate-limit/revocation feedback.
2. **Express.** Implement the shared GitHub App adapter, callback flow with applicable approved state and identity handling, installation-scoped repository reads, and project lead link authorization. Verify raw webhook HMAC before JSON processing, validate installation/event, persist a unique delivery and process via a bounded database-backed worker. Upsert source metadata by GitHub IDs, respect pagination/rate limits, and route review events to M6.
3. **PostgreSQL.** Own `github_installations`, `repositories`, `commits`, `pull_requests` and `webhook_deliveries`. Require workspace/project installation alignment, unique external installation and delivery IDs, repository-scoped commit SHA and PR identity, and indexed worker status and authorized listing.
4. **API endpoints.** GET `/github/connect` and `/github/callback`; POST `/repositories`; GET `/repositories/:id`, `/repositories/:id/files`, `/repositories/:id/pulls`; POST `/github/webhooks`. Confirm repository listing, branches, commits, installation ownership, provider event/permission matrix and safe retries through Q03/Q06.
5. **Dependencies.** M1/M2/M3 for identity, tenant scope and project link authorization. Requires a scoped test GitHub App installation. M6 consumes the adapter and PR identifiers.
6. **Testing and security requirements.** Test permitted and revoked installations, missing repository, guessed IDs, rate-limit recovery, invalid signature, duplicate delivery and safe retry with stable row counts. Validate paths and provider responses, use least-privilege credentials and keep private keys, tokens and webhook data out of logs.

**Expected output and estimate.** Five packages, **15–22 developer-hours**. An authorized project lead links a repository, a permitted member browses GitHub data, and a signed delivery safely updates local state. M6 receives stable scoped PR IDs and adapter capabilities.

**Completion checklist**

- [ ] Demonstrate GitHub App installation, project linking and authorized browsing of files, branches, commits and PRs.
- [ ] Verify initial sync, valid and invalid webhook handling, replay deduplication and retry limits.
- [ ] Confirm scoped credentials, revoked-installation handling and PR/adapter handoff to M6.
- [ ] Record the approved API contract, verified migrations or projections, test evidence and the explicit decision for the advanced enhancements.

## M6. Pull Request Review & Collaboration

**Objective.** Let approved reviewers inspect and act on GitHub pull requests with correct attribution and reliable status.

**Core implementation.** Review queue, reviewer assignment, changed files, added/removed code and diff viewing, review history/status, comments, approval and change requests. M5 owns repository PR indexing.

**Advanced enhancements.** Inline comments on supported diff lines (pp. 18, 49). Verify line/commit validity, stale patch rejection and attributed upstream submission.

1. **React.** Build ReviewQueue, DiffViewer and ReviewHistory. Show assignments, changed files, stale/truncated patch states, comments and review actions. Render external code and text safely and keep success tied to upstream confirmation.
2. **Express.** Enforce reviewer assignment and project policy, allow approved leads to assign reviewers, and validate review data and upstream identity/permission. Use the approved authorized GitHub user token for review writes. Reconcile uncertain upstream outcomes before retry and accept synchronized review events through the M5 handoff.
3. **PostgreSQL.** Own `review_assignments` and `review_events`, referencing M5's `pull_requests`. Use unique PR/reviewer assignment and upstream review identity. Index scoped history. Record confirmed outcomes without holding PostgreSQL transactions across provider requests.
4. **API endpoints.** GET `/pulls/:id/files`; POST `/pulls/:id/reviewers`; GET/POST `/pulls/:id/reviews`; POST `/pulls/:id/comments`. Confirm queue and review metrics contracts, reviewer policy and uncertain-result handling through Q03/Q04/Q06.
5. **Dependencies.** M1 for GitHub user identity, M2/M3 for access policy, and M5 for repository/PR reads and the GitHub integration adapter.
6. **Testing and security requirements.** Test lead assignment, assigned-reviewer success, foreign-project and upstream denial, revoked token, stale or truncated diff, duplicate submissions and confirmed attribution. Assert no false local approval, and redact audit evidence that contains private review or credential data.

**Expected output and estimate.** Five packages, **11–16 developer-hours**. A lead assigns a reviewer, and a permitted developer views a diff and submits a review under the correct GitHub identity. History reflects the confirmed upstream result.

**Completion checklist**

- [ ] Demonstrate review queue, reviewer assignment, diff/history views, comments, approval and change requests.
- [ ] Confirm attributed writes through the approved GitHub App flow and reconcile uncertain outcomes.
- [ ] Pass local and upstream denial, duplicate submission and stale/truncated patch tests.
- [ ] Record the approved API contract, verified migrations or projections, test evidence and the explicit decision for the advanced enhancements.

## M7. Real-Time Team Communication

**Objective.** Deliver private, authorized workspace/project messaging and recoverable realtime updates.

**Core implementation.** Workspace/project channels, direct messages, history, realtime delivery, code snippets, author-only edit/delete and reconnect recovery. FR-08 also requires presence, typing and search. Page 20 labels presence, typing and full-text search as advanced. Keep presence, typing and basic search visible under FR-08 pending Q01, including socket-count presence and typing expiry.

**Advanced enhancements.** Full-text and richer search (pp. 20, 49). Validate scoped search and index behavior. A shared Socket.IO adapter is conditional on multi-instance deployment and uses M1's session integration (p. 49). Verify cross-instance revocation and delivery if enabled.

1. **React.** Build ChannelList, ChatWindow and DirectMessages. Include accessible composer and snippet display, paginated history, connection status, durable acknowledgement, scoped reconnect and deduplication. Add presence, typing and search UI per the approved scope.
2. **Express and Socket.IO.** Validate the session/origin on connection and membership on room join and protected events. Use a common message service for REST and sockets. Persist and deduplicate before broadcast and acknowledge the durable result. Fetch missed history on reconnect and revoke room access after membership removal. Use connection counts for presence and expiry for typing when in scope.
3. **PostgreSQL.** Own `channels`, `channel_members`, `messages`. Require workspace/project alignment, author and channel foreign keys, scoped unique client message IDs and stable pagination by time and unique ID. Support approved edit/delete retention and DM membership constraints.
4. **API endpoints.** GET/POST `/channels`; PATCH/DELETE `/messages/:id`. Confirm the incomplete history GET, DM creation, message send/search and Socket.IO contracts through Q01/Q02/Q04/Q05.
5. **Dependencies.** M1 for sessions and origin controls, M2 for membership and revocation, and M3 for project-channel scope.
6. **Testing and security requirements.** Test valid send, empty/malformed input, foreign-room access, author-only mutation, revoked session or membership, duplicate delivery, reconnect catch-up and snippet text rendering. Assert persistence precedes acknowledgement and that replays do not add rows. Verify the PDF's proposed message visibility target of one second in a normal local test.

**Expected output and estimate.** Five packages, **14–20 developer-hours** for confirmed core messaging. Two authorized users exchange a durable message, reconnect and recover missed history, and removal stops new unauthorized access. Record the agreed presence/typing/search scope before committing related effort.

**Completion checklist**

- [ ] Demonstrate workspace/project channels, direct messages, history, snippets and author-only edits/deletes.
- [ ] Verify persisted-before-broadcast flow, reconnect history, deduplication and access revocation.
- [ ] Verify presence, typing and basic search under the approved Q01 classification and record the proposed local delivery measurement.
- [ ] Record the approved API contract, verified migrations or projections, test evidence and the explicit decision for the advanced enhancements.

## M8. Developer Analytics & Dashboard

**Objective.** Provide trustworthy, authorized project and team views over canonical source data.

**Core implementation.** Summary cards, project progress, task completion, workload and team overview, GitHub contribution and review analytics, scoped recent activity, date/project/team filters and accessible charts. Display sync freshness and incomplete identity and source data.

**Advanced enhancements.** Analytics drill-down and CSV export (pp. 22, 49). Verify filter parity, authorized fields and safe CSV output.

1. **React.** Build Dashboard and AnalyticsFilters, cards, charts and text summaries. Use shareable scoped filters, current-snapshot labels, N/A for zero denominators, and unassigned and partial-sync states. Present commit counts and merged PR counts separately without developer rankings.
2. **Express.** Validate filter ranges, project/team IDs and allowed action scope before aggregation. Serve scoped analytics read contracts, including the canonical project progress result consumed by M3. Expose review measures through the approved API contract.
3. **PostgreSQL.** Read from M2 membership, M3 project/membership, M4 task/event and sprint data, M5 commit/PR data and M6 review events. Use scoped SQL and UTC half-open intervals. Compute project progress as non-deleted Done tasks divided by non-deleted project tasks × 100. Count distinct tasks entering Done in the selected interval and compute the due-cohort completion ratio. Compute workload as member open assigned tasks divided by all open assigned tasks × 100. Show unassigned separately. Count distinct commit SHA per repository and merged PRs. Count submitted reviews and median first non-author review latency. Summary includes active projects/sprints, open tasks, pending PRs and latest authorized task/review/commit activity.
4. **API endpoints.** GET `/analytics/summary`, `/analytics/progress`, `/analytics/completion`, `/analytics/workload`, `/analytics/contributions`, `/analytics/activity`. Confirm review metric placement, eligible open statuses, defaults, deleted-task history and partial identity presentation through Q03/Q08.
5. **Dependencies.** M1 for authorization and M2–M6 for scoped data. M7 supplies no analytics data in the PDF.
6. **Testing and security requirements.** Hand-check seeded results, including duplicate joins, UTC boundary times, deleted items per policy, no data, zero denominators, unassigned work, stale sync, and visibility of team/workspace aggregates. Verify approved cursor and performance expectations for changed query paths and keyboard access to filters and chart alternatives.

**Expected output and estimate.** Five packages, **12–18 developer-hours**. An authorized member or lead can filter the dashboard and inspect accurate, accessible metrics with explicit data gaps. Project overview shows the same canonical progress.

**Completion checklist**

- [ ] Demonstrate summary cards, project progress, completion, workload, contributions, review metrics and recent activity with approved filters.
- [ ] Verify authorized aggregates against fixtures, UTC interval boundaries, unassigned/empty states and partial sync or identity information.
- [ ] Verify keyboard access, chart summaries and matching live project overview progress.
- [ ] Record the approved API contract, verified migrations or projections, test evidence and the explicit decision for the advanced enhancements.

## Full-scope daily completion checklists

These checklists preserve the requested module pairings. Record completion against the module checklists as well as each daily deliverable. For a dependency that lands on a later day, record the pending end-to-end check and keep the affected acceptance criterion open.

Every day ends with applicable formatting, lint, strict type checks, service and Express/PostgreSQL integration tests, frontend tests and production build. Verify migrations against a fresh disposable database and a supported prior shape where applicable. Each shipped feature needs authorized success and relevant denied/invalid coverage, expected status and durable state assertions, and consistent UI feedback. Record observed commands, outcome, evidence and owner. Review security and contracts before marking completion. Report blockers and incomplete gates.

### Day 1 — M1 and M2

- [ ] Confirm tenant/principal, invitation, profile field and session contracts and configure SMTP test access.
- [ ] Demonstrate registration → verify → sign in → protected profile/workspace and verified-email invite acceptance.
- [ ] Verify session and CSRF failures, hidden private profile fields, cross-tenant denial, and atomic workspace creation and last-owner protection.
- [ ] Deliver identity/profile and workspace/team slices, migrations and fixtures, role matrix cases, OpenAPI changes, and test evidence. Record later consumers needed for live profile project/activity/contribution checks.

### Day 2 — M3 and M4

- [ ] Verify M2 membership handoff and M3 project-write policy before enabling task mutations.
- [ ] Demonstrate project/milestone management and task backlog → sprint → Kanban move → sprint close.
- [ ] Verify foreign-workspace assignment denial, archived writes, stale-version 409 and sprint-close rollback, plus keyboard alternatives.
- [ ] Deliver project and task/sprint migrations, UI/API/contract updates, project-scope and task-event read contracts, and migration and race-test evidence.

### Day 3 — M5 and M6

- [ ] Verify test GitHub App installation, approved callbacks, permissions and access to a test repository.
- [ ] Demonstrate repository linking/browsing, verified webhook-driven sync, PR assignment and a correctly attributed confirmed review.
- [ ] Verify invalid signature, replay deduplication, provider rate limits or revocation, permission denial, stale diff and uncertain review outcome.
- [ ] Deliver repository and review pages and APIs, adapter and worker, database migrations, governance/permission evidence, and sync/review handoffs for analytics.

### Day 4 — M7 and M8

- [ ] Demonstrate authorized realtime messaging/history and the filtered dashboard. Recheck live profile and project read projections from earlier days.
- [ ] Verify tenant and room revocation, reconnect deduplication, seeded aggregate accuracy, accessibility, and sync-freshness/empty states.
- [ ] Perform cross-module browser and authorization regression. Check the proposed p. 43 local CRUD target of p95 below 500 ms at 30 concurrent test users excluding GitHub, and the local one-second chat visibility target. Record the test setup and measurements.
- [ ] Deliver a reviewed integrated release candidate, current OpenAPI, reproducible migrations, demo and README updates, and evidence of security/accessibility checks. Under approved staging access, verify single HTTPS origin and WebSocket proxying, health/login smoke tests, monitored error/latency/pool/webhook indicators, daily backups and a restore drill. Production release requires separate manual approval.

## Remaining owner decisions and advanced inventory

The [decision log](ASSUMPTIONS_AND_QUESTIONS.md) remains the approval record. These decisions must be resolved before implementation of the affected paths. Until then, fixtures can exercise stable interfaces where approved, and release status must disclose unverified behavior.

- **Capacity and release decision.** One developer and four days are confirmed. Resolve the gap between available capacity and full-scope effort before implementation. Keep all PDF features in the plan. Confirm the conflicting core/advanced labels under Q01 and record the release decision for advanced items. Session/CSRF verification and an accessible Kanban move remain baseline controls.
- **Contracts and permissions.** Approve the incomplete workspace role/removal and chat-history paths, missing operations and DTOs, and the action/resource matrix and lifecycle rules (Q02–Q05).
- **Provider and operations.** Confirm GitHub App ownership and permission model, SMTP, session and retention settings, recovery objectives, source repository and stage/production target (Q06–Q07, Q10).
- **Analytics and acceptance.** Confirm filter and status semantics, partial identity behavior, fixture/measurement setup, supported browsers, ASVS target and release evidence owners (Q08–Q09).

**Approval gate.** Obtain explicit owner approval of the eight-module plan, the feasibility decision, and the relevant open contracts before starting Phase 4. Advanced enhancements each have an owning module and remain visible regardless of release approval. Record any proposed scheduling change explicitly.
