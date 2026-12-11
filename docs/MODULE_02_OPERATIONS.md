# Module 02 operations

## Database rollout

Apply `npm run db:migrate` with the migration account before starting the new application. Migration 003 adds workspace, membership, team, invitation and workspace activity relations and grants. The supported prior schema is Module 01 at migrations 001 and 002. The migration creates new relations and indexes and adds references to the existing users relation. It does not rewrite existing identity data or import unversioned workspace tables. Schedule the rollout with normal migration lock monitoring.

If 003 fails, the migration runner rolls back its transaction. Correct the failure and rerun migrations. If application rollback is required after 003 commits, the previous Module 01 build can continue using its existing tables and grants. Retain 003 and its data for a forward repair. Use the existing backup and restore process for environment recovery.

## Invitations and workspace limits

- Invitation links use the configured `PUBLIC_ORIGIN`. The digest is purpose-bound and the email secret is carried in the URL fragment. The browser removes the fragment before rendering the response flow. During the same browser visit, the recipient can sign in and then explicitly accept or decline. After navigating away or refreshing, reopen the original email.
- An invitation defaults to 72 hours. A resend replaces the digest and expiry before SMTP submission. A rejected send returns `failed` and an uncertain SMTP outcome returns `unconfirmed`. The pending row remains available to an authorized manager. The same SMTP transport and concurrency budget cover identity email and invitations.
- Network and verified-principal counters apply to requests. Scoped operations also apply workspace counters after authorization. Issue and resend use a 60-second cooldown per workspace and recipient. The rolling 15-minute limits are 5 sends per workspace and recipient, 10 per manager and 30 per workspace. These bounded counters live in a single backend instance and restart with the process. Keep one instance for this deployment model until shared limits are introduced.
- Expiry is enforced during redemption using PostgreSQL time. Bounded maintenance marks expired rows and prunes terminal rows and activity in batches of 250. Default retention is 30 days for terminal invitations and 90 days for workspace activity. A delayed cleanup does not extend redemption or activity visibility.

## Activity and access handoff

Activity is a workspace-scoped projection available to Owners and Admins. Rows are committed with the corresponding workspace, membership, team or invitation mutation. They contain event types, actor and optional target IDs, timestamps and fixed summary text. Activity contains no raw email, link secrets, provider details or security log payloads.

Use `WorkspaceService.currentMembership` for current committed membership. The application composition exposes a subscription for post-commit membership and role notifications. Notifications are in-process and advisory. A consumer must check current authority for protected reads, writes, deliveries and reconnects even when no notification arrives. Modules 03, 07 and 08 own the future project and channel cleanup, live subscription eviction, and team-filter revalidation.

Run the local and automated verification commands in the [README](../README.md). Approval and downstream verification boundaries are recorded in the [decision log](ASSUMPTIONS_AND_QUESTIONS.md#module-02-owner-approvals).
