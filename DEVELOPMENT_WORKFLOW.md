# Development workflow

## Work sequence

1. Read [AGENTS.md](AGENTS.md).
2. Read [CONSTRAINTS.md](CONSTRAINTS.md).
3. Load relevant skills from `.agents/skills`.
4. Inspect the working tree, existing entry points, contracts, migrations, tests, and dependency graph. Preserve unrelated work.
5. Identify requirements and impacted roles, states and data. Trace acceptance criteria to PDF pages or approved decisions. Record ambiguity and ask before implementing affected behavior.
6. Plan small slices with affected files, acceptance tests, migration and rollback considerations, and a verification plan. Respect the current phase gate.
7. Identify dependencies and risks, including authorization, retries, partial failure, concurrent writes, and upstream behavior. Verify proposed dependency compatibility and advisories against official sources.
8. Implement in small logical steps through normal entry points. Keep changes scoped and maintain compatible interfaces during transitions.
9. Write focused unit and integration tests, plus UI, browser or security regressions as applicable. Verify persisted outcomes and denied requests.
10. Run formatting, lint, strict type checks, relevant test suites, and production build once tooling exists. Inspect the exact failing checks, fix in scope, and rerun them.
11. Run applicable secret, dependency and static scans. Review applicable ASVS controls and tenant, session, CSRF and trust-boundary tests.
12. Review the diff against acceptance, architecture, security and compatibility. Obtain peer review before merge. Follow repository branch and commit conventions.
13. Update OpenAPI, migration notes, environment examples, setup, or operational docs when affected. Record scope and contract decisions.
14. Report files and behavior changed, commands and observed results, risks, and remaining issues. Flag documentation-only work as such.

## Approval and delivery

| Phase | Exit criteria |
| --- | --- |
| 1. Analysis | Trace the full PDF to modules, roles, contracts, data, NFRs, security and decision gaps. |
| 2. Engineering documentation | Save standards, architecture, structure, security policy, workflow and discoverable skills. |
| 3. Architecture validation | Check consistency, present open decisions and obtain explicit owner approval to start Phase 4. |
| 4. Foundation | After approval, establish TypeScript apps, validated config, database roles and migrations, lint, formatting, tests, build and CI. Confirm compatibility on the target host. |
| 5. Modules | Deliver authenticated vertical slices in dependency order. Prove access decisions, persistence and failure behavior for each slice. |
| 6. Release | Verify all nine workflows, security, accessibility, performance and recovery. Deploy to staging, smoke test and require manual production approval. |

Module sequencing follows the PDF (pp. 45–46). Build identity and sessions, profiles and workspace membership, then teams and projects. Deliver tasks and sprints and GitHub synchronization before reviews and dependent analytics. Build chat after membership handling, then validate cross-module behavior. The 12-week schedule and five-developer allocation are proposal inputs.

## Verification evidence

Record command, environment, outcome, and unresolved failures in the task report or PR. In CI use reproducible lockfile installs, strict type checks, lint, tests and production builds. Test migrations on a fresh database and against the prior deployed shape where applicable. Use Vitest for rules, Supertest with disposable PostgreSQL for API/persistence, component tests for UI behavior, and browser tests for core workflows. Exact tools and scripts are confirmed in Phase 4. Postman may supplement automated tests. Release evidence includes stage smoke tests, a reviewed authorization matrix, GitHub permission checks, and a successful restore drill. Documentation-only work requires link, scope and consistency checks, skill validation where affected, and diagram checks.
