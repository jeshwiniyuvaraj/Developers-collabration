
# Module 04 operations and verification

Tasks, Kanban and sprints implement the approved FR-06 baseline. Start with the [Module 04 specification](modules/MODULE_04.md), [owner approval](ASSUMPTIONS_AND_QUESTIONS.md#module-04-owner-approvals), and [OpenAPI contract](openapi.yaml).

## Rollout and recovery

Apply migration `005_tasks_and_sprints.sql` with the separate migration role before starting the application. The migration adds empty sprint, task and event relations, scoped indexes and runtime-role grants. It takes PostgreSQL foreign-key definition locks on existing user, project and project-grant tables. Schedule it during a low-write period and run the checksummed migrator again to confirm idempotent startup. There is no historical task backfill.

Deploy the cleanup-capable application before permitting task assignment. Once tasks refer to project grants, older applications cannot remove those grants. Recover forward with an application and migration version that preserves cleanup. If a restore is required, restore a verified backup in an isolated environment, reconcile application writes made after the backup, and obtain owner authorization before replacing live data. Use daily encrypted backups and record the restored recovery point and elapsed recovery time. Verify readiness, runtime privileges, visible board state, sprint counts and transition history on the restored copy.

## Limits and audit

Module 04 shares the existing network, principal and workspace counters. The 60-second defaults allow 180 reads and 60 writes per network/workspace and 90 reads and 30 writes per principal. Use `RATE_NETWORK_READS`, `RATE_NETWORK_WRITES`, `RATE_SCOPED_READS`, `RATE_SCOPED_WRITES` and `RATE_WINDOW_SECONDS` if deployment has approved overrides. A client receiving 429 should use `Retry-After`.

Writes use a one-second lock timeout, a three-second statement timeout, and up to 5,000 rows in a closure, cleanup or rank batch. Limits abort the whole transaction. Uncertain outcomes require an authorized refetch. A close can be replayed with the accepted version once the committed state is known. Patch, delete and reorder conflicts require current versions and, where applicable, fresh placement anchors. A repeated create may create another record.

The log sink should retain `task_deleted`, `sprint_closed`, and `task_assignment_cleanup` records for 90 days. Store only the redacted metadata supplied by the application. Correlate it with the request ID when present. Store transition history with no automatic purge. Closed progress remains frozen after later assignment cleanup. An authorized reporting adapter can read completion facts and deletion metadata through the in-process `taskFacts` snapshot. Module 08 owns historical deletion eligibility and the canonical project progress calculation.

## Local verification

Set `TEST_DATABASE_URL` to a disposable loopback cluster administrator URL as described in the [README](../README.md#verification). The test harness creates independent databases and roles. Playwright serves the Module 04 fixture on port 4178.

```powershell
npm.cmd exec -- vitest run backend/src/modules/tasks/tasks.test.ts
npm.cmd exec -- vitest run backend/test/integration/tasks.test.ts backend/test/integration/tasks-migration.test.ts backend/test/integration/tasks-load.test.ts --no-file-parallelism
npm.cmd run test:e2e -- tests/e2e/module04.spec.ts
npm.cmd run format:check
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run test
npm.cmd run test:integration
npm.cmd run build
npm.cmd run test:e2e
npm.cmd audit --audit-level=high
```

Acceptance covers the runtime SQL grants, fresh/seeded migration paths, session and CSRF enforcement, project concealment, field policy, scoped cursors, transitions, repacks, version conflicts, rollback, activation and closure races, revocation, reporting inputs and browser workflows. The performance fixture exercises 30 concurrent clients against a 500-card project. The automated browser flows exercise Chromium at 375 and 1280 pixels, keyboard focus, reduced motion and a scoped tenant switch.

### Local evidence, 2026-12-10

| Check | Observed result |
| --- | --- |
| Vitest and PostgreSQL | 12 unit tests and 54 integration tests passed, including Modules 01–03. The migration tests cover the fresh chain, a seeded 004 upgrade, the runtime role and representative index plans. |
| Playwright | 13 Chromium browser tests passed, including three Module 04 cases for keyboard and pointer moves, stale conflicts, scoped response handling, filtered paging, and confirmed sprint closure. |
| Mixed task CRUD | p95 was 380 ms for 30 concurrent clients against 500 existing cards. The target is below 500 ms. |
| Closure and repack | The 501-task close finished in 151 ms end to end, including 500 transfers and a repack of 1,000 backlog ranks. This elapsed time bounds the lock hold from above. |
| Local restore | A PostgreSQL 17 custom-format backup restored into a second disposable database in 850 ms including readiness and data checks. The drill verified migration registration, runtime access, the Closed sprint, frozen counts, and transition history. The recovery point was 2026-12-10 14:05:15 UTC. |
| Dependency audit | `npm.cmd audit --audit-level=high` reported zero vulnerabilities. |

Before production, also capture the staged smoke run, live TLS and proxy settings review, retained audit handling, isolated backup restore, and the applicable ASVS 5.0.0 Level 2 control evidence. The release owner approves rollout after reviewing these results.
