# CodeSync module overview

This plan organizes the [CodeSync System Architecture PDF v1.0](../../Codesync%20sys%20arch.pdf) into eight delivery modules. Module 01 contains the PDF's separate Authentication & Authorization and User Profile Management domains. The nine functional requirements (FR-01–FR-09), their feature boundaries in the [project structure](../../PROJECT_STRUCTURE.md), and their release verification all carry forward.

The deliverable is a demonstrable collaboration MVP for student teams, developers, project leads, reviewers and workspace administrators. Its objectives are secure identity, tenant isolation, traceable work, GitHub repository visibility and review, team communication and scoped analytics. GitHub remains the repository and PR system of record. Notification management, bug tracking, independent Git hosting and in-product AI agents are outside the MVP. The UI illustrations supply layout references. Verification, password reset and invitation emails are part of the specified workflows.

## Module map and dependencies

Prerequisites below govern the initial delivery of each module. Later integrations attach scoped read results and provider events at application composition.

| Order and module | Responsibility | Initial prerequisites | PDF requirements |
| --- | --- | --- | --- |
| [01 — Identity, Access & User Profiles](MODULE_01.md) | Account lifecycle, sessions, verified GitHub user linkage and profile management | Foundation, PostgreSQL, SMTP | FR-01 and FR-02, pp. 5–8 |
| [02 — Workspaces, Teams & Membership](MODULE_02.md) | Tenant boundaries, teams, invitations, roles and revocation | 01 | FR-03, pp. 9–10 |
| [03 — Projects & Milestones](MODULE_03.md) | Project lifecycle, member assignment, milestones and project overview | 01, 02 | FR-04, pp. 11–12 |
| [04 — Tasks, Kanban & Sprints](MODULE_04.md) | Task assignment, backlog, Kanban, sprint lifecycle and completion events | 01–03 | FR-06, pp. 15–16 |
| [05 — GitHub Repository Integration & Sync](MODULE_05.md) | GitHub App installation, repository linking/browsing, initial sync and durable webhooks | 01–03, GitHub App | FR-05, pp. 13–14 |
| [06 — Pull Request Review & Collaboration](MODULE_06.md) | Reviewer assignment, PR diff and history, and attributed review actions | 01–03, 05 | FR-07, pp. 17–18 |
| [07 — Real-Time Team Communication](MODULE_07.md) | Workspace/project channels, DMs, chat history and durable realtime delivery | 01–03, Socket.IO | FR-08, pp. 19–20 |
| [08 — Developer Analytics & Dashboard](MODULE_08.md) | Authorized progress, completion, workload, contribution, review and activity views | 01–06 | FR-09, pp. 21–22, 36 |

## Integration flow

```mermaid
flowchart TD
    M1["01 Identity and profiles"] --> M2["02 Workspaces and teams"]
    M2 --> M3["03 Projects and milestones"]
    M3 --> M4["04 Tasks and sprints"]
    M3 --> M5["05 GitHub repositories and sync"]
    M5 --> M6["06 Pull request review"]
    M3 --> M7["07 Team communication"]
    M4 --> M8["08 Analytics and dashboard"]
    M5 --> M8
    M6 --> M8
```

The diagram shows the primary delivery chain. Each protected service uses current identity and membership. Analytics also reads workspace/team and project context directly through approved read interfaces. The application composes these later integrations after source modules ship.

| Handoff | Contract and ownership |
| --- | --- |
| Session → workspace/project operations and sockets | Module 01 supplies the session and verified principal. Modules 02 and 03 supply current membership, and the affected service applies action/resource policy. |
| Membership removal and archival → dependents | Module 02 owns workspace revocation. Module 03 owns project scope and archive eligibility. Task, repository, review and chat services recheck applicable policies. Module 07 revokes affected live access. History and archive edge cases follow Q04–Q05. |
| Profile reads → source data | Module 01 composes public-field peer policy from 02, assigned projects from 03, approved contribution data from 05 and authorized activity from its source owners. |
| GitHub App connection and user linking | Module 05 owns provider transport and connect/callback routes. Module 01 owns verified user mapping and link policy. Module 06 uses authorized user credentials for attributed writes and Module 05's adapter and PR lookup. |
| GitHub webhook → PR and review state | Module 05 verifies and persists delivery, then syncs repository/PR facts. Module 06 consumes verified review updates idempotently. |
| Project progress → project overview | Module 04 supplies scoped task state/events. Module 08 implements the formula over authorized data. Module 03 displays the shared result via application composition. |

## Overall project workflow

1. A developer registers, verifies their email, signs in and edits their profile. Project, contribution and activity views reflect what that user is allowed to see.
2. An owner creates a workspace. Authorized owners and admins invite members, manage roles and organize teams. Verified invitees accept or decline, then select permitted workspaces.
3. A workspace admin or project lead sets up a project, milestones, membership and deadlines. Leads plan a sprint and assign backlog work. Members move tasks and record completion. Closing the sprint returns unfinished items to backlog.
4. A lead installs or authorizes the GitHub App and links a repository. Members browse branches, files, commits and PRs. Webhooks synchronize local metadata. A lead assigns reviewers, who inspect diffs and submit GitHub-attributed reviews with upstream confirmation.
5. Members use authorized channels and direct messages. Chat persists before broadcast and recovers history after reconnect. Removal revokes current access and affected room delivery.
6. Members and leads select an authorized analytics scope, view progress and activity, and inspect work, contribution and review measures. Project archiving preserves permitted history and blocks further project writes.

## Shared architecture and contracts

- **Frontend.** React/Vite TypeScript SPA with React Router, semantic HTML and shared CSS tokens. Use credential-aware HTTP transport and CSRF handling. Use a collapsible sidebar, mobile drawer, active route, workspace switcher, debounced scoped search, inline validation, skeleton/loading, empty states and confirmations. Use Inter/system sans and the PDF tokens `#080F24`, `#111A32`, `#B83DBA`, `#00E5D4`, `#F1F5F9` and `#94A3B8` for background, surface, primary, secondary, text and muted colors respectively. Verify focus, reduced motion, contrast, keyboard interactions, chart text equivalents and 44 px targets where practical.
- **Backend and integrations.** One Node.js/Express TypeScript modular monolith initially, with REST and Socket.IO behind one HTTPS reverse proxy. The proxy serves the Vite build and forwards API and WebSocket traffic. Express applies session, applicable CSRF/origin checks, validation and resource authorization before controller/service/repository work. Services own transactions, repositories use parameterized SQL and integration adapters own GitHub and SMTP requests. Webhooks have a verified raw-body ingress and database-backed worker. Configure validated startup settings, redacted request logs, bounded liveness/readiness, connection and request limits, and graceful shutdown.
- **Tooling candidates.** The PDF proposes Tailwind or CSS modules for shared styles, Axios or fetch for HTTP, dnd-kit for Kanban, and Recharts for analytics. Backend candidates include express-session with connect-pg-simple, Argon2id, Zod, Helmet, explicit CORS where approved, rate limiting, Socket.IO, Octokit for GitHub App/REST and Nodemailer for SMTP. Verify compatibility during foundation before selecting dependencies.
- **Persistence.** PostgreSQL accessed with `pg`, ordered migrations and synthetic seed data. Use appropriate UUID or stable provider/composite keys, `timestamptz` for instants, explicit foreign keys/constraints and restrictive delete rules. Require tenant/project alignment, scoped parameterized reads and writes, a bounded pool and a single client for each service transaction. Keep migration, runtime and backup privileges separate.
- **REST.** Product paths in module files are relative to `/api/v1`. Use `{ success, data }` or `{ success, error: { code, message } }`, with 204 and empty body for successful deletes. Use 200 reads/updates, 201 creation, 400 validation, 401 authentication, 403 denial, 404 missing/concealed resources per policy, 409 conflicts, 429 throttling, 502 upstream failures, 503 temporary unavailability and 500 for unexpected errors. List limits default to 25 and max out at 100, with scope-bound cursors and deterministic ordering. Approve DTOs and exceptions, then specify them in OpenAPI.
- **Browser and provider trust.** Use secure server-side sessions, CSRF checks, exact origins, HTTPS, Helmet and rate limits. Verify applicable privileged actions and ownership on the API. Use encrypted provider tokens, separately managed secrets, verified callbacks and webhook signatures, safe text rendering, and redacted audits. Test tenant isolation in direct reads, writes, joined aggregates and live rooms. Follow the [security policy](../../SECURITY.md) and the [frontend](../FRONTEND_RULES.md), [backend](../BACKEND_RULES.md) and [database](../DATABASE_RULES.md) rulebooks.

## Implementation sequence and release verification

1. **Architecture validation and foundation.** Resolve applicable [owner decisions](../ASSUMPTIONS_AND_QUESTIONS.md) and obtain explicit Phase 3 approval before Phase 4. Confirm source repository, deployment target, runtime/package compatibility and approved toolchain. Prepare the TypeScript app shells, shared UI/API conventions, migrations, test harness, config and CI. The PDF recommends a Windows development machine with at least 8 GB RAM, preferably 16 GB, and 10 GB free disk. Its local Vite proxy sends `/api` and `/socket.io` to port 5000. The setup uses Node/npm, Git, PostgreSQL, VS Code, Figma, pgAdmin, Postman, browser DevTools, GitHub review and human-reviewed coding assistance. See the [repository architecture](../../ARCHITECTURE.md) for stack choices and adaptations to the PDF examples.
2. **Deliver the eight modules in numbered order.** Establish account/session and profile basics, then tenant membership and project authorization. Implement work tracking and GitHub integration after project scope exists. Integrate reviews after PR lookup and provider credentials. Deliver chat over the established membership model and dashboard aggregates after source data exists. Finish live profile and project-progress integrations on the same contracts used by the source modules.
3. **Verify the integrated MVP.** Each feature needs authorized success and negative cases with persisted outcomes and UI feedback. Use Vitest for service rules, Supertest with disposable PostgreSQL for Express/persistence, socket integration tests and core browser flows. Exercise replay, races, provider denial, archive/revocation and seeded dashboard arithmetic. Verify keyboard use and WCAG AA contrast. The PDF targets local CRUD p95 below 500 ms at 30 concurrent users excluding GitHub calls, chat visible within one second in a normal local test, and zero duplicate message records or webhook effects on retry. These are proposed acceptance targets.
4. **Stage and release.** Use reproducible installs, lint, strict type checks, tests, builds, dependency/secret/static scans and reviewed artifacts. Deploy behind a single HTTPS origin with WebSocket support, private managed PostgreSQL, separate staging/production databases and secrets, and SMTP. Run migrations before startup, smoke-test health/login, register GitHub callback/webhook URLs, and monitor errors, latency, pool pressure and webhook backlog. Use daily encrypted backups, verify a restore to isolated staging, and verify application/schema rollback compatibility. Demonstrate all nine PDF workflows, approved role and GitHub permission matrices, reproducible migrations and accessibility. Prepare README, demo and final report, and require manual production approval.

The PDF proposes twelve weeks and five contributors (pp. 45–46). The [existing four-day implementation plan](../MODULE_IMPLEMENTATION_PLAN.md) records the owner's one-developer deadline and the capacity gap for full scope. The sequence above defines dependencies. Schedule and release decisions remain with the owner under the [development workflow](../../DEVELOPMENT_WORKFLOW.md).

## Source coverage and open contracts

| PDF pages | Coverage in this plan |
| --- | --- |
| 1–4 | Scope, target actors, original nine functional domains and the role of UI illustrations. |
| 5–22 | Individual module plans cover workflows, role intent, screens, field inputs, outputs, endpoint tables, edge cases and advanced delivery. |
| 23–31 | Shared architecture, tools, UI conventions, platform boundaries, request/event flows, state transitions and relational constraints. |
| 32–36 | Each table is assigned to its owning module. The dashboard specifies authorized sources and formulas. |
| 37–44 | Common REST contract, endpoint ownership, project structure, FR-01–FR-09, security and quality criteria. |
| 45–50 | Delivery and team assumptions, verification and release gates, deployment/recovery, enhancement ownership and definition of done. |

Q01 tracks GitHub account linking and chat presence, typing and search where the PDF gives conflicting core/advanced signals. Q02–Q03 track incomplete endpoint paths and missing DTOs. Q04–Q05 track permissions and lifecycle rules. Q06–Q10 cover providers, operational settings, metric details, verification and deployment choices. The individual module plans preserve the requirements pending those decisions.
