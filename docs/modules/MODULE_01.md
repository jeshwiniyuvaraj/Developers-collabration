# Module 01 — Identity, Access & User Profiles

[Module overview](MODULE_OVERVIEW.md) · [Architecture PDF](../../Codesync%20sys%20arch.pdf#page=5), pp. 5–8, 13–14, 28, 32–33, 37–38, 42, 44, 47 and 49 · FR-01 and FR-02

The owner approved standalone Module 01. Peer profiles are concealed, source-dependent profile sections report availability, and verified GitHub identity and live socket revocation are deferred to their owning modules. The [OpenAPI contract](../openapi.yaml) and [operations notes](../MODULE_01_OPERATIONS.md) describe the standalone behavior.

## Purpose and boundary

Module 01 owns CodeSync identity, credentials, sessions, verified GitHub user associations and user profiles. Keep the `auth` and `profile` feature boundaries within this delivery module. Workspace membership and roles belong to Module 02. GitHub App installation, repository access, provider transport and callback routes belong to Module 05. A user-editable `github_url` is profile content. A verified GitHub association is a separate, server-managed identity.

The PDF defines requirements and lists routes. This specification proposes details where the PDF and shared contracts leave them open. The [decision log](../ASSUMPTIONS_AND_QUESTIONS.md) remains the approval record. The [development workflow](../../DEVELOPMENT_WORKFLOW.md) requires explicit project Phase 3 approval before foundation or feature coding.

## MVP, proposed additions and advanced delivery

| Classification | Scope |
| --- | --- |
| Mandatory MVP (FR-01 and FR-02) | Registration, email verification, login, current-session restoration, protected navigation, logout, forgot/reset password, own and permitted peer profiles, profile editing, account information and approved settings, assigned projects, contributions and recent activity. Session expiry/revocation and CSRF verification apply to all shipped workflows. |
| Proposed MVP extensions | Resend verification and authenticated password change in Account Settings. Their routes and behavior extend the PDF and require contract approval. |
| Conditional GitHub identity | View, link and disconnect a verified GitHub user association. FR-01 lists linking and p. 6 calls it advanced. Q01 decides release classification. Q06 decides provider credentials, callback and revocation policy. Account Settings enables these controls after both decisions. |
| Advanced delivery | SSO, avatar upload using object storage, and shared session infrastructure for a future multi-instance deployment with Module 07. MVP avatar handling uses an HTTPS URL. |

## Functional workflows

### Registration, verification and resend

1. Validate and canonicalize the submitted email, validate the password and display name, and compute the password hash. In one transaction create the user, initial profile and verification token record. Enforce canonical email uniqueness in PostgreSQL, including competing registrations. Duplicate submissions leave the existing account and verification token intact. Return the uniform registration receipt proposed below.
2. After commit, send the verification link with the shared SMTP adapter. Use the configured public application origin and a fixed verification route when building the URL. Opening the link renders the SPA confirmation screen. Its CSRF-protected POST redeems the token and sets `verified_at` in one transaction. The user signs in separately.
3. The proposed resend accepts a normalized email from the verification or login flow. For an eligible unverified user, lock the user row, recheck verification and per-account issuance limits, replace prior unconsumed verification tokens, and persist a fresh hash and expiry. Concurrent resends obey one serialized issuance policy. Use an independent issuance cooldown for eligible accounts so field validation or request racing cannot generate unnecessary mail.
4. Send only committed tokens and do SMTP work outside the transaction. Unknown, verified, suppressed and SMTP-failed requests receive the same generic accepted response as an eligible request. Use a bounded delivery path with response timing independent of SMTP, and keep plaintext tokens only in transient memory. Log a redacted send outcome and alert on repeated failures. A subsequent permitted resend issues a new token after a delivery failure or process restart. The previous token stays invalid, and the UI reports request receipt with recovery guidance. Avoid automatically resending an obsolete link when a newer issuance has superseded it.

### Sign-in, session lifecycle and security durations

Verify credentials and email state before granting a protected session. Use generic invalid-credential feedback for unknown accounts and wrong passwords, with bounded hash work on unknown-user requests. A valid password for an unverified account may return the proposed verification-required state. It grants no workspace access.

Rotate the opaque ID and synchronizer token on login and privilege elevation. Use a PostgreSQL-backed session and a host-only cookie with `HttpOnly`, `Secure` in production, `SameSite=Lax` and an intentional path. Use the same cookie attributes when clearing it. Active sessions are checked on every protected request. Apply idle expiry from the last qualifying activity and absolute expiry from authentication. Throttle session touches and ensure background polling or socket heartbeats cannot keep a session alive indefinitely. Confirm what counts as activity under Q07.

| Configurable duration | Proposed default | Clock and enforcement |
| --- | --- | --- |
| Email verification token | 24 hours | From issue time. Reject on or after `expires_at`. |
| Password reset token | 15 minutes | From issue time. Reject on or after `expires_at`. |
| Session idle timeout | 30 minutes | From qualifying server-observed activity. Idle renewal is capped by absolute expiry. |
| Session absolute timeout | 24 hours | From sign-in. Rotate identifiers without silently renewing this deadline. |
| GitHub callback state | 10 minutes | From issuing a link attempt. Reject expired, replayed or session-mismatched state. |

Durations are proposals under Q07 and, for provider state, Q06. Validate active config at startup, including positive bounds and idle time no longer than absolute time. Store timestamps in UTC and use server time. In the same transaction as token redemption, lock or conditionally claim the matching user/purpose token with `used_at IS NULL` and `expires_at > now`, then write the account change. A rollback keeps both changes reversible. Remove expired and obsolete records in bounded batches according to approved retention. Expiry and revocation checks hold even when cleanup is delayed.

Logout revokes the current session and clears its cookie. Reset revokes every authenticated session for the user. Publish the revoked session or user scope to Module 07 after commit so existing sockets and cached private state lose access. Session renewal must be conditional on an existing live row and must never recreate a revoked session. A concurrent login must recheck the current credential state before persisting its session.

### Password recovery and proposed password change

- **Forgot password.** Accept email and acknowledge receipt generically. Verify eligible account state, issue a purpose-bound reset token subject to server limits, and send through the same bounded SMTP pattern. Recommend issuing resets only to verified accounts, pending Q07. Neither response nor timing should reveal a matching address or delivery outcome.
- **Reset password.** Validate the new password and its confirmation. In a single transaction consume the valid reset token, replace the hash, invalidate other outstanding reset tokens, and remove all authenticated sessions for the user. Clear the presented session cookie if it belongs to the reset user. Require normal sign-in afterward.
- **Change password.** Require the authenticated verified owner, current password, new password and matching confirmation, plus CSRF and origin checks. If credentials match, use the existing Argon2id policy to replace the password in a transaction, invalidate outstanding reset tokens, and revoke all previous authenticated session IDs, including the current one. The proposed success path persists a replacement session and rotates the CSRF token before returning its cookie, preserving the existing absolute deadline. If replacement fails after the password commit, clear the old cookie and return the success DTO with `reauthentication_required: true`. The user signs in with the new password. A failure before commit leaves the old password and sessions intact.
- **Concurrent credential writes.** Compute costly hashes outside long transactions, then recheck the credential snapshot while the user row is locked before changing the password or issuing an authenticated session. Use a consistent lock order for user, token and session writes. Revocation is authoritative in PostgreSQL. Socket handoff failures must converge through revalidation and must never restore revoked access.

### Profile and Account Settings

Read own approved account details from `/auth/me` and profile fields from `/profile/me`. Edit profile content through an allowlisted PATCH and refresh from the returned DTO. Use current authorized membership for assigned projects and peer access, and approved task/review and GitHub sources for activity and contributions. Distinguish empty results from unconfigured, partial or temporarily unavailable source data.

Account Settings shows personal account information such as current email, verification status and display name. Changes to display name use the existing profile mutation. Treat email as read-only pending an approved account-update contract. Show this session’s security information from the safe session summary and offer current-session sign-out. Include password change and linked-account controls according to their approvals. Render privacy controls only when Q03/Q04 approve specific fields, visibility rules and persistence. The plan adds no privacy preference columns or session inventory.

### Conditional GitHub identity management

1. Account Settings reads the current association and starts linking through Module 05's `GET /github/connect` route using its approved user-link intent. Module 05 owns intent dispatch and `GET /github/callback`. Module 01 defines the local-user policy and storage.
2. Generate opaque high-entropy state, keep only its hash server-side, and bind it to the authenticated user, session, intended action, exact redirect and expiry. Atomically claim it once before using the provider code. Verify provider identity and use a supported PKCE flow where approved. If state is missing, expired, replayed, mismatched, or attached to a revoked session, show a safe restart message and write no local association. Return to a fixed Account Settings route after processing.
3. Upsert only the same existing local/provider pair. A different local user owning that provider ID, or a different provider account already linked to this user, produces a safe conflict. Rely on both unique keys and a transaction to prevent races. Avoid automatic linking by email. Keep credentials encrypted at rest when Q06 requires persistence, and release them only through the approved service boundary for attributed actions.
4. Proposed disconnect requires a verified current session and CSRF. Serialize with link finalization for the same user, cancel pending link attempts, and remove the mapping and credential access. Finalization rechecks current session and attempt state before writing so an in-flight callback cannot relink after disconnect. The proposed DELETE confirms local unlinking and is idempotent. Use Module 05 for provider-side revocation where the approved credential type supports it. Q06 sets whether confirmed upstream revocation is required before completion and the failure/retry policy. A local disconnect stops new credential use immediately. Keep the profile URL, app installations, repository links and upstream review history independent of disconnect.

## Input validation

Frontend validation provides immediate field feedback and mirrors documented rules. The server validates the complete JSON body, path parameters, query, cookie context and CSRF separately before use. Require the declared content type, apply size limits before parsing, reject unknown fields and repeated scalar query keys, and reject unexpected bodies on bodyless routes. Server rules are authoritative. The suggested limits below are proposed unless already part of the PDF or security policy.

| Field | Server and frontend contract | Safe field feedback |
| --- | --- | --- |
| `display_name` | Trim surrounding whitespace, require 2–50 characters after trimming, reject control characters. Required at registration and non-null when patched. | Enter a display name with 2–50 characters. |
| `email` | Trim and validate a single mailbox address. Propose a 254-character cap, case-insensitive canonical login identity and no provider-specific alias folding. Use the same canonical form for login, mail, invitations and uniqueness. Approve exact internationalized-address support under Q07 and coordinate with Module 02. | Enter a valid email address. |
| `password`, `current_password`, `new_password` | Required strings, 12–128 characters per PDF p. 44. Preserve characters and whitespace exactly. Choose one documented character-count rule across browser and server, proposed Unicode code points. Check byte/body bounds separately and hash the original accepted value. | Enter a password with 12–128 characters. |
| `confirm_password` | Required on the proposed reset/change request shapes. Validate as a password and compare exactly with `new_password`. Never persist it. | Passwords must match. |
| `bio` | Optional plain text, up to 500 characters. Preserve line breaks. Allow null to clear and treat blank input as clear in the proposed PATCH. | Keep your bio to 500 characters or fewer. |
| `avatar_url` | Optional absolute HTTPS URL, proposed cap 2,048 characters. Reject credentials, malformed URLs and unsupported destinations under the approved browser image/CSP policy. Allow null to clear. Express performs no fetch or proxy operation. | Enter a valid HTTPS image URL. |
| `skills` | Optional array on PATCH. At most 20 entries, each a string. Trim, normalize Unicode and case under one defined comparison rule, reject duplicate normalized values, and use an empty array to clear. | Enter up to 20 unique skills. |
| Skill name | Require nonblank normalized text of at most 50 characters with no control characters. Validate normalized length, deduplicate before persistence and reuse the canonical skill row. | Enter a skill name with 1–50 characters. |
| `github_url` | Optional absolute HTTPS URL on exactly `github.com`, one supported public profile path segment, no credentials, port override, query or fragment. Propose the same 2,048-character cap and null-to-clear. Validate URL shape locally. | Enter an HTTPS link to a GitHub profile. |
| `id`, optional `workspace_id`, `limit`, `cursor` | Parse entity IDs as UUIDs. Validate optional scoped activity parameters per Q03. `limit` is an integer, default 25 and range 1–100. Cursor is opaque, bounded and bound to identity, scope and ordering. | Enter a valid identifier or pagination value. |
| Email-link `token` and callback `state` | Require one bounded, nonempty opaque string using the issued URL-safe encoding. Proposed generation uses 32 random bytes encoded as unpadded base64url. Use a generic invalid-or-expired result after syntax or redemption failure for email-link tokens. Module 05 validates the provider code and callback error parameters against its approved contract. | This link is invalid or expired. Request a new link or restart linking. |
| Session and CSRF | Read the opaque cookie and synchronizer value only from their configured transport locations. Require a valid live session where listed, and require an exact allowed origin plus the bound CSRF value for browser writes. | Your session ended or this request could not be verified. Reload and try again. |

For PATCH, an omitted field retains its value. Only `display_name`, `bio`, `avatar_url`, `skills` and `github_url` are writable on this contract. Database checks mirror row-local limits and uniqueness. URL, format and array validation remain application rules. Profile output uses text rendering, explicit DTO fields and URL policy checks.

## API requirements

All paths are relative to `/api/v1`. Preserve the [shared REST contract](../../ARCHITECTURE.md#api-catalogue), [backend rules](../BACKEND_RULES.md) and snake_case JSON. Success uses `{ "success": true, "data": ... }`. Errors use `{ "success": false, "error": { "code": "...", "message": "..." } }`. A 204 response has no body. The shapes and operation-specific codes below are proposed where the repository lists only paths. Validate the resulting contract in OpenAPI after approval.

### Common request, response and error rules

- **Public + CSRF** means unauthenticated callers may obtain an anonymous CSRF context and must present its synchronizer token and allowed Origin on POST. **Verified + CSRF** means a live, verified session and the same write checks. **Session + CSRF** on logout also permits clearing a valid session whose current user can no longer access protected resources. **Verified read** requires a live, verified session and no mutation CSRF token. Apply approved origin/CORS policy to all routes. Where the bootstrap transport is unspecified, the Q07 recommendation is to use the existing `GET /auth/me` with a same-origin anonymous token response header, preserving its 401 body, and use the same approved header contract after session rotation. Exclude callback redirects from the mutation-header mechanism and use validated provider state.
- **Request shape.** Routes accept only the path, query and body fields listed. An empty request cell means no path/query/body inputs beyond the route constant. All input listed as a body is JSON. PATCH requires at least one allowed field.
- **Common errors.** A rejected request uses 400 `VALIDATION_ERROR` for malformed inputs, 401 `AUTHENTICATION_REQUIRED` for an expired/revoked or missing required session, 403 `CSRF_REJECTED` on rejected browser write checks, 403 `FORBIDDEN` for a denied action where disclosure is permitted, 429 `RATE_LIMITED` with `Retry-After` when applicable, 503 `SERVICE_UNAVAILABLE` for systemic dependency unavailability and 500 `INTERNAL_ERROR` for unexpected failures. Endpoint rows add domain-specific cases. Generic receipt routes suppress account-specific errors after syntax and request-level admission checks.
- **Field errors.** Return safe field messages in the UI. For precise server feedback, propose optional `error.fields` containing allowlisted `{ field, code, message }` entries only for 400 validation errors, subject to Q03. Until approved, keep the shared envelope and use local field validation plus the safe server message. Do not echo submitted values or map duplicate account state to an email field.
- **Privacy.** Use `Cache-Control: no-store` on auth and profile responses. Keep password hashes, tokens, cookie values, private peer fields, SQL details and provider errors outside DTOs, redirects and telemetry.

### Proposed response DTOs

| DTO | Fields inside `data` |
| --- | --- |
| `Receipt` | `message`, a fixed generic message for the route. An example is “If this email can receive a verification link, we’ll send one.” |
| `CurrentUser` | `id` (UUID), `email`, `display_name`, `email_verified` (boolean), `session` with `authenticated_at`, `idle_expires_at` and `absolute_expires_at` as UTC timestamps. Login and current-session read are the only consumers of this shape. Session cookies and CSRF delivery use HTTP headers. |
| `OwnProfile` | `user_id`, `display_name`, nullable `bio`, `avatar_url`, `github_url`, and `skills` as an array of display strings. Q03 must approve assigned-project and contribution projections and whether they are nested or use separate read contracts. |
| `PeerProfile` | `user_id` and `display_name`, with authorized `bio`, `avatar_url`, `github_url` and `skills` only when Q04 approves their disclosure. Construct independently of `OwnProfile`. |
| `ProfileActivityPage` | `items` of allowlisted activity entries and `next_cursor` (string or null). Recommend `id`, `type`, `occurred_at` and a safe summary for each item. Approve event types, scope, sources, order and visibility in Q03/Q04 before exposing data. |
| `GitHubAssociation` | `linked` (boolean) and `account` (null if unlinked). When linked, `account.github_user_id` is an exact decimal string. An approved provider lookup may supply `login` and `profile_url`. Persist only the PDF identity key and credentials required by Q06. |
| `PasswordChangeResult` | `message` and `reauthentication_required` (boolean). A false value requires a successfully persisted replacement session and rotated cookie/CSRF context. |

### Authentication routes

| Method and path | Auth and CSRF | Request | Success | Domain errors | Limits |
| --- | --- | --- | --- | --- | --- |
| POST `/auth/register` | Public + CSRF | Body `email`, `password`, `display_name`. | Proposed uniform 200 `Receipt` for new and existing addresses. | 400 invalid fields. A duplicate creates no rows and sends no fresh verification email. | A, E |
| POST `/auth/verify` | Public + CSRF | Body `token`. | 200 `Receipt` after verification commits. | 400 `TOKEN_INVALID_OR_EXPIRED` for malformed, wrong-purpose, expired, consumed or superseded token. | T |
| POST `/auth/resend-verification` (proposed) | Public + CSRF | Body `email`. | 200 `Receipt` for eligible, unknown, verified, suppressed and SMTP-failed requests. | 400 invalid email. Request-level abuse limits apply uniformly. | E |
| POST `/auth/login` | Public + CSRF | Body `email`, `password`. | 200 `CurrentUser`, rotated cookie and CSRF context. | 401 `INVALID_CREDENTIALS` for unknown user or wrong password. Proposed 403 `EMAIL_VERIFICATION_REQUIRED` only after a correct password. | A |
| POST `/auth/logout` | Session + CSRF | None. | 200 `Receipt` with cleared cookie after revocation. | 401 invalid session. UI still clears local private data when already signed out. | S |
| POST `/auth/forgot` | Public + CSRF | Body `email`. | 200 `Receipt` regardless of account eligibility or individual delivery. | 400 invalid email. Request-level abuse limits apply uniformly. | E |
| POST `/auth/reset` | Public + CSRF | Body `token`, `new_password`, `confirm_password` (proposed field name). | 200 `Receipt` after replacement and revocation commit. | 400 invalid fields or `TOKEN_INVALID_OR_EXPIRED`. | T, A |
| POST `/auth/change-password` (proposed) | Verified + CSRF | Body `current_password`, `new_password`, `confirm_password`. | 200 `PasswordChangeResult`, with cookie rotation or required reauthentication. | 400 validation, 403 `CURRENT_PASSWORD_INVALID`, 409 `CREDENTIALS_CHANGED` if a competing update invalidates the proof before commit. | A, S |
| GET `/auth/me` | Verified read | None. Anonymous access returns the session status error and may bootstrap CSRF as approved above. | 200 `CurrentUser`. | 401 missing, expired or revoked session. | R |

The shared contract normally returns 201 for creation. The proposed registration receipt is an explicit approval item to prevent an observable 201/duplicate-conflict distinction. Keep responses for valid first-time and duplicate requests indistinguishable in status, body and headers. Confirm the route-specific response and timing model in Q03/Q07 before wiring registration clients.

### Profile routes

| Method and path | Auth and CSRF | Request | Success | Domain errors | Limits |
| --- | --- | --- | --- | --- | --- |
| GET `/profile/me` | Verified read | None. | 200 `OwnProfile`. | 404 missing profile if legacy or inconsistent data requires the approved repair path. | R |
| PATCH `/profile/me` | Verified + CSRF | Body subset of `display_name`, `bio`, `avatar_url`, `skills`, `github_url`. | 200 `OwnProfile` after save. | 400 invalid/unknown/empty patch. 404 missing profile under the same policy. | S |
| GET `/profile/:id` | Verified read plus current peer authorization | Path `id` (UUID). If Q04 requires an explicit workspace context, propose query `workspace_id` (UUID) and verify both memberships in that workspace. | 200 `PeerProfile`. | 400 invalid ID or scope input. Recommend identical 404 for absent/concealed profiles, pending Q03/Q04. | R |
| GET `/profile/me/activity` | Verified read plus source authorization | Proposed query `workspace_id`, `limit`, `cursor`. Scope derives from current membership. | 200 `ProfileActivityPage`, with an empty page when no permitted activity exists. | 400 invalid filter/cursor. 403/404 for denied scope per Q03/Q04. 503 for systemic unavailability. | R |
| GET `/profile/me/github` (proposed) | Verified read | None. | 200 `GitHubAssociation`, including an unlinked state. | An approved provider enrichment may degrade to the safe local association when upstream is unavailable. | R |
| DELETE `/profile/me/github` (proposed) | Verified + CSRF | None. | 204 after local unlink, also when already unlinked. | 503 if the required local operation is unavailable. Any upstream-confirmation-specific error contract awaits Q06. | S |

Mount fixed `/profile/me` routes before any overlapping parameter route and validate `:id` as a UUID. Project/contribution views and settings DTOs remain Q03 decisions. Additional paths or writable preferences require approval.

### Module 05 callback handoff

For the conditional identity flow, `GET /github/connect` requires a live verified session and the approved user-link intent parameters. Module 05 validates navigation and redirects to the approved provider. `GET /github/callback` accepts one code and state, or the supported provider denial shape, with the initiating session and single-use state. Apply R/S at initiation and T at callback with provider-specific budgets. Module 05 owns exact parameters, redirect/status contract and approved browser-origin exception under Q06. It passes a verified provider identity and scoped credential result to Module 01. Invalid state, denial, association conflict and upstream failure produce safe restart/conflict feedback without linking. Before approval, the settings UI leaves this flow unavailable.

### Rate-limit policies

| Policy | Dimensions and behavior |
| --- | --- |
| A — credential work | Trusted-proxy-aware network key and bounded account/IP combination on login or registration. Use user/session keys for authenticated change and a network plus bounded input fingerprint for reset. Cap concurrent Argon2id jobs and reject before expensive hashing when limits are hit. Avoid account-only login lockouts. |
| E — mail issuance | Per-network request limits plus a canonical-email issuance cooldown and rolling quota, applied without revealing account eligibility. Account-only suppression gets the uniform receipt. Apply a separate, uniform network throttling response for request-level abuse. |
| T — token and callback attempts | Bound attempts by network and, when applicable, initiating session. Bound token input sizes before computing digests. Never key counters or logs with a raw secret. |
| R — reads | Bound per-session/principal and network read bursts, including anonymous bootstrap. Bound list size, query execution and cursor parsing. |
| S — authenticated writes | Limit by principal and network, with stricter budgets on credential and provider changes. Permit normal sign-out even under unrelated mail or credential throttles. |

Use bounded key storage and expiration, return 429 with a safe retry interval where applicable, and apply equally to known and unknown accounts at public request gates. Q07 approves concrete quotas, windows, proxy trust and SMTP concurrency after capacity review. Key normalization uses the same email canonicalization throughout.

## Database requirements

Use the seven existing logical tables from PDF pp. 32–33. The following PostgreSQL detail is a proposal for migrations, types and constraints. Additional account settings and provider token metadata require explicit approved use cases. All unspecified columns in the table are required with no implicit default. Nullable columns have no non-null default. Use UTC `timestamptz` values.

| Table | Columns, defaults, constraints and delete behavior | Index and operational notes |
| --- | --- | --- |
| `users` | `id uuid PRIMARY KEY` with IDs generated through the approved UUID convention. `email text NOT NULL UNIQUE` using the canonical form and approved length check. `password_hash text NOT NULL`. `verified_at timestamptz NULL`. Propose `created_at` and `updated_at` as `timestamptz NOT NULL DEFAULT now()`, with `updated_at` set on credential/account writes. | Unique email index already supplies lookup. Preserve existing upstream references to `users.id`. No account deletion workflow is defined. |
| `sessions` | Retain `sid text PRIMARY KEY`, `sess json NOT NULL` and `expire timestamptz NOT NULL`. Recommend `user_id uuid NULL` referencing `users(id) ON DELETE RESTRICT`, null for anonymous sessions. Keep `authenticated_at` and `absolute_expires_at` in server session state along with the CSRF verifier. Set indexed `expire` to the earlier idle or absolute deadline. | Index `expire` for bounded pruning and authenticated `user_id` for revocation. Set `user_id` consistently on authenticated create/rotate. Verify the selected PostgreSQL session adapter supports the proposed persistence and same-client revocation path. Use an explicit session repository integration if needed. |
| `auth_tokens` | `id uuid PRIMARY KEY`, `user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT`, `token_hash bytea NOT NULL UNIQUE`, `purpose text NOT NULL` checked against verification/reset values, `created_at timestamptz NOT NULL DEFAULT now()`, `expires_at timestamptz NOT NULL`, `used_at timestamptz NULL`. Recommend a 32-byte digest check for the approved hash encoding, `expires_at > created_at`, and consumption no earlier than issue and before expiry. | Index `(user_id, purpose)` for issuance/invalidation and `expires_at` for cleanup. Store only token hash. Keep `used_at` for successful redemption. Supersede unused prior tokens through removal under the approved retention plan. |
| `profiles` | `user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT`, `display_name text NOT NULL`, `bio text NULL`, `avatar_url text NULL`, `github_url text NULL`. Propose row checks for normalized display-name length, bio length and optional URL lengths. Propose `created_at`, `updated_at` as `timestamptz NOT NULL DEFAULT now()`. | Profile PK supports owner/peer lookup after authorization. Set `updated_at` in the profile mutation, including skills-only changes. Enforce URL semantics in the application. |
| `skills` | `id uuid PRIMARY KEY`, canonical `name text NOT NULL UNIQUE`, with a 1–50 character length check. No mutable timestamp fields required for this shared vocabulary. | Unique canonical name supports upsert and avoids duplicate vocabulary rows. |
| `profile_skills` | `user_id uuid NOT NULL REFERENCES profiles(user_id) ON DELETE RESTRICT`, `skill_id uuid NOT NULL REFERENCES skills(id) ON DELETE RESTRICT`, `PRIMARY KEY (user_id, skill_id)`. Keep relation rows as pure joins. | PK supports reading/replacing a user's skills. Add a reverse index on `skill_id` only if a supported lookup or referential check warrants it. Enforce the 20-skill limit transactionally while locking the parent profile, since a row check cannot enforce a collection size. |
| `github_accounts` | Conditional. `id uuid PRIMARY KEY`, `user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT`, `github_user_id bigint NOT NULL UNIQUE` with a positive-ID check and lossless transport representation, `encrypted_token bytea NULL` when Q06 requires persisted user credentials. Propose `created_at` and `updated_at` as `timestamptz NOT NULL DEFAULT now()` for link/credential lifecycle. | The two unique keys protect both sides of the association. Serialize the provider ID as a string in TypeScript/JSON. Any credential refresh metadata is conditional on the approved provider flow. Module 05 installation tables stay separate. |

No new table is required by this proposal. All user/account cleanup uses explicit operations. Scope session deletion by session ID or indexed user ID. Use service-owned transactions with one checked-out client. Invalidate existing reset tokens by user and purpose in credential writes. Profile updates and skill replacements commit together. Keep SMTP and GitHub calls outside SQL transactions. Use migration-managed grants, bound SQL values, approved fixed identifiers and scoped reads. Validate index choices with representative data.

For an existing database, verify canonical-email collisions and profile gaps before adding constraints. Preserve the session store shape and plan a compatible backfill or an approved forced reauthentication when adding `sessions.user_id`. Check deployment locks, supported prior shape, privilege grants and forward repair before enabling enforcement. No migration has been executed here. [Database rules](../DATABASE_RULES.md)

## Frontend requirements

Use the React/TypeScript feature structure and shared transport. Keep route composition in the app, feature interactions in auth/profile, and network and CSRF handling in the shared API client. Use the existing navy, magenta and cyan tokens, Inter/system sans, dark-on-bright-cyan pairings where appropriate, visible focus, reduced motion and responsive navigation. Across all screens, support keyboard access, accessible labels and error association, status announcements, readable contrast and reflow at narrow widths. Prefer a single-column form on mobile and a constrained readable width on larger screens. Prevent duplicate submissions and clear passwords and token material on success, navigation or loss of authorization. [Frontend rules](../FRONTEND_RULES.md)

| Screen and protection | Components, inputs and actions | API and interaction states | Responsive presentation |
| --- | --- | --- | --- |
| **1. Login** — public `/auth` flow | Labeled email/password fields, submit, register and forgot links, and approved resend action after a verified credential challenge. | Bootstrap CSRF and use POST `/auth/login`. Idle uses an empty form. Pending disables duplicate submit and announces progress. Show valid-field hints, generic invalid credentials, temporary/rate-limit feedback, or verify-email guidance. On success restore session and enter the permitted route. | Single-column form, accessible show/hide password control if used, full-width touch targets on mobile. |
| **2. Register** — public `/auth` flow | Display name, email and password, submit and sign-in link. Show password guidance before submit. | POST `/auth/register`. Show a neutral initial form, pending, field errors and generic delivery guidance on receipt. Recovery from a transient failure preserves safe input. Duplicate and new registrations use the same receipt UI once approved. | Compact stacked inputs and multiline error/receipt text that wraps. |
| **3. Email Verification** — public link route | Verification panel, confirm action and proposed resend form with email. Missing link shows the request-new-link action. | POST `/auth/verify` with the link token after CSRF bootstrap. POST `/auth/resend-verification` when enabled. Show checking/submitting, invalid/expired link and generic resend receipt. Send verified users to sign-in. Keep the token in transient memory and remove it from the visible URL once captured. | Stacked confirmation and resend sections with focus moved to status after each action. |
| **4. Forgot Password** — public `/auth` flow | Email field, submit and return to sign-in. | POST `/auth/forgot`. Initial empty form, pending, email-format error, generic receipt and safe rate-limit/retry message. | One-column form with readable receipt and retry guidance. |
| **5. Reset Password** — public link route | New and confirm password, visible rules, submit and link to request recovery again. Missing token offers the recovery link. | POST `/auth/reset`. Show pending, password/match errors, generic expired/invalid link, and successful reset with sign-in action. Clear transient secrets and remove the captured token from the URL. | Stacked password inputs and guidance that reflows at zoom. |
| **6. My Profile** — verified session | Profile summary, avatar fallback, skills, authorized projects/contributions/activity and edit/settings actions. | GET `/profile/me`, GET `/profile/me/activity`, and approved project/contribution read contracts. Show skeleton while loading, section-specific empty states, partial/stale source indicators, retry and normal content. Keep stale prior-scope content hidden. | Stack sections on mobile. Use columns only when content stays readable. |
| **7. Edit Profile** — verified owner | Display name, bio and character count, avatar URL, skills input, GitHub URL, save/cancel. Label the URL as a public link separate from a connected identity. | Load GET `/profile/me`, then PATCH `/profile/me`. Show loading, optional fields empty, field errors, save progress, safe failure with recoverable non-secret draft and success with server values. Use avatars only under the approved image policy. | Stack fields, wrap skill chips, and keep keyboard removal controls and save/cancel visible. |
| **8. Account Settings** — verified owner | Account summary, current email and verification state, current-session security summary and sign-out. As approved, include current/new/confirm password, linked identity panel with connect/disconnect, and approved privacy controls. | GET `/auth/me` and GET `/profile/me`. Use POST `/auth/logout`, proposed password-change and GitHub routes, and Module 05 connection. Show section-level loading, unlinked state, field/session/provider errors, disconnect confirmation, and completed, reauthenticate or restart messages. Use existing profile write for display name. Enable privacy writes only through an approved contract. | Separate stacked sections on mobile. Confirmation dialog restores focus and fits narrow screens. |
| **9. Peer Profile** — verified session and current peer scope | Read-only permitted fields, avatar fallback and back/navigation actions. | GET `/profile/:id` within approved workspace context. Show loading, empty optional fields, safe unavailable/denied view, retry for transient errors and permitted profile content. Validation rejects malformed IDs without revealing account existence. | Profile card and skills wrap. Render permitted links with accessible text. |

Session restoration delays private rendering. Sign-out, expiry, scope changes and password revocation clear scoped data and subscriptions, and cancel or ignore delayed requests. Use approved same-origin redirects. Keep secret values outside browser storage, error analytics and history. Use a restrictive referrer policy for email-link and provider flows.

## Backend requirements

Keep the current Express/TypeScript modular monolith, PostgreSQL session integration, SMTP and GitHub adapters. Follow the [project structure](../../PROJECT_STRUCTURE.md) and [security policy](../../SECURITY.md).

| Boundary | Responsibilities |
| --- | --- |
| `backend/src/modules/auth/` and `profile/` routes | Register methods, middleware, schemas and controllers. Mount fixed profile routes before dynamic routes. Provider connect/callback routing remains with Module 05. |
| Controllers | Translate a validated request and authenticated context into service calls. Set cookie and CSRF headers where applicable. Map service DTOs to shared HTTP responses. Keep policy, SQL and SMTP out of the controller. |
| Auth service | Coordinate registration, verification, resend, sign-in, recovery/reset, password change and local GitHub association. Own uniqueness handling, token transaction boundaries, password proof and revocation decisions. |
| Profile service | Apply owner/peer property allowlists, update personal fields and skills atomically, and compose approved identity, project, activity and contribution projections. |
| Session management and authentication middleware | Resolve current PostgreSQL sessions, validate idle/absolute expiry and user verification, regenerate IDs, enforce revocation, and expose a narrow principal/session contract to authorized REST and socket services. |
| Validation and authorization | Bound parsers and parse body/path/query independently with strict schemas. Pass parsed data onward. Check peer or owner access with current workspace membership before returning scoped fields. |
| CSRF/origin and rate limiting | Manage anonymous and authenticated synchronizer contexts, exact origins, rotation, account/network admission gates and redacted limit outcomes. Apply limits before expensive Argon2id, mail and provider work, with a second user-specific guard when required. |
| SMTP adapter in `backend/src/integrations/mail/` | Send approved templates to validated recipient addresses, build links from trusted application config at the service boundary, apply bounded timeout/concurrency and return typed delivery outcomes. Keep SMTP retry/failure details internal. Share transport with Module 02 invitations. |
| Repositories and transaction support | Use feature-scoped parameterized queries and `backend/src/database/` pool/transaction helpers. Use the service's checked-out PostgreSQL client for each atomic unit, including token claim, credential change and session revocation. Restrict credentials, enforce pool/statement budgets and release clients on every path. |
| Central error and request logging | Map known service/validation errors to stable codes and safe messages. Record a server-generated request ID, route template, outcome and duration. Redact payloads, secret headers, recipient data, raw provider errors and SQL diagnostics. |

## Security requirements

- **Credentials and abuse.** Use Argon2id with library-generated salts. Follow the project's minimum of 19 MiB memory, two iterations and one lane, subject to benchmarking and approved capacity. Cap concurrent hashes and preserve exact password input. Use consistent public responses and materially comparable timing for known/unknown accounts, rate-limit brute-force and mail operations, and avoid arbitrary account lockout or credential disclosure.
- **Sessions and CSRF.** Enforce cookie attributes, HTTPS, exact origin policy and server-managed expiry. Rotate on sign-in/elevation and approved password change, revoke on logout/reset as specified, and reject replayed session/CSRF values after rotation. Use the shared transport for cookies and CSRF headers. Protect session/cookie and token traffic with no-store/referrer controls and approved Helmet/CSP configuration.
- **Tokens and provider credentials.** Keep verification/reset hashes separate by purpose, enforce atomic one-time use, bound cleanup and keep plaintext tokens out of logs and persistence. Validate GitHub callback state, session, verified provider identity and permitted redirects. Encrypt user credentials with managed rotating keys where required. Keep App installation keys and installation credentials with Module 05.
- **Data and browser content.** Use parameterized SQL, fixed identifiers, least-privilege PostgreSQL roles and allowlisted writable/output fields. Render display name, bio, skills and provider text as text. Constrain URL schemes, hosts and browser image sources. Deny profile access by default and re-evaluate on workspace removal. Peer responses exclude private email, credential state, session metadata, provider tokens and unauthorized data projections.
- **Events and redaction.** Audit authentication anomalies, password and session security changes, membership/privacy denials, and approved account link/unlink outcomes with safe correlation. Exclude passwords, confirmation fields, session IDs, CSRF and email tokens, GitHub state/codes, credentials and sensitive personal data. Verify redaction at the proxy, API, provider adapter, browser and telemetry sinks.

## Dependencies and handoffs

| Dependency | Integration and ownership |
| --- | --- |
| [Module 02](MODULE_02.md) | Consumes verified email, principal and shared SMTP transport. Supplies live membership and peer authorization. Align canonical email handling before invitation acceptance and invalidate peer access when membership changes. |
| [Module 03](MODULE_03.md) | Supplies scoped project assignments for My Profile. |
| [Module 04](MODULE_04.md) and [Module 06](MODULE_06.md) | Supply approved activity facts. Module 06 also consumes the verified GitHub user credential interface for attributed reviews. After unlink, its new actions need a valid approved credential again. |
| [Module 05](MODULE_05.md) | Supplies scoped contributions and owns GitHub App installation, repository permissions, provider adapter and connect/callback routes. Agree on link intent, state and credential/revocation handoff in Q06. Disconnect affects the user association. Repository reads still depend on the separate installation credential and project policy. |
| [Module 07](MODULE_07.md) | Consumes live session policy. After logout, reset or approved password change, revoked sessions lose protected room access and cannot reconnect with old credentials. |
| [Module 08](MODULE_08.md) | Uses approved identity mappings and source coverage indicators. Q06 determines availability of linked identities. Avoid substituting profile URLs for verified attribution. |

Integrate reads and provider callbacks at application composition to keep writes independent of later delivery modules. Use PostgreSQL, managed secrets and approved SMTP settings at the foundation boundary.

## Testing and acceptance criteria

Use Vitest for validation and service rules, Supertest with disposable PostgreSQL for normal API entry points, and browser tests for auth/settings/profile flows. Use synchronized concurrency tests against PostgreSQL and synthetic SMTP/GitHub doubles or approved staging access. Test proposed or conditional behavior after the relevant approval. Collect status, DTO, persisted state, rendered feedback and redaction evidence as applicable.

| ID | Functionality | Scenario | Expected result |
| --- | --- | --- | --- |
| M01-01 | Registration | Submit valid new account details. | One user, profile and verification hash commit. SMTP link uses the configured app origin. |
| M01-02 | Duplicate registration | Repeat with equivalent canonical email, including simultaneous requests. | One account/profile. Existing fields and verification state stay intact. Public response is indistinguishable under the approved receipt contract. |
| M01-03 | Registration validation | Submit a malformed email, invalid name and out-of-range password. | 400 with safe guidance. No database write or mail. |
| M01-04 | Verification | Open and confirm a valid link before expiry. | POST consumes the verification token once and sets `verified_at`. The user then signs in normally. |
| M01-05 | Verification denial | Try expired, malformed, wrong-purpose and previously consumed tokens. | 400 generic link error. No verification state change. |
| M01-06 | Token concurrency | Redeem one valid token concurrently in two requests. | At most one claim commits and the other response is generic invalid/expired. |
| M01-07 | Resend | Request a fresh link for an eligible unverified account. | New hash and expiry commit. Prior link fails. One new link is sent after commit. |
| M01-08 | Resend privacy and failure | Compare unknown, verified, suppressed and SMTP-failed requests to an eligible request. | Same public receipt. No account disclosure. Failures are logged safely and an allowed later request can issue a new link. |
| M01-09 | Resend race | Run resend concurrently with another resend and with verification. | Issuance limits hold. Verification/resend state remains consistent and a superseded token cannot redeem. |
| M01-10 | Valid login | Sign in with a verified account and an anonymous session cookie. | 200 safe DTO, fresh session and CSRF, old ID unusable and protected views available. |
| M01-11 | Invalid login | Try unknown account and wrong password for known account. | Same 401 code/body and comparable timing. No authenticated cookie or token. |
| M01-12 | Unverified login | Submit valid credentials for an unverified account. | No protected session. Show verification guidance only after credential proof under the approved flow. |
| M01-13 | Expiration | Exercise idle boundary and absolute boundary with periodic valid activity. | Requests fail at expiry. Activity never extends the absolute deadline. Polling alone does not keep sessions alive under the approved policy. |
| M01-14 | Logout | Sign out, replay old cookie and retry from an already-open socket. | Old session fails REST and socket authorization. Cookie and scoped UI state clear. |
| M01-15 | CSRF | Omit or replay the CSRF value against public or authenticated mutations. | 403 and no side effect, including registration, login, logout, password changes and conditional unlink. |
| M01-16 | Origin and fixation | Send a cross-origin browser mutation or use a pre-login session identifier after login. | Origin check rejects the write. Pre-login ID cannot authorize protected requests. |
| M01-17 | Recovery request | Compare valid, unknown and SMTP-failed recovery requests. | Same receipt and bounded behavior. Only eligible issuance stores a hashed token and attempts delivery. |
| M01-18 | Password reset revocation | Reset a password while two sessions and an authorized socket exist. | Password changes, token and other outstanding reset tokens are invalidated, both sessions and socket access expire, and fresh sign-in is required. |
| M01-19 | Invalid reset | Try expired/replayed tokens or mismatched passwords. | 400 with safe link or validation message. Password and existing sessions remain intact. |
| M01-20 | Password change | Verified owner supplies correct current and matching new passwords. | New Argon2id hash, prior sessions revoked, current cookie/CSRF rotated if replacement succeeds, and old credentials fail. |
| M01-21 | Password change denial | Use a bad current password, unmatched confirmation or absent session. | Safe 403, 400 or 401 respectively. No credential or session mutation. |
| M01-22 | Session replacement failure | Force replacement-session persistence to fail after credential commit. | Existing sessions stay revoked. UI requires sign-in with the new password and receives the documented result. |
| M01-23 | Credential race | Race login with reset or change and race a session touch with revocation. | No superseded-password session becomes valid. Revoked rows cannot be recreated by a delayed touch. |
| M01-24 | Cleanup and rollback | Fail token redemption mid-transaction and run cleanup while other valid tokens exist. | Failed use rolls back. Cleanup removes eligible stale records only and request-time validity checks still enforce expiry. |
| M01-25 | Profile edit | Update permitted content and replace/clear skills. | One atomic update, canonical skill reuse, updated DTO and profile refresh. |
| M01-26 | Validation and mass assignment | Submit non-HTTPS avatar, invalid GitHub host, oversized bio/skills and protected fields. | 400 with safe guidance. No fetch, profile mutation or skill insert. |
| M01-27 | Peer profile | Request an approved peer, an unrelated user's ID and then a peer after membership removal. | Peer DTO has permitted fields only. Unrelated and revoked requests are denied under the approved concealment contract. |
| M01-28 | Projections | Switch workspace while project, GitHub or activity requests are pending. | Source queries remain scoped. Delayed results cannot repopulate the prior workspace view. Empty/stale states are distinct. |
| M01-29 | GitHub link | Complete approved state-bound flow for a verified GitHub identity. | One association for the correct local user. Account Settings reads safe linked metadata. |
| M01-30 | GitHub link failures | Try expired, missing, replayed and mismatched state, revoked session, rejected provider authorization or an unverified result. | No link write or credential exposure. UI shows safe restart feedback. |
| M01-31 | GitHub identity conflict | Concurrently link one external ID to two users, or try a second identity for an already-linked user. | Uniqueness holds. One permitted association and safe conflict for the rejected attempt. |
| M01-32 | GitHub disconnect | Disconnect twice, with a callback in flight and upstream failure when testing Q06 behavior. | Local access is revoked as approved, repeat delete is idempotent, stale callback cannot relink, app installation stays intact and provider failure follows the approved contract. |
| M01-33 | Browser and persistence safety | Submit script-bearing profile text, a URL attempting unsafe navigation and SQL-like field values. | Text renders inertly, invalid URLs are rejected and values are bound as data. |
| M01-34 | Rate limits | Burst login, recovery, resend, verification, reads and protected mutations over configured budgets. | Request throttling and mail suppression follow policy. Work, key storage and provider calls remain bounded. |
| M01-35 | Redaction and cookie policy | Inspect failed SMTP/provider requests, expired browser links, cookie attributes and application/proxy logs. | Production flags and no-store/referrer controls hold. Credentials, addresses and token material do not appear in logs or unauthorized DTOs. |
| M01-36 | Frontend accessibility | Traverse all nine screens by keyboard at narrow and wide widths, including errors and confirmations. | Labels, focus, reflow, status updates, readable contrast and responsive controls meet the shared UI baseline. |
| M01-37 | Settings approvals | Visit settings before and after conditional features are enabled. | Account/security summary remains usable. Only approved password, privacy and provider capabilities render and call APIs. |
| M01-38 | Database rollout | Exercise fresh and supported prior schema using disposable PostgreSQL. | Migrations preserve references, enforce expected constraints and grants, and follow the accepted session migration or reauthentication path. |

## Implementation roadmap

These are Module 01 delivery phases after project Phase 3 approval. Each slice includes approved contracts, implementation and automated evidence of its success, denial and failure paths.

| Module 01 phase | Work and exit evidence |
| --- | --- |
| 1. Database and backend foundation | Confirm API, schema, SMTP and session-adapter compatibility. Ship approved ordered migrations, role grants, config validation, shared error/session/CSRF plumbing and disposable test fixtures. Verify fresh and upgrade paths. |
| 2. Registration and email verification | Implement account/profile creation, verified-account gate, token redemption, register/verify screens and SMTP. Add resend after contract approval. Prove rollback, duplicate privacy, mail failure and token races. |
| 3. Authentication and session management | Implement login, logout, current session, exact origins, cookie/CSRF rotation, expiry and session restoration. Prove fixation resistance and revocation with competing requests. |
| 4. Password recovery and password change | Deliver forgot/reset and all-session revocation. Add approved authenticated change and replacement-session behavior. Verify failed and concurrent mutations across browser, API and database. |
| 5. Profile and account settings | Deliver own/edit/peer screens, allowlisted DTOs, normalized skills, settings summary and approved privacy contracts. Validate peer field and concealed-resource policy. |
| 6. Approved GitHub identity integration | After Q01/Q06, integrate Module 05 connect/callback, local identity read, verified association and disconnect. Prove conflict, replay, timeout and safe provider-failure behavior. |
| 7. Cross-module integration | Verify Module 02 verified email and peer scope, live project/contribution/activity reads, identity attribution and Module 07 session revocation. Recheck DTO scope and module ownership. |
| 8. Testing and security verification | Run the acceptance matrix and applicable formatting, lint, types, tests, build, accessibility, scans, redaction and stage smoke checks. Record release evidence and any forward-repair or rollback requirements. |

## Open decisions and recommendations

| Decision | Approval needed | Recommendation for review |
| --- | --- | --- |
| Q01 — GitHub classification | Decide whether verified account linking ships in MVP. | Gate link, view and disconnect together. Keep the editable profile URL available independently. |
| Q03 — profile and API contracts | Approve the four new routes, draft DTOs/field names, reset confirmation, generic registration status, optional field errors, settings/privacy fields, activity filters and project/contribution read shapes. | Use uniform registration receipts, explicit response allowlists, and existing profile mutations for approved profile fields. Display current email without adding an email-change flow. |
| Q04 — permissions and concealment | Approve peer field disclosure, workspace-context resolution and resource concealment, including role overrides and access after removal. | Require current shared workspace authorization and a minimal peer DTO. Use 404 for absent/concealed targets if approved. |
| Q06 — provider workflow | Approve link intent, callback scheme/redirects, state handling, provider identifier/credential requirements, revocation and uncertain provider results. | Keep Module 05 routing and adapter, Module 01 local mapping, use single-use state, stop local credential use on disconnect, and agree on how to confirm or recover upstream revocation. |
| Q07 — runtime security | Approve TTLs, meaningful activity, anonymous CSRF bootstrap and header/Origin rules, rate-limit quotas, mail delivery behavior and operational retention/cleanup. Approve change-password session rotation and persistence-failure behavior. | Start with the proposed durations. Use bounded mail delivery and generic receipts. Revoke old sessions on credential changes and require fresh sign-in when replacement cannot be safely persisted. |

The [decision record](../ASSUMPTIONS_AND_QUESTIONS.md) records the standalone approval. The provider and live source integrations in this specification remain dependent on their owning modules.
