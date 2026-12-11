# Module 02 — Workspaces, Teams & Membership

[Module overview](MODULE_OVERVIEW.md) · [Architecture PDF](../../Codesync%20sys%20arch.pdf#page=9), pp. 9–10, 28–33, 38, 42, 44, 47 and 49 · FR-03

## Purpose and boundary

Establish the workspace as the tenant boundary. Own workspace settings, workspace and team membership, the Owner/Admin/Member roles, invitations, and the workspace-scoped activity view. Module 01 owns verified identity, sessions, and the shared SMTP adapter. Module 03 owns project membership and project lifecycle, Module 07 owns channels and live socket enforcement, and Module 08 owns analytics. This module supplies current membership, team scope, and access-change information to their services.

The PDF defines workspace/team management, invitations, roles, member removal, settings and activity, atomic first-owner creation, verified-email invitations, last-owner protection and downstream access revocation. The new routes, exact permission matrix, self-service leave, ownership transfer, invitation reissue/revocation, team description and team deletion rules below are proposals where the source leaves the contract open. Team activity summaries and advanced team permissions remain advanced delivery. The [decision log](../ASSUMPTIONS_AND_QUESTIONS.md) and [project phase gate](../../DEVELOPMENT_WORKFLOW.md#approval-and-delivery) apply before implementation.

## Workspace workflows

- **Create.** A verified principal submits a name and slug. Insert the workspace with `created_by` and insert its first Owner membership with the same checked-out PostgreSQL client in one transaction. Roll back both records on failure. Publish and show the workspace only after commit. The creator field is historical and never substitutes for current membership.
- **List, read and switch.** List only workspaces where the requesting user has current membership, and resolve details by UUID under that same membership. The switcher selects an authorized workspace in navigation state, reloads its details, and clears old-scope data and subscriptions. Each request still checks current membership. Return 400 for malformed IDs, and recommend the same 404 shape for missing or inaccessible workspaces under Q04.
- **Update settings.** Allowlist the approved fields. The proposed baseline accepts `name` and permits an Owner to change `slug` only after approval. Display names may repeat across workspaces under the proposal. Enforce global uniqueness on a normalized slug, including across tenants, and return a generic 409 `SLUG_TAKEN` without tenant metadata. Use the immutable workspace UUID for API scoping and internal relationships.
- **Leave and remove.** A member may leave through their own verified principal. An Owner may leave only if another Owner remains. Administrative removal applies the role matrix and uses the target membership key. Recheck the caller, target and owner invariant inside the same workspace transaction. Remove dependent team joins in that transaction. Resolve approved project/channel reference handling before deleting the membership row. Reject the entire write if a required cleanup fails. After commit, access checks for the old workspace must fail even if a live revocation notification is delayed. Keep access to other workspaces and the global account session.
- **Activity.** Provide a bounded, authorized workspace activity read from approved workspace-scoped events. Recommend a narrow set of membership, invitation and team action summaries with safe actor references, timestamp and event type. Read from an approved audit/event projection, never the raw security logs. Q02/Q04/Q05/Q07 govern its route shape, audience, event fields, retention and source. Module 08 continues to own analytics and aggregate definitions.
- **Workspace deletion and archive.** The PDF defines project archives and restrictive deletion. It gives no workspace deletion or archive contract. Keep both operations outside this plan pending explicit approval, including any dependent data retention and recovery rules.

## Role-based access control

The matrix proposes the complete tenant-level policy for Q04. **Allow** requires a current verified session and existing membership in the same workspace. **Own** means the verified principal is also the subject. **Conditional** means the listed restriction or approval applies. The source directly assigns workspace role management to Owners, team and invitation management to Admins, and permitted team reads to Members. Owner inheritance, settings, visibility, and role/target restrictions remain subject to Q04.

| Action | Owner | Admin | Member |
| --- | --- | --- | --- |
| View workspace details and switch | Allow | Allow | Allow |
| Update workspace settings | Allow | Deny | Deny |
| Invite members | Member or Admin grant | Member grant only | Deny |
| List, resend or revoke invitations | Permitted Member/Admin invitations | Member invitations only | Deny |
| View permitted teams and team details | Allow | Allow | Allow within approved visibility |
| Create or edit teams | Allow by proposed inheritance | Allow | Deny |
| Delete teams | Conditional on Q05 dependency policy | Same condition and proposed inheritance | Deny |
| Assign or remove team members | Allow | Allow | Deny |
| View workspace and team member lists | Scoped directory | Scoped directory | Scoped minimal directory, subject to Q04 |
| Change workspace roles | Allow for a different member under ownership rules | Deny | Deny |
| Remove workspace members | Allow for a different member with last-owner protection | Deny | Deny |
| Transfer ownership | Conditional on Q02/Q04/Q05 | Deny | Deny |
| Leave the workspace | Own, with another Owner remaining | Own | Own |
| View workspace activity | Allow | Allow | Deny by proposed default |

Creation requires a verified session and no prior workspace role. Invitation acceptance and decline require a verified recipient session and matching token/email, including for someone without a workspace membership. They grant no additional access before acceptance commits. The matrix grants no project-admin or project-member permissions by itself. Reconfirm the resource policy downstream.

### Ownership and concurrency

1. Creation assigns the first Owner explicitly. Require at least one Owner after every role change, leave and removal. An invitation cannot grant Owner under the recommended policy.
2. Recommend allowing an Owner to promote an existing, different member to Owner. Only an Owner may demote or remove a different Owner, subject to retaining an Owner. Route self-service exit through leave or the proposed transfer workflow. Any attempt to use a generic role update for self-change or to grant a disallowed role fails before mutation.
3. For an approved transfer, the acting Owner selects an existing different workspace member, explicitly confirms the transfer, and passes the same CSRF and current authorization checks. One transaction promotes the recipient (or confirms an existing Owner) and makes the initiating Owner an Admin. Preserve other Owners and the immutable creator field. Recommend an explicit transfer request variant on the proposed membership PATCH under Q02. Leave remains a separate optional action after transfer.
4. Use a consistent locking order beginning with the workspace row in every mutation that can affect owner counts, invitation grants or membership. After acquiring the lock, re-read the acting/target memberships, recheck authorization, and validate the resulting owner count before commit. Support constraints on role and membership uniqueness, but enforce the cross-row owner invariant in the service transaction. Integration tests must use competing transactions, including two Owners trying to leave and a role change racing transfer or removal.

## Invitation lifecycle

| Transition | Actor and trigger | Durable effect |
| --- | --- | --- |
| Create → Pending | Authorized manager invites an eligible address and role. | Store canonical email, role, issuer, token digest and expiry. Return a management DTO with the delivery attempt result. |
| Pending → Pending | Authorized manager resends a live invitation. | Replace the digest and expiry under the workspace lock, reset issue timing and record the manager responsible for the grant. The old token becomes invalid before sending the new email. |
| Pending → Accepted | Valid token and currently verified matching recipient, absent current membership, issuer still eligible under the proposed grant policy. | Insert one workspace membership and close the invitation atomically. |
| Pending → Declined | Valid token and currently verified matching recipient. | Close the invitation with no membership change. |
| Pending → Expired | Expiry time reached. | Reject redemption immediately. Materialize expired status through bounded maintenance or when evaluating a reissue/new invite in the transaction. |
| Pending → Revoked (proposed) | Authorized manager cancels a live invitation, or an approved policy invalidates its grant after a role or membership change. | Close the invitation and reject any later redemption. Q05 must approve the new state and invalidation rules. |

Accepted, Declined, Expired and proposed Revoked are terminal. Recommend creating a fresh invitation after expiry or any terminal state rather than reopening the same record. The **72-hour** TTL is a proposed server-side setting under Q05/Q07. Calculate expiry from issue or reissue time and evaluate validity against the server clock after acquiring locks.

**Issue and reissue.** Normalize addresses with Module 01's approved canonical email scheme. Check current membership for the canonical address and reject issuance to an existing member. Mark a stale Pending row Expired before checking for a duplicate. Enforce at most one Pending row per workspace and canonical email, so the API can direct managers to the existing invitation or its resend action. Different workspaces can invite the same address independently. Limits apply per workspace, manager and canonical recipient, backed by network and SMTP request budgets. Q07 approves quotas, cooldowns and retention.

**Delivery.** Generate a high-entropy purpose-bound invitation secret. Store only a digest with the invitation, and use the shared SMTP adapter after commit. Build the link using the configured public app origin. If the send fails or its outcome is uncertain, keep the Pending row and return its durable creation/reissue result with a separate safe delivery status for the authorized manager. Allow a bounded explicit resend that generates a fresh token. Avoid blind retry after an uncertain send and avoid intentionally dispatching superseded links. An out-of-order email may still arrive, but its obsolete token cannot redeem. Never expose tokens through API responses, directory data, logs or referrers.

**Acceptance and decline.** The recipient signs in with the verified invited address and confirms by POST. Loading the email link never mutates membership. Resolve the invitation internally, lock its workspace, and then re-read the row to verify token, recipient email, status, expiry and applicable grant restrictions. Conceal absent invitations, mismatched addresses and invalid digests uniformly. For the correct recipient and token, recommend 409 for expired, resolved or conflicting rows and an actionable safe UI message. On accept, insert a membership with the stored approved role, never an upsert that changes an existing role. An existing membership returns a conflict with its role intact. A competing request cannot consume the same invitation twice. Decline must not create, remove or change membership.

**Revocation and stale grants.** Recommend using the proposed Revoked transition to invalidate affected live invitations before committing a membership removal/leave for that recipient and after changes that remove an issuer's grant authority. Approval must define the canonical recipient match, authorized issuer handoff on resend and compatibility for any legacy invite. At acceptance, also recheck the stored issuer's current role and permitted grant. If Q05 does not approve Revoked, approve an equivalent terminal invalidation rule before enabling the affected management or exit paths that would otherwise leave a stale grant redeemable.

## Team workflows

- Create a workspace-owned team, and list or open only permitted teams in the requested workspace. Accept a name and proposed optional plain-text description. Recommend case-insensitive uniqueness of normalized team names **within** the workspace, preserving display spelling. Allow the same name in different workspaces. A colliding name returns 409 `TEAM_NAME_TAKEN`.
- Edit approved fields and list team members using the workspace directory field policy. Assign only existing members of the same workspace. Check the workspace, team and target membership together. The unique membership key prevents duplicate assignments, including concurrent requests. Removal from a team changes the team join only. Workspace exit removes all team joins in that workspace.
- Subject to Q05, delete a team only after checking approved dependents, then delete its team joins and the team in one transaction. Block deletion with 409 if a restrictive reference or approved retention rule requires the team. Existing project/channel membership and role history retain their own policies. Module 08 must revalidate removed team filters, and historical analytics treatment requires approval. Use the scoped dependency checks and database constraints to close the race between dependency creation and deletion.

## API requirements

Paths are relative to `/api/v1`. Keep the [shared REST contract](../../ARCHITECTURE.md#api-catalogue). Five method/path pairs marked **PDF** preserve the complete routes in pp. 10 and 38. The proposed membership PATCH and DELETE replace the PDF's clipped `PATCH /workspaces/:id/me` and `DELETE /workspaces/:id/m` entries. Every other proposed path and the draft request/response details await Q02. The matrix supplies proposed action/role permissions under Q04.

### Common request and response rules

- Require a live verified Module 01 session for every route, including recipient redemption. Require synchronizer CSRF and approved Origin checks on every POST, PATCH and DELETE. GET routes apply the shared origin/read policy and require no mutation CSRF header. UUIDs identify resources and confer no permissions.
- Validate path, query, body and content type separately. Accept JSON for routes with bodies. Accept only enumerated fields, reject unknown fields, bound sizes before processing, and require at least one field on partial updates. A dash in a request cell means no query or body. Parameter names match route labels. Public JSON stays snake_case.
- Respond with `{ "success": true, "data": ... }` or `{ "success": false, "error": { "code": "...", "message": "..." } }`. A 204 has no body. Permit `Location` on created resources where the approved read contract exists. Avoid constructing sensitive URLs from request headers. Use no-store for workspace-private lists and invitation responses.
- All routes inherit 400 for invalid request shape, 401 for missing, expired or revoked session, 403 for unverified identity, visible authorization denial or CSRF/origin failure as applicable, 404 for absent or concealed scoped resources, 429 for request throttling with `Retry-After` when applicable, 503 for systemic unavailability, and 500 for unexpected errors. Endpoint rows add domain-specific outcomes. The proposed concealment policy uses the same safe 404 for missing and out-of-scope resource IDs. Never distinguish foreign team, member or invitation existence through a 409.
- List queries use an opaque cursor bound to actor, workspace/team where applicable, filters and stable ordering. Default `limit=25`, maximum 100. Use ascending normalized name and UUID for workspace and team lists, a stable user ID order for member lists, and descending issue time and invitation ID for pending invitations. Activity uses descending occurrence time and event ID. Cursor encoding and normalization are Q02 details. Validate bounded `q` for supported scoped search with deterministic normalization and escape parameterized text search patterns. Depth and cost of list queries remain bounded.
- Rate-limit broad reads and write bursts by verified principal, workspace, and trusted network dimensions. Invitation issuance/resend additionally apply recipient cooldowns and SMTP budgets. Token attempts are rate-limited before expensive operations. Use bounded expiration-aware counters with no raw tokens or plaintext email in public throttle keys. Confirm thresholds and operational behavior in Q07.

### Validation and DTOs

| Input | Proposed validation |
| --- | --- |
| `id`, `teamId`, `userId`, body `user_id` | Require well-formed UUIDs. For nested actions, every workspace, team and target membership must match within the same scoped query or transaction. Invitation `:id` represents the invitation UUID and is resolved with recipient or manager authorization. |
| `name` | Trim and require 2–80 characters for workspace and team display names. Reject control characters. For team uniqueness use the approved deterministic case normalization from a shared server routine; store the display name separately from the key. |
| `slug` | On create, require a normalized slug. Trim and lowercase ASCII, enforce 3–63 characters of lowercase Latin letters/digits separated by single hyphens, and reject leading/trailing hyphens. Reject unsupported values with a safe 400. Apply the same normalization and global uniqueness check to an approved slug edit. |
| `description` | Optional for teams only, plain text up to 500 characters, nullable to clear. No workspace description or arbitrary settings blob is introduced by this proposal. |
| `email` and `token` | Validate and normalize a single email using Module 01 rules. Accept invitation secrets only in recipient POST bodies. Use a bounded, server-issued, URL-safe opaque secret. Malformed values return safe validation guidance, while well-formed mismatches follow concealment policy. |
| `role`, `action`, `q`, `cursor`, `limit` | Roles are the exact API values `owner`, `admin`, `member` checked against action and actor. Transfer uses a distinct `action` variant. `q` is optional bounded text (proposed maximum 100 characters), `limit` is an integer from 1–100, and the opaque cursor must match the approved normalized query and authenticated scope. |
| Activity query | Proposed explicit `include=activity` to embed one activity page. Allow `activity_cursor` and `activity_limit` only with that include. Apply independent role and cursor checks to the activity projection. |

| DTO | Proposed fields inside `data` |
| --- | --- |
| `WorkspaceSummary` | `id`, `name`, `slug`, `role` for the requesting member. |
| `WorkspaceDetail` | Summary and approved settings fields. Include `activity` as a scoped page only when requested and allowed. Exclude arbitrary audit fields or secrets. |
| `Member` | `user_id`, permitted `display_name`, `role` and approved `joined_at`. Omit private email and profile/session fields. |
| `Team` | `id`, `workspace_id`, `name`, nullable `description`. Use an approved restricted team view for members if visibility policy requires one. |
| `Invitation` | `id`, `workspace_id`, `email`, `role`, `status`, `issued_at`, `expires_at` and nullable `resolved_at`, filtered by manager grant authority. Expose no token digest or provider diagnostics. |
| `InvitationDelivery` | `invitation` and `delivery_status` of `submitted`, `failed` or `unconfirmed`. Submitted means accepted by SMTP for processing. This status describes the SMTP attempt separately from the invitation lifecycle. |
| `InvitationResolution` | `status` and `workspace` (summary for acceptance only). Decline reveals no workspace data outside the approved recipient view. |
| `TransferResult` | `incoming_owner` and `outgoing_owner`, each with `user_id` and committed `role`. |
| `Page` and `ActivityItem` | `items`, nullable `next_cursor`; activity items use `id`, `type`, `occurred_at`, safe actor/target references and approved summary text. Validate all source DTOs. |

### Workspaces and membership

| Method and path | Source | Purpose and authorization | Request | Success | Additional outcomes |
| --- | --- | --- | --- | --- | --- |
| GET `/workspaces` | PDF | Return current user's permitted workspaces. Scope by principal membership. | Query `q`, `limit`, `cursor`. | 200 `Page<WorkspaceSummary>`. | Empty page for a user with no workspaces. |
| POST `/workspaces` | PDF | Create workspace and first Owner atomically. Verified principal; no existing workspace role required. | Body `name`, `slug`. | 201 `WorkspaceDetail`. | 409 `SLUG_TAKEN`; display name collisions allowed under proposal. |
| GET `/workspaces/:id` | Proposed | View authorized details and optional activity. Any current member for details; proposed Owner/Admin for activity. | Optional activity include query per validation table. | 200 `WorkspaceDetail`. | 403 for a member denied the requested activity projection, 404 for inaccessible workspace. |
| PATCH `/workspaces/:id` | PDF | Update settings. Workspace Owner under proposal. | Body subset of `name` and approved `slug`. | 200 `WorkspaceDetail`. | 409 `SLUG_TAKEN`. |
| POST `/workspaces/:id/leave` | Proposed | Leave own current workspace membership. All roles with Owner invariant. | — | 204. | 409 `LAST_OWNER` or `MEMBERSHIP_DEPENDENCY` if an approved reference policy blocks exit. |
| GET `/workspaces/:id/members` | Proposed | List permitted workspace members. All roles subject to directory visibility. | Query `limit`, `cursor`, optional exact `role` where approved. | 200 `Page<Member>`. | An empty authorized filtered result remains 200. |
| PATCH `/workspaces/:id/members/:userId` | Proposed replacement | Owner changes a different member's role or performs approved transfer. Target must be a current member in the same workspace. | Body `{ role }` or conditional `{ action: "transfer_ownership" }`, mutually exclusive. | 200 `Member` or `TransferResult`. | 403 for disallowed grant/self-change, 404 for inaccessible target, 409 `LAST_OWNER` when applicable. |
| DELETE `/workspaces/:id/members/:userId` | Proposed replacement | Owner removes a different member within the workspace. | — | 204. | 403 for self-removal via this route, 404 for inaccessible target, 409 `LAST_OWNER` or `MEMBERSHIP_DEPENDENCY`. |

### Invitations

| Method and path | Source | Purpose and authorization | Request | Success | Additional outcomes |
| --- | --- | --- | --- | --- | --- |
| POST `/workspaces/:id/invitations` | Proposed | Invite within the authorized workspace. Owner or Admin within grant ceiling. | Body `email`, `role`. | 201 `InvitationDelivery`. | 403 disallowed grant, 409 `INVITATION_PENDING` or `ALREADY_MEMBER` for an authorized manager. A failed mail attempt leaves the committed invitation Pending. |
| GET `/workspaces/:id/invitations` | Proposed | List live Pending invitations in scope. Owner or Admin restricted to permitted grants. | Query `limit`, `cursor`, optional `role` within the grant ceiling. | 200 `Page<Invitation>`. | Exclude logically expired rows even if maintenance has not updated the status. |
| POST `/invitations/:id/accept` | PDF | Verified matching recipient redeems token without prior membership. | Body `token`. | 200 `InvitationResolution` with workspace summary. | 404 for a missing/mismatched/invalid invite. 409 for authorized expired/resolved/ineligible grants or existing membership. |
| POST `/invitations/:id/decline` | PDF | Verified matching recipient closes a live invitation. | Body `token`. | 200 `InvitationResolution`. | Same concealment as accept. 409 for authorized expired/resolved invites. |
| POST `/invitations/:id/resend` | Proposed | Manager with current workspace access and authority for stored grant reissues a live invite. | — | 200 `InvitationDelivery`. | 409 for expired/resolved invites or current membership. SMTP failure returns the safe committed reissue result. |
| POST `/invitations/:id/revoke` | Proposed and conditional on Revoked policy | Manager with current workspace access and authority for stored grant revokes a live invite. | — | 200 `Invitation` with status `revoked`. | 409 for authorized resolved/expired invite. |

For manager operations without a workspace ID in the path, use the invitation's stored workspace only to resolve current authorization. Recipient operations check verified email, token and the invite's stored workspace. There is no anonymous invitation detail lookup. SMTP failures after a durable write are separate from an inability to issue/reissue the invitation at all.

### Teams

| Method and path | Source | Purpose and authorization | Request | Success | Additional outcomes |
| --- | --- | --- | --- | --- | --- |
| GET `/workspaces/:id/teams` | Proposed | List permitted teams. All roles within approved visibility. | Query `q`, `limit`, `cursor`. | 200 `Page<Team>`. | Empty authorized list is 200. |
| POST `/workspaces/:id/teams` | Proposed | Create team in this workspace. Owner/Admin. | Body `name`, optional `description`. | 201 `Team`. | 409 `TEAM_NAME_TAKEN`. |
| GET `/workspaces/:id/teams/:teamId` | Proposed | View team nested in workspace. All roles within approved visibility. | — | 200 `Team`. | 404 for a foreign, absent or concealed team. |
| PATCH `/workspaces/:id/teams/:teamId` | Proposed | Update workspace-scoped team details. Owner/Admin. | Body subset of `name`, `description`. | 200 `Team`. | 409 `TEAM_NAME_TAKEN`. |
| DELETE `/workspaces/:id/teams/:teamId` | Proposed and conditional on deletion policy | Delete scoped team and approved joins. Owner/Admin. | — | 204. | 409 `TEAM_IN_USE` or retained by approved policy. |
| GET `/workspaces/:id/teams/:teamId/members` | Proposed | View permitted team member directory. All roles within approved visibility. | Query `limit`, `cursor`. | 200 `Page<Member>`. | Never return the member roster of a hidden team. |
| POST `/workspaces/:id/teams/:teamId/members` | Proposed | Assign current same-workspace member. Owner/Admin. | Body `user_id`. | 201 `Member`. | 404 for out-of-scope team or target. 409 `TEAM_MEMBERSHIP_EXISTS`. |
| DELETE `/workspaces/:id/teams/:teamId/members/:userId` | Proposed | Remove an existing scoped team assignment. Owner/Admin. | — | 204. | 404 for missing, foreign or concealed assignment. |

There is no separate write endpoint for switching workspaces. Selection only changes client navigation and scope; a subsequent protected request authorizes independently.

## Database requirements

Use the five existing logical tables and the repository's [database rules](../DATABASE_RULES.md). The types, added columns, normalization keys and indexes below are proposed migration details. Required columns are `NOT NULL` unless marked nullable. Use approved UUID generation for entity IDs, UTC `timestamptz`, and explicit restrictive foreign keys. Timestamps with `DEFAULT now()` have database defaults. Set `updated_at` on the applicable service mutation. Keep endpoint field limits consistent with row-level checks where expressible.

| Table | Proposed columns and constraints | Indexes and deletion policy |
| --- | --- | --- |
| `workspaces` | `id uuid PRIMARY KEY`, `name text NOT NULL` with approved trim/length check, `slug text NOT NULL UNIQUE` with normalized-form check, `created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT`, `created_at` and `updated_at timestamptz NOT NULL DEFAULT now()`. No name uniqueness or workspace deletion state is proposed. | Slug lookup uses the unique index. A creator reference remains even if the creator leaves. Keep dependent deletes restrictive. |
| `workspace_members` | `workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT`, `user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT`, `PRIMARY KEY (workspace_id, user_id)`, `role text NOT NULL CHECK` restricted to `owner`, `admin`, `member` with explicit assignment, `joined_at` and `updated_at timestamptz NOT NULL DEFAULT now()`. | PK covers workspace/member lookup. Index `(user_id, workspace_id)` for permitted workspace lists and revocation lookup. Consider `(workspace_id, role, user_id)` if owner/role-filter queries warrant it. Explicitly coordinate dependent references before membership deletion. |
| `teams` | `id uuid PRIMARY KEY`, `workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT`, `name text NOT NULL`, proposed normalized `name_key text NOT NULL`, nullable `description text`, `created_at` and `updated_at timestamptz NOT NULL DEFAULT now()`. Use name/description limits and a unique `(workspace_id, name_key)`. Add `UNIQUE (workspace_id, id)` as the referenced same-workspace FK target. | Team name uniqueness index supports workspace-scoped listing. Authoritative service normalization maintains the display name and key together; use an enforced/generated equality rule if the approved normalization can be expressed consistently in PostgreSQL. Restrict dependent references. Explicitly clear permitted joins inside approved team deletion. |
| `team_members` | Preserve `PRIMARY KEY (team_id, user_id)`. Store required `workspace_id uuid`, `team_id uuid`, `user_id uuid` and `assigned_at timestamptz NOT NULL DEFAULT now()`. Require `FOREIGN KEY (workspace_id, team_id) REFERENCES teams(workspace_id, id) ON DELETE RESTRICT` and `FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_members(workspace_id, user_id) ON DELETE RESTRICT`. | The composite FKs block cross-tenant assignment even if code passes a foreign UUID. Keep the PK for team rosters and index `(workspace_id, user_id, team_id)` for scope cleanup and membership reverse looksups. No implicit cascade. |
| `invitations` | `id uuid PRIMARY KEY`, `workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT`, canonical `email text NOT NULL`, proposed `invited_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT`, `role text NOT NULL` with the approved inviteable subset (proposed `member`, `admin`), `token_hash bytea NOT NULL UNIQUE`, `status text NOT NULL DEFAULT 'pending'`. Enforce the approved enum via CHECK (`pending`, `accepted`, `declined`, `expired`, and `revoked` only if approved). `created_at`, `updated_at`, `issued_at timestamptz NOT NULL DEFAULT now()`; `expires_at timestamptz NOT NULL`; nullable `resolved_at timestamptz`. Check `expires_at > issued_at`, `issued_at >= created_at`, and equivalence of Pending with null `resolved_at`. Any resolution time must be on or after issue. | Partial unique index on `(workspace_id, email) WHERE status = 'pending'`. Invite service transitions stale Pending rows before trying to insert a replacement. Use bounded cleanup keyed by Pending expiry, scoped Pending list order by issue time and ID, and an issuer lookup index if invalidation queries warrant it. An issuer user FK preserves attribution even after they leave. Keep invitation history only for the approved period, then redact or delete by approved maintenance. |

Do not rely on a time-dependent index predicate for invitation validity. The service checks current expiry, state, token, canonical email, membership and grant authority under lock. Terminal state and `resolved_at` record consumption for accepts/declines. Digest replacement invalidates previous reissue secrets. Set the digest length check after selecting the approved encoding and hash. Avoid a new token, audit or settings table unless an approved requirement independently requires it.

Use both application and database constraints. Roles in the path/body never establish the actor's authority. Use scoped SQL and fixed order/filter mappings. Membership removal requires an agreed order for dependent references. In Module 02, delete scoped team joins explicitly before deleting a workspace membership. For downstream references, keep authorization dependent on current workspace membership and coordinate any required cleanup through approved interfaces. Never introduce a broad cascade across projects, channels, messages, reviews or analytics history.

For any existing data, check conflicting normalized slugs/team names, invalid role values, orphan/cross-scope team joins, active workspaces without Owners and duplicate Pending invitations. Backfill and validate `team_members.workspace_id`, team name keys and historical invitation issuers only from authoritative data before enforcing required columns. Do not fabricate issuer provenance. Agree on a compatible transition, approved correction or terminal disposition for rows that lack support. Verify fresh and prior-shape migrations, privileges, query plans and rollback or forward repair. No migration is part of this documentation change.

## Frontend and backend requirements

- **WorkspaceList and switcher.** Use the shared protected layout and workspace route family. Show authorized lists with loading, no-workspaces, ACL changes, validation and retry states. Clear selected workspace cache and subscriptions when leaving or switching. Ignore delayed responses for an older scope.
- **WorkspaceSettings and Members.** View permitted details and activity. Use role-aware controls with confirmation for role changes, approved transfer, removal, leave, invite resend and revoke. Account identity comes from Module 01. Cases such as duplicate slug, last Owner, denied scope and delivery failure have separate safe feedback.
- **TeamOverview and invite response.** Show permitted teams, details and roster using scoped pagination. Support forms and confirmations for allowed changes. Use Module 01 sign-in and verified email before redeeming external links. Require explicit accept/decline, expose no private invitation data while loading or before authorization, and keep link secrets out of browser storage and telemetry. Provide keyboard/focus support, predictable loading and empty states, and reflow at small widths. [Frontend rules](../FRONTEND_RULES.md)
- **Express boundaries.** Keep feature routes, schemas, controllers, service and repositories under the existing `workspaces` feature. Resolve the verified principal through shared auth middleware and validate CSRF, Origin, inputs and scoped authorization before the controller invokes the service. Services own invariants and transaction boundaries; repositories bind scope and values. Keep SMTP calls and dependent notifications outside row-lock transactions. Use the shared error mapper and redacted audit/logging policy. [Backend rules](../BACKEND_RULES.md) · [Security policy](../../SECURITY.md)

## Dependencies and handoffs

| Module | Ownership and integration |
| --- | --- |
| [01 — Identity, Access & User Profiles](MODULE_01.md) | Provides verified principal/email, canonical email policy, CSRF/session controls and shared SMTP. Consumes current shared workspace membership for peer visibility. |
| [03 — Projects & Milestones](MODULE_03.md) | Consumes membership and revocation for project access and same-workspace assignments. Owns any project membership cleanup, history visibility and active project restrictions under Q04/Q05. |
| [07 — Real-Time Team Communication](MODULE_07.md) | Consumes committed workspace exit and role changes. Rechecks current authorization on protected socket actions and delivery, removes affected room subscriptions, and applies the approved history policy. |
| [08 — Developer Analytics & Dashboard](MODULE_08.md) | Uses current workspace/team scopes and memberships before aggregation. Revalidates removed teams and keeps historical metric definitions under its own contract. |
| Other protected project and GitHub services | Recheck scope and permissions through project/workspace policy after revocation. Module 02 does not remove provider installations or repository history. |

Publish only committed access changes through the approved application-composition interface. Consumers must re-read current state on protected operations and fail closed if they cannot establish it. Use notification retries or revalidation for prompt socket/cache convergence under the approved operational contract. Membership removal is tenant-specific. The global identity and sessions remain owned by Module 01.

## Verification and implementation sequence

Prove these cases through the normal REST entry points with disposable PostgreSQL, supported browser flows, and an SMTP double. Use competing database transactions for concurrency checks.

| ID | Scenario | Expected result |
| --- | --- | --- |
| M02-01 | Create workspace and force initial Owner insert failure. | Both writes succeed together or both roll back. |
| M02-02 | Create identical names with distinct slugs, then race equivalent normalized slugs. | Both display names allowed; only one claim of normalized global slug succeeds. |
| M02-03 | List, switch and open workspaces, including malformed UUID and a foreign UUID. | Authorized workspaces only, no stale cross-scope UI, 400 malformed, 404 foreign per policy. |
| M02-04 | Test every matrix row for Owner/Admin/Member and valid versus foreign target. | Approved actions succeed and denials cannot persist changes or reveal foreign metadata. |
| M02-05 | Try protected reads without session and mutations without valid CSRF or Origin. | Safe 401/403 and no mutation. |
| M02-06 | Sole Owner attempts removal, demotion and leave. | At least one Owner remains, rejected actions leave state unchanged. |
| M02-07 | Competing owners leave/demote, or transfer races target removal. | Workspace remains owned. Losing requests observe committed state and fail safely when requirements no longer hold. |
| M02-08 | Transfer to an existing same-workspace member and try self/foreign transfer. | Approved transaction promotes recipient and demotes actor atomically; invalid targets change neither role. |
| M02-09 | Issue duplicate or concurrent invites, including known current member and expired prior Pending row. | One live invite per workspace/email. Existing member retains role. Expired row does not block fresh issuance. |
| M02-10 | Accept or decline with a matching verified recipient and valid token. | Exactly one appropriate terminal transition. Accept creates one membership; decline creates none. |
| M02-11 | Redeem invalid, expired, wrong-recipient, revoked and replayed invitations. | Concealed or safe state error, no membership changes. |
| M02-12 | Reissue then redeem older mail, and race acceptance with revoke/resend. | Superseded or revoked tokens fail. One transaction wins under the committed lifecycle state. |
| M02-13 | Attempt acceptance while membership already exists. | Conflict and original role retained. |
| M02-14 | Lose issuer grant authority or remove a recipient with a pending grant. | Pending invitation invalidation follows approved policy and stale grants cannot restore access. |
| M02-15 | Force failed or uncertain SMTP delivery and rate-limit repeated reissue. | Pending status persists, safe delivery status returned, fresh token on an allowed reissue, no secrets logged. |
| M02-16 | Create/edit teams with normalized duplicate name and same name in another workspace. | Collision only in the same workspace. |
| M02-17 | Assign a cross-workspace member and bypass application validation by attempting an invalid test insert. | API denies, and database composite FKs independently reject the cross-scope row. |
| M02-18 | Race duplicate team assignment; remove a team member. | One join persists; removal affects only the approved team join. |
| M02-19 | Delete an eligible team and try deleting one with restrictive dependencies. | Approved joins and team delete atomically or 409 retains the full state. |
| M02-20 | Remove/leave with project and channel access, active socket and other-workspace access. | Team joins clean up, affected reads/writes/socket delivery lose access, other workspace and global session remain available. |
| M02-21 | Page through filtered member/team/invite/activity reads and reuse a cursor in another scope. | Deterministic results, scoped filters and rejection of cross-scope cursors. |
| M02-22 | Verify authorized activity and analytics-team visibility after role or team changes. | Only approved scoped activity appears, and dependent team filters are rechecked. |
| M02-23 | Exercise fresh and supported prior schema with representative data and runtime role. | Required constraints, grants and rollback or forward repair behave as documented. |

Deliver workspace creation/access first, then the approved role/ownership/membership invariants, invitation lifecycle, team management and dependent revocation/activity integration. Gate each slice on relevant decisions and positive/denied test evidence. Before release, verify tenant isolation, CSRF, list scope, migration/grants, audit redaction and live revocation under expected dependency failures.

## Open decisions and recommendations

| Decision | Approval needed | Recommendation for review |
| --- | --- | --- |
| Q02 — API and DTOs | Missing and clipped routes, activity inclusion, transfer variant, setting fields, filters, cursor order and response shapes. | Preserve five complete PDF method/path pairs. Adopt the explicit nested resource routes and use an approved detail projection for activity. |
| Q04 — permissions | Owner inheritance, settings, directory/activity visibility, role-specific invitation/management limits, ownership promotion and transfer, denial concealment, project/channel authorization after exit. | Use the least-privilege matrix above, reauthorize under the workspace lock, and use consistent concealed 404 responses where approved. |
| Q05 — lifecycle and integrity | Ownership transitions, leave/remove effects, invitation reissue, Revoked state and stale grants, team delete dependencies, history retention and same-workspace constraints. | Require transactional owner and invitation invariants, composite workspace foreign keys, explicit dependent cleanup and restrictive deletion. |
| Q07 — operational security | Confirm configurable invitation TTL, issue/reissue cooldowns, rate limits, SMTP failure handling, audit access/retention and revocation operations. | Start review at 72 hours, use bounded mail and token attempts, retain durable invitation state on delivery failure, and verify live-access revocation independently of notification delivery. |

The owner approved the Module 02 phase gate and the decisions above on 2026-12-09. See the [decision log](../ASSUMPTIONS_AND_QUESTIONS.md#module-02-owner-approvals), the [OpenAPI contract](../openapi.yaml), and the [operations notes](../MODULE_02_OPERATIONS.md) for the delivered scope and verification boundary.
