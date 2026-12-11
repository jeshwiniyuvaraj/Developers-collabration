# CodeSync

CodeSync provides verified accounts, PostgreSQL sessions, personal profiles, workspaces and teams, scoped projects and milestones, tasks and sprints, and linked GitHub repositories. Repository access, file browsing, and synchronization run through a configured GitHub App. Canonical project progress awaits Module 08.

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

Run one API and one Vite instance per checkout. If the API reports that port 5000 is in use, check [its readiness endpoint](http://127.0.0.1:5000/health/ready) before starting a second instance. If Vite reports an existing process on port 5173, use the running frontend or stop that checkout’s watcher before restarting it.

After a restart, start PostgreSQL before starting the API. If this checkout uses the local Windows cluster under `.local/pg-dev` on port 55433, run the command below in a separate PowerShell terminal with PostgreSQL 17 installed. The browser retries temporary session check failures and resumes when the API is reachable.

```powershell
& 'C:/Program Files/PostgreSQL/17/bin/postgres.exe' -D .local/pg-dev -h 127.0.0.1 -p 55433
```

After signing in, open **Workspaces** to create a workspace, invite a verified account, or manage teams. Open invitation emails through the same app origin configured in `PUBLIC_ORIGIN`. If account verification is needed, complete it and reopen the original invitation link. The default invitation expiry is 72 hours. The optional workspace settings in [.env.example](.env.example) control expiry, resend cooldown, and retention.

Open **Projects** in the main navigation and choose a workspace, or follow **Projects** from a workspace. Workspace Owners and Admins can create projects. Use **Members** to assign existing verified workspace members and **Milestones** to track due dates. Use the archive filter to find read-only project history.

Open **Tasks and sprints** from your project. Create tasks in the unscheduled backlog, drag cards or use their **Move** controls, and open task details to edit, assign, transfer or view history according to your permissions. Use **Sprints** to plan, activate and close a sprint. Closing moves unfinished work to the unscheduled Backlog and preserves the completion totals.

## GitHub repository integration

Apply migration `006_github_repositories.sql` with `npm.cmd run db:migrate`. Set the six `GITHUB_` variables in `.env.example` using a test GitHub App with selected repositories. Run the API and web development commands above, open **Repositories**, and choose a workspace and project. A Workspace Owner or Admin can connect the installation, and an authorized project manager can link a selected repository. The API process runs the durable synchronization worker when the App is configured. [Module 05 setup, webhook registration, and live verification](docs/MODULE_05_OPERATIONS.md)

## Pull request review and collaboration

Apply migration `007_pull_request_reviews.sql` using the existing migration account. Start the API and web processes and open **Reviews**. Select a workspace and project with a linked repository. The review screens include an open-PR queue, local assignments, changed files, attributed comments and reviews, and synchronized history. Assignments are local and can be removed by an authorized manager. The PR detail shows the status of pending or uncertain submissions. Check the recorded status before trying again.

```powershell
npm.cmd ci
npm.cmd run db:migrate
npm.cmd run dev:api
npm.cmd run dev:web
```

Run the last two commands separately. Keep PostgreSQL and the configured SMTP service running.

To enable GitHub review integration in an authorized development environment, configure the existing App credentials in `.env` using the names from `.env.example`, enable expiring user tokens, and set `GITHUB_REVIEWS_ENABLED=true`. Use a GitHub App installed on selected isolated test repositories. Set repository permissions to Metadata read, Contents read and Pull requests write. Register the same CodeSync OAuth callback and signed webhook URL used for Module 05. In addition to the existing events, subscribe to Pull request review. GitHub sends the user authorization revocation event automatically. Existing installations must accept the upgraded permission. CodeSync requests read-only installation tokens and uses the user's expiring authorization for comments and reviews. Each author and reviewer test account should have only the access needed for its test role. [GitHub App user authorization](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)

Set `GITHUB_REVIEW_CREDENTIAL_KEY` to a dedicated random 32-byte base64url value through your local secret configuration. Start **Connect GitHub for reviews** from the protected review screen. The application encrypts the expiring access credential server-side. Expiry requires reauthorization. Disconnecting ends the local capability. GitHub App authorization can also be revoked in GitHub. Preserve the credential encryption key during maintenance. Key changes require users to reconnect. Restrict database and configuration access to authorized operators.

Review sync imports a bounded history for a comparison and records coverage. Reviews from older heads remain visible in history. A provider response loss can leave a receipt unknown even if a review later appears in canonical history. CodeSync reconciles exact attributable evidence with read-only provider requests. An unidentified result needs operator investigation and the earlier key remains protected. For diagnosis, use the redacted submission ID and the isolated GitHub audit trail.

For local verification, point `TEST_DATABASE_URL` at an isolated loopback PostgreSQL administrator URL. The API integration suite mocks GitHub's HTTP responses while using real Express handlers and PostgreSQL. The browser suite uses the local frontend and synthetic responses for browser-only failure cases.

```powershell
npm.cmd test
npm.cmd run test:integration
npm.cmd run test:e2e -- tests/e2e/module06.spec.ts
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run build
```

Live GitHub verification is pending. With the isolated App and author/reviewer accounts, verify attribution, provider denials, permission upgrade, comments and review-body operations, commit movement, dismissal webhook delivery, and credential revocation before production activation. Keep the review integration disabled in environments that lack approved permissions and operational ownership.

## Realtime conversations

Run migration `008_team_communication.sql` with the existing migration account. Run the API and web processes on the same configured origin and open **Conversations**. Select a workspace, then open its channels or start a direct message with a current workspace member.

```powershell
npm.cmd ci
npm.cmd run db:migrate
npm.cmd run dev:api
npm.cmd run dev:web
```

Start PostgreSQL and the configured SMTP service first. Run the last two commands in separate terminals.

Socket.IO uses the API's existing HTTP server at `/socket.io`. Vite proxies the Socket.IO path on the same origin as REST. Production proxies must forward `/api` and `/socket.io` to the same backend instance, support WebSocket upgrades, preserve the browser Origin, and allow polling requests. Use an exact HTTPS `PUBLIC_ORIGIN`. Socket.IO uses the existing session cookie and a session-bound CSRF token. A separate broker and shared adapter are outside the single-instance release.

Chat writes use PostgreSQL for deduplication, message versions, and reconnect checkpoints. A dropped notice or acknowledgement is recoverable through authorized reads. Retrying an uncertain send uses its original message ID. Opening a previously granted direct message after returning to a workspace restores only the caller's access to retained history. Deleting a message clears its live body and leaves a tombstone.

Set `TEST_DATABASE_URL` to the administrator URL for an isolated loopback PostgreSQL cluster. The socket integration tests use a real local Socket.IO client. The browser test uses separate signed-in contexts and reports end-to-end message delivery latency.

```powershell
npm.cmd test
npm.cmd run test:integration
npm.cmd run test:e2e -- tests/e2e/module07.spec.ts
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run build
```

Staging verification should exercise the actual HTTPS proxy, write and revoke access across two authenticated browser sessions, check readiness and shutdown, and prove recovery after restoring an isolated backup. See [the Module 07 protocol and acceptance criteria](docs/modules/MODULE_07.md).

## Development demo data

With the development database running and `.env` configured, run the commands below in PowerShell. Replace `codesync` with the exact database name in your local `DATABASE_URL` if you chose a different name. The seeder uses the runtime database role and requires an explicit `NODE_ENV=development` or `NODE_ENV=test`, a loopback database and app origin, and the database-name confirmation. On its first successful run it inserts the entire dataset in one transaction. Subsequent runs preserve changes you made to the demo workspace, including password changes and deleted tasks.

```powershell
npm.cmd run db:migrate
New-Item -ItemType Directory -Force .local | Out-Null
$demoPasswordFile = '.local/codesync-demo-password.txt'
if (-not (Test-Path -LiteralPath $demoPasswordFile)) {
  $demoPassword = node -e "process.stdout.write(require('node:crypto').randomBytes(24).toString('base64url'))"
  Set-Content -LiteralPath $demoPasswordFile -Value $demoPassword -NoNewline
}
$env:DEMO_SEED_PASSWORD = (Get-Content -LiteralPath $demoPasswordFile -Raw).Trim()
npm.cmd run db:seed -- codesync
Remove-Item Env:DEMO_SEED_PASSWORD
```

Open `.local/codesync-demo-password.txt` locally for the shared demo password used on the first run. Each account gets its own Argon2id salt. The `.local` directory is ignored by Git.

| Demo email                 | Access                                                 |
| -------------------------- | ------------------------------------------------------ |
| `alex@demo.codesync.test`  | Harbor Transit Lab and Harbor Research Sandbox owner   |
| `priya@demo.codesync.test` | Transit workspace admin                                |
| `mateo@demo.codesync.test` | Rail Arrival API lead                                  |
| `linh@demo.codesync.test`  | Assigned project member and accessibility project lead |
| `noor@demo.codesync.test`  | Workspace member without project assignments           |
| `hana@demo.codesync.test`  | Cedar Field Observatory owner in a separate tenant     |
| `eli@demo.codesync.test`   | Verified recipient with a pending invitation           |
| `sam@demo.codesync.test`   | Unverified account for the email verification flow     |

Sign in as Alex for the transit workspace's member roster, teams, invitations, activity, milestones, task board, and sprint history. Use the Rail Arrival API project for task search and pagination. The Harbor Research Sandbox has no projects. The Legacy Timetable Export project demonstrates archived history. For invitation acceptance, reissue Eli's invitation through the application with a local mail catcher. The seeded invitation has no usable token.

The synthetic GitHub installation and repositories are held or revoked and have no scheduled work. Their commit, pull request, and delivery facts demonstrate stored relationships. The API exposes safe repository status views. Live branches, files, commit and PR views require a real authorized GitHub connection. Profile contribution attribution and analytics are outside the seeded modules. Sessions and security tokens are issued by the normal application workflows.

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

To use a locally installed Edge browser, set `PLAYWRIGHT_CHANNEL=msedge` in the test shell and run `npm.cmd run test:e2e`. Playwright uses ports 4175 and 4176 for the frontend fixtures.

The Module 03 fixture also uses port 4177. Run the project tests independently with the same disposable PostgreSQL configuration.

```powershell
npm.cmd exec -- vitest run backend/src/modules/projects/projects.test.ts
npm.cmd exec -- vitest run backend/test/integration/projects.test.ts backend/test/integration/projects-migration.test.ts --no-file-parallelism
npm.cmd run test:e2e -- tests/e2e/module03.spec.ts
```

Run Module 04 independently using the same disposable PostgreSQL setup. Its browser fixture uses port 4178.

```powershell
npm.cmd exec -- vitest run backend/src/modules/tasks/tasks.test.ts
npm.cmd exec -- vitest run backend/test/integration/tasks.test.ts backend/test/integration/tasks-migration.test.ts backend/test/integration/tasks-load.test.ts --no-file-parallelism
npm.cmd run test:e2e -- tests/e2e/module04.spec.ts
```

To verify Module 01 on its own, use the same isolated PostgreSQL setup and run the identity and profile suites. The browser suite starts its own frontend and API and uses a local SMTP test server. After signing in, open **My profile** or **Account settings** to exercise the workflows manually.

```powershell
npm.cmd exec -- vitest run backend/src/modules/auth/auth.schema.test.ts --exclude "**/.local/**"
npm.cmd exec -- vitest run backend/test/integration/identity.test.ts --exclude "**/.local/**" --no-file-parallelism
npm.cmd run test:e2e -- tests/e2e/module01.spec.ts
```

## Production operation

Set `NODE_ENV=production`, an HTTPS `PUBLIC_ORIGIN`, `DATABASE_TLS=true`, and `SMTP_MODE=starttls` or `tls`. Supply database, SMTP and session secrets through the deployment environment. Set `TRUSTED_PROXY_CIDRS` only for proxies that replace untrusted forwarding headers. Serve the SPA and API from one HTTPS origin through that proxy, and keep the application listener private. Apply migrations with the separate migration account before starting the application. Readiness checks the runtime role and schema access.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run db:migrate
npm.cmd run start
```

Listen for `mail_delivery_alert`, `identity_cleanup_failed`, `workspace_cleanup_failed`, `project_access_notification_failed`, and readiness failures in the log sink. Use a dedicated sender and validate SMTP, TLS and proxy configuration in staging. Apply migration 005 with the cleanup-capable Module 04 application before enabling task assignment. See the [Module 01 operations notes](docs/MODULE_01_OPERATIONS.md), [Module 02 operations notes](docs/MODULE_02_OPERATIONS.md), [Module 03 operations notes](docs/MODULE_03_OPERATIONS.md), and [Module 04 operations and verification notes](docs/MODULE_04_OPERATIONS.md).

- [Architecture proposal PDF](Codesync%20sys%20arch.pdf)
- [PDF alignment review and browser verification](docs/PDF_ALIGNMENT.md)
- [Requirements and proposed architecture](ARCHITECTURE.md)
- [Open decisions for the owner](docs/ASSUMPTIONS_AND_QUESTIONS.md)
- [Modules 01–04 API contract](docs/openapi.yaml)
- [Planned repository structure](PROJECT_STRUCTURE.md)
- [Security policy](SECURITY.md)
- [Agent instructions](AGENTS.md), [constraints](CONSTRAINTS.md), and [development workflow](DEVELOPMENT_WORKFLOW.md)
