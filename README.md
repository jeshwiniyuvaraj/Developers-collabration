# CodeSync

CodeSync Module 01 provides email verification, password sign-in and recovery, PostgreSQL sessions, and personal profile and account settings. Peer profiles are concealed. Assigned projects, contributions, recent activity, verified GitHub identity, and live socket revocation depend on later modules.

## Local setup

Use a patched Node.js 24 or 26 LTS release, npm 11, PostgreSQL 17 or 18, and an SMTP server. The example uses [Mailpit](https://mailpit.axllent.org/docs/install/) as a loopback SMTP server and test inbox.

From the project root in PowerShell, install dependencies, copy the example, and create a development database. Use a PostgreSQL administrator account for the one-time bootstrap. The command prompts for separate migration and runtime passwords.

```powershell
npm.cmd ci
if (-not (Test-Path -LiteralPath .env)) { Copy-Item .env.example .env }
psql -X -h 127.0.0.1 -U postgres -d postgres -f database/dev-bootstrap.sql
node -e "const fs=require('node:fs'); const text=fs.readFileSync('.env','utf8'); const key=require('node:crypto').randomBytes(32).toString('base64url'); fs.writeFileSync('.env',text.replace(/^SESSION_SECRET=$/m,'SESSION_SECRET='+key));"
```

The command fills an empty `SESSION_SECRET` directly in `.env`. Set `DATABASE_URL` to your `codesync_runtime` account and `MIGRATION_DATABASE_URL` to your `codesync_migration` account, both pointing to `codesync`. Use PostgreSQL URLs with percent-encoded credential characters and no URL query options. On Windows, add the PostgreSQL `bin` directory to PATH or invoke `psql.exe` by its full path. If you already have a dedicated development database, use the same role separation and grant the `codesync_app` group to the runtime login.

Start these commands from the project root. Run the last three commands in separate terminals.

```powershell
npm.cmd run db:migrate
mailpit --listen 127.0.0.1:8025 --smtp 127.0.0.1:1025
npm.cmd run dev:api
npm.cmd run dev:web
```

Open [CodeSync](http://localhost:5173/auth) and use the [Mailpit inbox](http://127.0.0.1:8025) for verification and recovery links. If using a different app origin, set `PUBLIC_ORIGIN` to that exact origin. To enable avatars, set `AVATAR_ORIGINS` to a comma-separated list of approved HTTPS origins. The API applies the same allowlist as the production CSP.

## Verification

Use an isolated loopback PostgreSQL cluster for tests. Set `TEST_DATABASE_URL` to its administrator URL. The test harness creates randomly named disposable databases and roles and removes them after each suite. Test SMTP runs locally on an ephemeral port.

```powershell
npm.cmd run format:check
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run test
npm.cmd run test:integration
npm.cmd run build
npx.cmd playwright install chromium
npm.cmd run test:e2e
npm.cmd audit --audit-level=high
```

To use a locally installed Edge browser, set `PLAYWRIGHT_CHANNEL=msedge` in the test shell and run `npm.cmd run test:e2e`. Playwright uses port 4175 for the frontend fixture.

## Production operation

Set `NODE_ENV=production`, an HTTPS `PUBLIC_ORIGIN`, `DATABASE_TLS=true`, and `SMTP_MODE=starttls` or `tls`. Supply database, SMTP and session secrets through the deployment environment. Set `TRUSTED_PROXY_CIDRS` only for proxies that replace untrusted forwarding headers. Serve the SPA and API from one HTTPS origin through that proxy, and keep the application listener private. Apply migrations with the separate migration account before starting the application. Readiness checks the runtime role and schema access.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run db:migrate
npm.cmd run start
```

Listen for `mail_delivery_alert`, `identity_cleanup_failed`, and readiness failures in the log sink. Use a dedicated sender and validate the real SMTP, TLS and proxy configuration in staging. The first migration creates an empty identity schema and does not adopt existing tables. For deployment details and the effective defaults, see the [Module 01 operations notes](docs/MODULE_01_OPERATIONS.md).

- [Architecture proposal PDF](Codesync%20sys%20arch.pdf)
- [Requirements and proposed architecture](ARCHITECTURE.md)
- [Open decisions for the owner](docs/ASSUMPTIONS_AND_QUESTIONS.md)
- [Module 01 API contract](docs/openapi.yaml)
- [Planned repository structure](PROJECT_STRUCTURE.md)
- [Security policy](SECURITY.md)
- [Agent instructions](AGENTS.md), [constraints](CONSTRAINTS.md), and [development workflow](DEVELOPMENT_WORKFLOW.md)
