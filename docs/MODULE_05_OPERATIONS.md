# Module 05 operations

Use a separate GitHub App and a separate PostgreSQL database for each deployed environment. The Module 05 MVP uses a personal installation with selected repositories and proof-only user authorization. Keep the deployment at one API and worker instance so the process-local upstream budgets apply to all traffic.

## GitHub App setup

1. Set `PUBLIC_ORIGIN` to the HTTPS CodeSync origin that serves both the frontend and API. Register its `/api/v1/github/callback` URL as both the setup URL and user authorization callback. Leave **Request user authorization (OAuth) during installation** unchecked to keep setup and authorization separate.
2. Enable the webhook at the same origin under `/api/v1/github/webhooks`. Enable SSL verification, set a random webhook secret, and subscribe to **Push**, **Pull request**, and **Repository**. GitHub supplies installation and repository-selection lifecycle events for the App. Confirm the signed ping reaches the service.
3. Grant repository **Metadata**, **Contents**, and **Pull requests** read access. Install on an approved personal account and select only the repositories needed in CodeSync. Begin connection from CodeSync using a Workspace Owner or Admin. Use **Authorize existing installation** when GitHub returns from setup without correlated state.
4. Set `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_PRIVATE_KEY_FILE`, and `GITHUB_WEBHOOK_SECRET` through runtime configuration. Mount the PEM at the configured path with read access limited to the integration runtime. Use the secret store for the client and webhook secrets. Keep all six fields blank for a local instance without GitHub configuration.
5. Exclude query strings from callback access logs and redact `Authorization`, cookies, webhook signatures, request bodies, and repository contents at the proxy. Set ingress request deadlines below GitHub’s 10-second delivery window. Permit up to 2 MiB of original JSON at the webhook endpoint.

## Run and verify

From the repository root in PowerShell, configure the database and SMTP using the [README](../README.md). Apply migrations with the migration identity. The server uses the restricted runtime identity.

```powershell
npm.cmd ci
npm.cmd run db:migrate
npm.cmd run dev:api
# In a separate terminal
npm.cmd run dev:web
```

For the HTTPS staging origin, build and start the application behind the configured reverse proxy.

```powershell
npm.cmd run build
npm.cmd run db:migrate
npm.cmd run start
```

Set `TEST_DATABASE_URL` to a loopback administrator URL on an isolated PostgreSQL cluster. The test harness creates disposable roles and databases. Use the test GitHub App and selected test repositories for live acceptance only.

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run test
npm.cmd run test:integration
npm.cmd run test:e2e
npm.cmd audit --audit-level=high
```

## Acceptance evidence

The local suites use synthetic GitHub responses and a disposable PostgreSQL cluster. The [integration suite](../backend/test/integration/github-repositories.test.ts) exercises callback state and replay, scope checks, repository linking, pinned browsing, throttling, sync, access loss, webhook registration and recovery. The [migration test](../backend/test/integration/github-migration.test.ts) upgrades populated migration 005, verifies the restricted runtime role, and checks cross-workspace referential integrity. The [browser flow](../tests/e2e/module05.spec.ts) verifies GitHub initiation through the real browser request pipeline and accessible dialog focus. The [responsive preview test](../tests/e2e/module05-visual.spec.ts) covers 375- and 1280-pixel layouts, inert text, reduced motion and revoked access.

On 2026-12-11, Windows verification against disposable PostgreSQL 17 and Chromium via the Edge channel recorded 23 unit, 62 integration and 15 browser tests passing. Format, lint, typecheck, build, migration CLI and built API readiness checks passed. The npm audit reported zero known vulnerabilities. This evidence includes Modules 01–04 regression suites.

GitHub verification is pending G01–G03 against an isolated App. Release evidence remains pending for the staged HTTPS and proxy configuration, effective GitHub permissions, delivery timing, credential rotation, ASVS review, approved load targets, and backup restoration. Modules 06 and 08 remain gated on their owning contracts.

## Deliveries, recovery and rollout

Repository rows hold the initial work schedule. Deliveries and import jobs use durable leases, and a process restart can recover an expired lease. Watch failed-work audit events and the age of due deliveries and imports. GitHub redelivery uses the original delivery ID. Redeliver an ingress failure from the GitHub App’s recent deliveries after confirming the endpoint and database are healthy. If a delivery already has a terminal outcome, inspect the safe classification and the affected access gate before any remediation. [GitHub failed delivery guidance](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries)

For staging acceptance, exercise install and OAuth, repository selection, push, reopen and merge, selection removal, suspension, restored access, an intentionally failed delivery followed by redelivery, and key and secret rotation. Record observed callback parameters without their values, permissions, subscribed events, route status, worker acknowledgement, and recovery timings. Verify a restore to an isolated database before release. For rollout rollback, stop the worker and revert to the previously deployed application while retaining migration 006 and its rows. Verify schema compatibility before resuming workers.
