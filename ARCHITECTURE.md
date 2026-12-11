# CodeSync architecture

**Status** Phase 3 is approved for the Module 01 foundation and delivery and for Module 02. Source is [CodeSync v1.0 architecture PDF](Codesync%20sys%20arch.pdf), pp. 1–50. Page references below are PDF page numbers. Engineering choices supplement the PDF. Owner approvals and remaining questions are tracked in the [decision log](docs/ASSUMPTIONS_AND_QUESTIONS.md).

## Scope and requirements

CodeSync supports student teams, developers, reviewers, project leads and workspace administrators. GitHub remains the repository and pull-request system of record. The MVP excludes notification management, bug tracking, independent Git hosting, and in-product AI agents (pp. 3–4). Verification, reset and invitation emails are part of the approved workflows. Illustrative screenshot controls carry no feature authority.

| ID and pages | Module and core workflow | UI pages and components | Primary data and dependencies |
| --- | --- | --- | --- |
| FR-01, 5–6 | **Authentication & Authorization**. Register → verify email → sign in → use protected workspace. Sign out, recover password, and link GitHub identity pending Q01 confirmation. | Login, Register, Verify, Forgot, Reset. Credential forms, session restoration and route guards. | Users, sessions, auth tokens, GitHub accounts. SMTP and GitHub callbacks. |
| FR-02, 7–8 | **User Profile Management**. View/edit an allowlisted profile, avatar URL, bio, skills, GitHub link and settings. Read assigned projects, contributions and recent activity. | Profile, EditProfile, AccountSettings. Profile form, skills and activity views. | Users, profiles, skills, profile skills. Project membership and synced GitHub data. |
| FR-03, 9–10 | **Workspace & Team Management**. Create workspace with owner atomically. Invite verified email, accept/decline, assign teams, change roles and remove members. Manage workspace settings, membership and activity. Protect the last owner and revoke access on removal. | WorkspaceList, TeamOverview, Members, WorkspaceSettings. Switcher, invite and role controls. | Workspaces, workspace members, teams, team members, invitations. Auth and SMTP. |
| FR-04, 11–12 | **Project Management**. Manage project information, deadlines, status, memberships and milestones. Search/filter and derive progress from non-deleted tasks. Soft archive retains history and prevents project writes. | ProjectList, ProjectDetail, Milestones. Project filters, member controls and progress. | Projects, project members, milestones. Workspace membership and tasks for progress. |
| FR-05, 13–14 | **GitHub Repository Integration**. Install/authorize GitHub App, link existing repository, sync metadata, files, branches, commits and PRs. Verify signed webhook deliveries, deduplicate and honor upstream limits. | RepositoryList, FileBrowser, CommitHistory, PullRequests. Scoped repository picker and sync state. | GitHub accounts/installations, repositories, commits, pull requests, webhook deliveries. Projects, GitHub App and REST. |
| FR-06, 15–16 | **Task & Sprint Management**. CRUD and assign tasks with priorities, deadlines and status. Filter/search backlog and Kanban. Use optimistic versions on movement, record task events, and return unfinished work to backlog on sprint close. | Kanban, TaskDetail, SprintBacklog. Accessible move control and version-conflict feedback. | Tasks, sprints, task events. Project membership and lifecycle. |
| FR-07, 17–18 | **Code Review Management**. View PR files/diffs and history, assign reviewers, comment, approve or request changes under the user's GitHub identity. Report success after upstream confirmation. | ReviewQueue, DiffViewer, ReviewHistory. Reviewer picker, truncated/stale patch states and review form. | Pull requests, review assignments/events. Projects, repository integration and authorized GitHub user credentials. |
| FR-08, 19–20 | **Real-Time Team Communication**. Workspace/project channels and DMs, history, snippets, send and author-only edit/delete. Persist, deduplicate, broadcast, acknowledge and recover missed history on reconnect. Presence, typing and search delivery pending Q01. | ChannelList, ChatWindow, DirectMessages. Composer, history and reconnect states. | Channels, channel members, messages. Sessions, workspace/project membership, Socket.IO. |
| FR-09, 21–22 | **Developer Analytics & Dashboard**. Apply project/team/date filters to authorized progress, completion, workload, contribution and review aggregates and recent activity. Expose sync freshness and incomplete data. | Dashboard, AnalyticsFilters. Cards, charts and text summaries. | Authorized project, task, task event, commit, pull request and review projections. |

FR-01–09 map directly to p. 42. Advanced candidates include avatar storage, activity summaries, advanced team permissions, milestone timeline, webhook reconciliation/dashboard, sprint burndown, inline comments, richer search, analytics drill-down/exports and SSO (pp. 5–22, 49). The p. 16 keyboard drag enhancement leaves a keyboard move alternative in core accessibility per pp. 25–26.

| Quality requirement | Proposed acceptance from pp. 43, 47–50 |
| --- | --- |
| Local CRUD performance | p95 below 500 ms at 30 concurrent test users, excluding GitHub calls. |
| Chat delivery | Visible within 1 second in the local normal-network test. |
| Accessibility | Keyboard access and WCAG AA contrast in core flows. Use WCAG 2.2 AA as the proposed verification baseline. |
| Integrity and reliability | Retries cause zero duplicate persisted messages or webhook effects. Stale moves return 409. |
| Maintainability and release | Module boundaries, documented API, reproducible migrations, automated success and negative tests, staging deployment and restore drill. |
| Recovery | Daily backup and successful pre-release restore to staging. RPO/RTO await approval. |

## Stack selection

Release snapshot reviewed 2026-12-09. In Phase 4 recheck advisories, select patched versions, confirm platform and package peer/engine compatibility through install, build, typed lint and tests, and commit the resolved lockfile.

| Component | Proposed baseline | Rationale and source |
| --- | --- | --- |
| Node.js | Active LTS 26.14.0 | Use the active LTS line. Verify target image and native Argon2 package support. [Node release list](https://nodejs.org/en/blog/release) |
| React and React DOM | Matched 19.3.1 | Stable React SPA line. [React versions](https://react.dev/versions), [19.3.1 release](https://github.com/react/react/releases/tag/v19.3.1) |
| Express | 5.3.0 | Supported 5.x line with returned promise rejection forwarding and compatible Node minimum. [Express releases](https://github.com/expressjs/express/releases), [support policy](https://expressjs.com/en/support/) |
| TypeScript | 6.0.3 for both apps | Stable 7.0.2 exists. Typed lint currently declares support below 6.1. Use 6.0.x provisionally and revisit when the complete tooling matrix officially supports 7.x. [TypeScript releases](https://github.com/microsoft/TypeScript/releases), [Microsoft 7.0 release](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/), [typed lint compatibility](https://typescript-eslint.io/users/dependency-versions/) |
| PostgreSQL | 18.7 | Supported, patched release baseline while the provider is open. PostgreSQL 19.0 is the latest major in this snapshot. Confirm provider support and use the latest minor of the approved major in every environment. [PostgreSQL versioning](https://www.postgresql.org/support/versioning/) |

Use Vite, React Router, shared CSS/theme tokens and one typed HTTP client. Tailwind and Axios are PDF candidates. Native fetch is a PDF-supported alternative. Introduce charting and Kanban interaction libraries when required. Backend candidates from p. 23 include pg, express-session with connect-pg-simple, Argon2id, Helmet, schema validation such as Zod, rate limiting, Socket.IO v4, GitHub App REST and SMTP. Use exact origin controls and add CORS middleware if a cross-origin client is approved. Phase 4 must verify package necessity, stable versions, advisory history and compatibility before install. [Vite guide](https://vite.dev/guide/), [pg pooling](https://node-postgres.com/features/pooling), [Socket.IO disconnections](https://socket.io/docs/v4/tutorial/handling-disconnections)

## System, frontend and backend

```mermaid
flowchart LR
    Browser["React and TypeScript SPA"] -->|"HTTPS REST and Socket.IO"| Edge["Single HTTPS reverse proxy"]
    Edge -->|Static assets| Static["Vite production build"]
    Edge -->|API and realtime| App["Express and Socket.IO"]
    App --> Services["Domain services"]
    Services --> Repos["PostgreSQL repositories"]
    Repos --> DB[("PostgreSQL")]
    Services --> Mail["SMTP"]
    Services -->|Scoped REST| GitHub["GitHub App and API"]
    GitHub -->|Signed webhooks| Edge
    Worker["Database-backed webhook worker"] --> Services
```

Serve the SPA, API and socket transport through one HTTPS origin. Use a local Vite proxy for API and sockets. Start with one backend instance. Keep user sessions and durable history in PostgreSQL. Confirm scale limits and introduce a shared socket adapter when multiple instances are required.

Frontend route families follow p. 5–22 (`/auth`, `/profile`, `/workspaces`, `/projects`, `/repositories`, `/tasks`, `/reviews`, `/channels`, `/analytics`). Use protected layouts and accessible keyboard navigation, mobile drawer and workspace switcher. Use the PDF's navy, magenta and cyan tokens, Inter/system stack, visible focus and reduced motion. Keep local input state in components, URL filters in navigation state, and remote data scoped and invalidated by active identity/workspace/project. Clear private data on logout and scope changes. Keep a single typed HTTP transport for credentials, CSRF and error decoding. Validate responses crossing the trust boundary before using them. Profile or measure expensive work before memoizing. [React state guidance](https://react.dev/learn/managing-state), [WCAG 2.2](https://www.w3.org/TR/WCAG22/)

Backend `app.ts` assembles middleware and routes for testability. `server.ts` validates configuration, starts HTTP/realtime and the worker where configured, and drains traffic, workers and pool on shutdown. Keep route registration, schemas, controllers, services and repositories inside each feature. Services own business rules and transaction scopes. Controllers translate transport inputs and results. Repositories map typed inputs and domain results to parameterized SQL. Keep external SDKs in adapters. Domain services depend on narrow persistence or integration interfaces where needed. Keep adapters and cross-module wiring at the composition boundary.

Dependency order is **auth → workspaces → projects → tasks and repositories → reviews**, read from prerequisite to dependent. Profiles consume authorized memberships and contribution projections. Channels consume membership and session policies. Analytics consumes scoped projections from projects, tasks, repositories and reviews. Compute project progress via a scoped read contract so project lifecycle remains independent of task use cases. Keep module imports acyclic and cross-module writes coordinated through service contracts. [SOLID lecture](https://www.youtube.com/watch?v=t86v3N4OshQ), [Clean Architecture](https://blog.cleancoder.com/uncle-bob/2012/08/13/the-clean-architecture.html), [DRY](https://media.pragprog.com/titles/tpp20/dry.pdf), [KISS and engineering principles](https://catalogimages.wiley.com/images/db/pdf/9780470292785.excerpt.pdf), [YAGNI](https://martinfowler.com/bliki/Yagni.html)

## Authentication, authorization and error flow

```mermaid
sequenceDiagram
    actor User
    participant SPA
    participant API as Express
    participant DB as PostgreSQL
    participant SMTP
    User->>SPA: Register or request recovery
    SPA->>API: Validated form submission
    API->>DB: Store password hash or expiring token hash
    API->>SMTP: Send verification or recovery link
    User->>SPA: Open link
    SPA->>API: Submit single-use token
    API->>DB: Consume token and update account atomically
    User->>SPA: Sign in
    SPA->>API: Submit credentials
    API->>DB: Verify account state and create rotated session
    API-->>SPA: Session cookie and safe user fields
    SPA->>API: Protected operation with cookie and CSRF for mutation
    API->>DB: Resolve session, scope and resource policy
    alt Allowed and valid
        API->>DB: Scoped business read or write
        API-->>SPA: Safe response DTO
    else Denied or invalid
        API-->>SPA: Stable error code and safe message
    end
```

Sessions expire on idle and absolute bounds. Reset revokes prior sessions. Logout destroys the session and clears the cookie. GitHub connection is a separate authenticated, state-bound callback flow. Webhook authenticity uses GitHub signatures, while socket handshakes use the browser session and exact origin. Verify active permissions before protected operations and outbound room delivery on membership changes. [Security policy](SECURITY.md)

| Actor or grant | Supported access stated in the PDF |
| --- | --- |
| Anonymous | Registration, verification, sign-in and recovery endpoints as applicable. |
| Authenticated user | Own profile/session. Workspace peers see approved public profile fields only. |
| Workspace owner | Workspace role management. Preserve at least one owner. |
| Workspace admin | Team and invitation management, and project management where allowed. |
| Project lead | Manage project work, sprints, assignment, repository linking and reviewer assignment. |
| Member | Read or collaborate within authorized project/channel scope and update assigned work. |
| Assigned reviewer | Submit reviews when local assignment and upstream GitHub permissions allow. |
| Message author | Edit/delete own message within authorized channel scope. |

Ordinary requests follow route → session → CSRF on mutation → schema validation → resource authorization → controller → service → repository → DTO. Use bounded parsers, request IDs and logging middleware and mount the verified raw webhook handler before JSON parsing. Unknown routes and typed errors converge in centralized error middleware. Map validation, authorization, conflicts and upstream failures to safe codes. Record correlation IDs and redacted operator context. On unexpected failures send generic 500 and roll back active writes. Express 5 forwards rejected returned promises. Explicitly handle asynchronous work outside the returned promise and avoid a second response after headers are sent. [Express error handling](https://expressjs.com/en/guide/error-handling/)

## API catalogue

All product routes below are relative to `/api/v1` (pp. 6–22, 37–40). Abbreviations join methods on the same resource. Record exact request/response schemas and policy in OpenAPI after contract decisions. Health endpoints are platform endpoints.

| Module | PDF method/path pairs |
| --- | --- |
| Auth | POST `/auth/register`, `/auth/login`, `/auth/logout`, `/auth/verify`, `/auth/resend-verification`, `/auth/forgot`, `/auth/reset`, `/auth/change-password`. GET `/auth/me`. |
| Profile | GET/PATCH `/profile/me`. GET `/profile/:id` conceals peer profiles and GET `/profile/me/activity` reports an unavailable source in the standalone release. |
| Workspace | GET/POST `/workspaces`. PATCH `/workspaces/:id`. POST `/invitations/:id/accept`, `/invitations/:id/decline`. The approved replacements for the clipped member routes are PATCH/DELETE `/workspaces/:id/members/:userId`. See the [OpenAPI contract](docs/openapi.yaml) for the other approved routes. |
| Project | GET/POST `/projects`. GET/PATCH `/projects/:id`. POST `/projects/:id/archive`, `/projects/:id/members`. PATCH `/milestones/:id`. |
| GitHub | GET `/github/connect`, `/github/callback`. POST `/repositories`. GET `/repositories/:id`, `/repositories/:id/files`, `/repositories/:id/pulls`. POST `/github/webhooks`. |
| Tasks and sprints | GET/POST `/tasks`, `/sprints`. GET/PATCH/DELETE `/tasks/:id`. GET `/tasks/:id/events`. GET/PATCH `/sprints/:id`. POST `/sprints/:id/close`. |
| Reviews | GET `/pulls/:id/files`. POST `/pulls/:id/reviewers`. GET/POST `/pulls/:id/reviews`. POST `/pulls/:id/comments`. |
| Communication | GET/POST `/channels`. PATCH/DELETE `/messages/:id`. History and realtime contract await Q02. |
| Analytics | GET `/analytics/summary`, `/analytics/progress`, `/analytics/completion`, `/analytics/workload`, `/analytics/contributions`, `/analytics/activity`. |

Use JSON success `{"success":true,"data":{}}` and errors `{"success":false,"error":{"code":"VALIDATION_ERROR","message":"Invalid input"}}` per p. 37. Return 200 for reads/updates, 201 for creation with Location when applicable, and 204 with no body for successful deletion. Use 400 for invalid requests, 401 for missing/invalid authentication, 403 for denied actions, 404 for absent/concealed resources per contract, 409 for conflicts, 429 for throttling, 502 for upstream failure, 503 for temporary unavailability and 500 for unexpected errors. Use default limit 25, maximum 100, scoped opaque cursors, stable ordering and a unique tie-breaker. Validate cursor and filter inputs and project explicit DTO fields. Keep liveness shallow and readiness a bounded check of required dependencies. Return minimal health information and 503 for failed readiness.

## Database and asynchronous flows

Database source is pp. 30–36. Use UUID entity keys where appropriate, explicit join/composite keys, type-safe external identifiers, UTC `timestamptz` for instants, normalized relations, and explicit primary/foreign, NOT NULL, UNIQUE and CHECK constraints. Keep delete rules restrictive. Enforce matching workspace/project IDs through scoped queries and relational constraints where representable. Use numbered migrations, with generated schema snapshots for reference. Validate fresh and upgrade paths, and use compatible expand/backfill/contract changes where needed. Bound pool and SQL timeouts, release connections on all paths, and verify indexes with representative query plans. [PostgreSQL DDL](https://www.postgresql.org/docs/current/ddl.html), [pg parameterized queries](https://node-postgres.com/features/queries), [pg transactions](https://node-postgres.com/features/transactions)

| Area | Logical entities and key relationships |
| --- | --- |
| Identity and profile | `users` (unique email) → `auth_tokens` (unique hash, purpose/expiry/use). `sessions` (session ID, server state, expiry) must support per-user revocation. `profiles` uses user FK as PK. `profile_skills` joins profile/user to unique `skills`. `github_accounts` uniquely maps local and external user IDs. |
| Workspace and project | `workspaces` has unique slug and creator. `workspace_members` joins users by workspace with a role. Workspace owns `teams`, `invitations`, `projects` and `github_installations`. `team_members` and `project_members` join scoped users. Projects own `milestones`. |
| Work | Projects own `sprints` and `tasks`. Task has optional scoped sprint and assignee, status, priority, due date, position, version and deletion time. `task_events` references task and actor and records old/new statuses. |
| GitHub and reviews | `repositories` links project and same-scope installation. `commits` key by repository and SHA. `pull_requests` belong to repositories. `webhook_deliveries` key by external delivery ID. `review_assignments` joins PR and reviewer. `review_events` references PR and has unique upstream review ID. |
| Channels and analytics | Workspace owns `channels` with optional same-scope project. `channel_members` joins users. `messages` belongs to channel and author, with scoped client request deduplication, snippet metadata and edit/delete timestamps. Analytics reads authorized relational aggregates. |

```mermaid
erDiagram
    USERS ||--o{ WORKSPACE_MEMBERS : joins
    WORKSPACES ||--o{ WORKSPACE_MEMBERS : contains
    WORKSPACES ||--o{ TEAMS : owns
    WORKSPACES ||--o{ PROJECTS : owns
    USERS ||--o{ PROJECT_MEMBERS : joins
    PROJECTS ||--o{ PROJECT_MEMBERS : contains
    PROJECTS ||--o{ TASKS : owns
    PROJECTS ||--o{ SPRINTS : owns
    SPRINTS |o--o{ TASKS : schedules
    PROJECTS ||--o{ REPOSITORIES : links
    REPOSITORIES ||--o{ PULL_REQUESTS : contains
    PULL_REQUESTS ||--o{ REVIEW_EVENTS : records
    WORKSPACES ||--o{ CHANNELS : owns
    PROJECTS |o--o{ CHANNELS : scopes
    CHANNELS ||--o{ MESSAGES : contains
```

Use index candidates for scoped membership checks, foreign-key joins, task state/due date, message history cursor, PR repository/number and webhook processing state. Confirm key order and uniqueness against actual queries. Use a transaction for workspace plus owner, last-owner checks with concurrency protection, single-use token consumption, task move and event, sprint closure and backlog transfer, and chat persistence and deduplication.

The PDF describes task Backlog → Todo → In Progress → Done with reopening, and sprint Planned → Active → Closed. The approved Module 04 transitions, sparse ranks, project-lock coordination and membership cleanup are specified in [Module 04](docs/modules/MODULE_04.md). Its internal task facts use a current authorized snapshot. Module 08 owns report calculations. Project archive and invitation transitions continue to use their owning module policies. GitHub PR/review state mirrors upstream.

- **Webhook** Verify raw body signature, validate event/installation, persist a unique delivery durably, and process through a bounded database-backed worker. Upsert by external ID, record outcomes and retry only safely. GitHub reads use scoped installation tokens. Review writes use the authorized GitHub user token. Keep network calls outside database transactions. Resolve uncertain review outcomes before retries. [GitHub webhook validation](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries), [installation authentication](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation)
- **Chat** Check origin and session at handshake and scope at room join and each event. REST and sockets share the message service. Persist and deduplicate by scoped client ID, then broadcast and acknowledge the durable result. Reconnect with cursor history and deduplicate UI events. Presence/typing, when approved, use connection counts and expiring state.
- **Analytics** Apply authorization before aggregation. Use UTC half-open ranges. Project progress is 100 × current non-deleted Done tasks ÷ all non-deleted project tasks. Team workload is 100 × a member's open assigned tasks ÷ all open assigned tasks, with unassigned tasks shown separately. Count distinct tasks entering Done, and calculate the completion ratio using completed tasks from the due-date cohort as numerator and all tasks in that cohort as denominator. Show distinct commit SHA per repository and merged PRs separately, review count and median first non-author review latency. Summary uses active projects/sprints, open tasks and pending PRs, and newest authorized activity. Label current snapshots, return null for zero denominators and display N/A, show sync freshness, and avoid ranking by commits. Detailed filter and status rules await Q08.

## Technical risks for Phase 3

| Risk | Proposed control and verification |
| --- | --- |
| Tenant data leaks through joined SQL, aggregates, cache keys or socket rooms | Scope at each boundary, combine membership and resource constraints, and test revoked and cross-tenant access. |
| Concurrent role changes or stale task moves corrupt state | Protect last-owner changes transactionally, use task versions and record task events atomically. Test competing writes. |
| Provider timeouts and replay cause duplicate or misleading results | Deduplicate webhooks and messages, use bounded retries, and verify upstream review outcomes before local success. |
| Database rollout or recovery causes outage or data loss | Inspect migration locks, preserve schema compatibility during deployment, and prove restore with staging evidence. |
| Native dependencies or hosting limit the proposed stack | Verify Node, Argon2, PostgreSQL, proxy and WebSocket support before locking versions. |

## Verification and deployment

Exercise token reuse and expiry, tenant isolation, archived writes, stale versions, webhook signature and replay behavior, denied upstream reviews, socket revocation/reconnect, seeded analytics and empty denominators. Verify core layouts with keyboard navigation, small viewports and chart text equivalents. Staging and production use separate databases and secrets. Run migrations as a separate deployment step, smoke test health/login, register GitHub callbacks and monitor latency, errors, pool pressure, socket behavior and webhook backlog. Release requires reviewed CI artifacts, tested backups, and manual production approval. See [development workflow](DEVELOPMENT_WORKFLOW.md) and [security policy](SECURITY.md).
