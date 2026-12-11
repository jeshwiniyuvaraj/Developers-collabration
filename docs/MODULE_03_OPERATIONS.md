# Module 03 operations

[Approved scope](ASSUMPTIONS_AND_QUESTIONS.md) · [Module specification](modules/MODULE_03.md) · [OpenAPI](openapi.yaml) · [Local setup](../README.md#local-setup)

## Deploy and recover

Apply migration 004 with the migration role before starting the application. The migrator applies the chain in order, verifies stored checksums, and rolls back on failure. Migration 004 adds `codesync.projects`, `codesync.project_members`, and `codesync.milestones` with scoped foreign keys, indexes, and runtime grants. It preserves existing identity and workspace records. The runtime may write project fields and memberships within the service policy. Only the migration role can administer the schema.

Keep the schema and application versions in step. A Module 02 application has no transactional hook for deleting project grants before workspace exit. Once Module 03 data exists, fix migration or application defects forward with the Module 03 exit hook available. For an approved full rollback, restore a verified pre-upgrade backup and account for writes since that backup before reopening traffic. Never remove committed project data as a routine rollback.

Module 03 uses the shared database, session, origin and API rate-limit settings. Before opening traffic, check `/health/ready` with the runtime account and smoke-test project creation and workspace exit using isolated fixtures.

## Authorization and integrations

- **Workspace exit.** Module 02 owns leave and removal. Its composition callback receives the same client after the workspace lock. Module 03 locks affected projects in UUID order and checks lead continuity before removing assignments, including security cleanup on archived projects. A last lead must be replaced before ordinary exit. The safe failure is `409 MEMBERSHIP_DEPENDENCY`. Existing Module 01 account/session revocation applies at the identity boundary.
- **Project actions.** Workspace detail exposes `can_create_project`. Project detail exposes server-derived edit, archive, membership and milestone action flags. Project write routes reauthorize after acquiring the workspace and project locks. Downstream local writers can use `ProjectsService.requireWriteEligibility` with their transaction client, then enforce their own action and row constraints. `checkVisibility` and `isCurrentAssignee` support scoped authorization and assignment checks.
- **Project access changes.** In-process notifications publish only after membership or archive transactions commit. Consumers must re-read current permissions from durable state. Audit records contain scoped identifiers, action and time, with request IDs for Module 03 REST mutations. Monitor `project_access_notification_failed`. Module 07 subscription convergence remains gated.
- **Canonical progress.** `GET /projects/{id}` returns `{ state: "unavailable" }` until the Module 04 task source and Module 08 scoped adapter are connected. The composition boundary receives the verified principal and `workspace_id` and `project_id`. A temporary adapter outage returns the same fallback. Authorization failures propagate.
- **Dependent operations.** Modules 04–08 still own task cleanup, provider projections, external review admission and reconciliation, socket behavior, and analytics. The transaction-bound cleanup hook is available at composition. Enable an integration only with its owning contract and acceptance evidence. The Module 01 profile project projection also remains gated.

## Verification commands

Set `TEST_DATABASE_URL` to an administrator URL for an isolated loopback PostgreSQL cluster. The harness creates and removes randomly named databases and roles. It also starts a local SMTP test sink. Chromium can be installed with Playwright, or set `PLAYWRIGHT_CHANNEL=msedge` to use an installed Edge browser.

```powershell
npm.cmd run format:check
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:integration
npm.cmd run test:e2e
npm.cmd run build
npm.cmd audit --audit-level=high
git diff --check
```

The [REST and concurrency suite](../backend/test/integration/projects.test.ts), [migration suite](../backend/test/integration/projects-migration.test.ts) and [browser suite](../tests/e2e/module03.spec.ts) use synthetic fixtures. Browser coverage includes 360 px, 768 px and 1280 px viewports, keyboard confirmation, scoped workspace switching and delayed responses.

## Acceptance and release boundaries

| Cases | Evidence or dependency |
| --- | --- |
| M03-01–10, M03-12–14 | REST fixtures exercise project creation and rollback, literal filtering and signed pages, permissions and grant cleanup, milestone reads and writes, date validation, explicit transitions and durable archival. |
| M03-11 | Inapplicable. The approved scope excludes milestone deletion. |
| M03-15 | Edge browser tests cover field errors and focus, desktop and mobile workflows, tablet read-only history and late workspace responses. |
| M03-S01–S09 | REST fixtures cover current identity, scoped roles, concealed resources, grant ceilings, Origin and CSRF, safe errors and throttling. Browser coverage includes rendering user-supplied text. |
| M03-D01–D05 | Disposable PostgreSQL proves the populated migration 003 upgrade and fresh app setup, privileges and scoped constraints, both lock orderings for archive and milestone writes, competing grants and lead changes, workspace exit and rollback, and plans on representative seeded rows. |
| M03-I01 | The local leave, removal and rejoin behavior is exercised through REST. Live subscription eviction awaits Module 07. |
| M03-I02–I03 | Canonical project and dashboard consistency awaits Modules 04 and 08. The REST adapter fixture verifies the separate zero-denominator and genuine 0% response shapes. |
| M03-I04 | The REST suite covers unavailable progress, a transient adapter outage, recovery and propagated authorization denial. The browser covers fallback and retry. |
| M03-I05–I07 | Dependent archive operations, tracked GitHub writes and profile projection await their owning modules and approved contracts. |

Production release requires staging verification, reviewed release controls, and the approval specified in the development workflow.

### Recorded verification

Verified on Windows with Node.js 24.19.0, npm 11.17.0, PostgreSQL 17.12 on loopback, and Playwright using Microsoft Edge.

| Command or check | Observed result |
| --- | --- |
| `npm.cmd run format:check`, `npm.cmd run lint`, `npm.cmd run typecheck` | Passed. The repository-wide formatting check ran with access to the existing ignored local tooling directory. |
| `npm.cmd test` | 9 tests passed across 3 files. |
| `npm.cmd run test:integration` | 38 tests passed across 5 files, including fresh and upgrade migrations, Module 03 REST and concurrency, and Module 01/02 regressions. |
| `npm.cmd run test:e2e` | 9 browser tests passed, including 2 Module 03 tests and 7 Module 01/02 regression tests. |
| `npm.cmd run build` | Passed. The bundler reported React Router's `use client` directive as a warning. |
| `npm.cmd audit --audit-level=high` | 0 vulnerabilities reported. |
| `git diff --check`, OpenAPI YAML/reference and local documentation link checks | Passed. All 13 Module 03 operations are present. |
