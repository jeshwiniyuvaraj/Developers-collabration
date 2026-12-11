# Module 05 — GitHub Repository Integration & Sync

[Module overview](MODULE_OVERVIEW.md) · [Architecture PDF](../../Codesync%20sys%20arch.pdf#page=13), pp. 13–14, 23, 27–28, 33–34, 39, 42, 44 and 47–49 · FR-05

## Purpose and boundary

Connect existing GitHub repositories to authorized projects and keep repository, commit and PR metadata synchronized. GitHub is the source of truth. Module 05 owns GitHub App installations, connection routing, shared provider transport and webhook processing. [Module 01](MODULE_01.md) owns verified user identity links and user credential policy and storage. [Module 06](MODULE_06.md) owns reviewer assignments, review actions and history. [Module 08](MODULE_08.md) owns analytics definitions and aggregation.

| Classification | Scope |
| --- | --- |
| FR-05 MVP | GitHub App connection, authorized installation and repository discovery, linking existing repositories, repository details, file and branch browsing, commit history, PR metadata, durable initial sync, signed webhook intake and durable registration, idempotent processing, bounded retries, throttling, freshness, revocation and scoped metadata handoffs. |
| Advanced, pp. 14 and 49 | Background reconciliation for missed events and a sync retry dashboard. Restart recovery and retries for already registered work belong to MVP. |
| Outside Module 05 | Repository creation or provider deletion, push, clone, online IDE, repository editing or code execution, CI/CD and Actions management, AI generation, automated review and unapproved issue management. |

The PDF defines product scope and seven method/path pairs. **Proposed** applies to the detailed contracts, schema additions, policies and limits below unless attributed to an existing approval or documented GitHub behavior. The [decision log](../ASSUMPTIONS_AND_QUESTIONS.md) records approvals. Module 05 requires explicit project Phase 3 approval before implementation. The eight delivery phases below sit within that gate. [Development workflow](../../DEVELOPMENT_WORKFLOW.md) · [Constraints](../../CONSTRAINTS.md)

### Repository evidence

| Source reviewed | Implementation consequence |
| --- | --- |
| PDF pp. 13–14, 28, 33–34, 39, 42, 44, 47–49 | FR-05 scope, lead linking and member browsing, seven paths, logical schema, raw webhook ingress and durable updates. See detailed field trace below. |
| [Modules 01](MODULE_01.md), [02](MODULE_02.md), [03](MODULE_03.md), [04](MODULE_04.md), [06](MODULE_06.md), [08](MODULE_08.md) and [overview](MODULE_OVERVIEW.md) | Reuse identity, membership and project guards. Follow the contract, interface and evidence tables used by Modules 01–04. Coordinate downstream review and analytics at composition. |
| [Architecture](../../ARCHITECTURE.md), [security](../../SECURITY.md), [structure](../../PROJECT_STRUCTURE.md), [agent instructions](../../AGENTS.md) and [frontend](../FRONTEND_RULES.md), [backend](../BACKEND_RULES.md), [database](../DATABASE_RULES.md) rulebooks | React and TypeScript SPA, Express and TypeScript modular monolith, REST and PostgreSQL. GitHub REST and signed webhooks use the established integration and worker boundaries. |
| [OpenAPI](../openapi.yaml), [implementation plan](../MODULE_IMPLEMENTATION_PLAN.md), [alignment review](../PDF_ALIGNMENT.md), and [migrations 001](../../database/migrations/001_identity.sql), [002](../../database/migrations/002_runtime_access.sql), [003](../../database/migrations/003_workspaces.sql), [004](../../database/migrations/004_projects.sql), [005](../../database/migrations/005_tasks_and_sprints.sql) | OpenAPI 1.3.0 covers Modules 01–04 under `/api/v1`. The migration chain supplies identity, workspaces, projects and tasks. Module 05 routes, its five tables, a verified `github_accounts` implementation and Module 06/08 runtime contracts are absent in the inspected tree. The Module 01 profile link is an editable URL. No live GitHub App or test installation was exercised. |

## Connection and repository management

### GitHub App connection (Q04/Q06 proposal)

| Concept | Authority and use |
| --- | --- |
| App installation | GitHub account or organization grants this specific App a repository selection and permissions. Module 05 binds a verified installation to an authorized CodeSync workspace. |
| Verified identity link | Module 01 owns the durable mapping between a CodeSync user and stable GitHub user ID, including conflict, unlink and revocation policy. |
| User authorization | GitHub App web authorization proves the GitHub actor and supplies a user access token restricted by both the App and the user. Use for connection proof and conditional Module 06 attributed actions. Granting authorization and installing the App are separate GitHub actions. |
| App authentication | Server signs an App JWT to inspect the App's installations and mint installation credentials. App ownership of an installation alone supplies no proof of the initiating user's authority. |
| Installation access token | Short-lived server credential for approved installation/repository operations. Every interactive call independently requires CodeSync authorization. |

1. From the protected project UI, initiate the PDF GET using a credentialed same-origin fetch with the session CSRF header. Verify the active verified session, current workspace membership, installation action permission and Active project linking intent when a project is present. For this state-creating GET, propose a dedicated source check requiring same-origin Fetch Metadata, exact Origin when supplied, and exact Referer origin when Origin is absent. Require the CSRF header in either case. Deny navigation, prefetch, cross-site or same-site sibling origins. Confirm browser support and origin fallback under Q03/Q06/Q09. Return a server-built GitHub URL in the success envelope for explicit top-level navigation.
2. Store a 32-byte random base64url state as a SHA-256 digest in a proposed PostgreSQL-backed, Module 05 session extension. Bind it to the exact live session, verified principal, workspace, optional Active project, registered App, flow stage, operation and any already vetted installation/account hint. Store a fixed return-route selector, issued and expiry times and consumed marker. Proposed TTL is 10 minutes per stage, capped by session expiry, with a bounded number of outstanding attempts and expiry cleanup. Existing session state currently has no such API. Approve an isolated extension with Module 01 or a minimal dedicated state relation under Q05/Q06 if atomic session-store mutation and cleanup are unsuitable. Store any PKCE verifier server-side with the same expiry and access controls, per the approved OAuth flow.
3. Use only the configured GitHub App installation page with `state`, or GitHub web authorization with distinct OAuth state. GitHub documents installation URL state support. Confirm the exact callback variants in the isolated App. [Installation URL and state](https://docs.github.com/en/apps/sharing-github-apps/sharing-your-github-app) Treat setup redirects and OAuth callbacks as distinct stages on the same PDF path, using explicit parameter variants and recorded stage. A setup installation ID is a hint. If setup state is absent or unsupported, perform no binding and direct the user back to the protected UI to start a fresh authorization operation. Any setup continuation consumes its own state and generates a fresh OAuth state. Propose the separate setup and OAuth stages. GitHub disables the separate Setup URL when OAuth on install is selected. Any combined flow requires its own verified callback and binding contract. [GitHub App registration](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app)
4. On callback, reject duplicate, unexpected or mismatched parameters, missing/expired state, wrong session or stage, and cancellation variants combined with success fields. Permit top-level navigation from GitHub using the verified same-session cookie and state, with no browser CSRF header on this route. Atomically consume the valid state against the still-live session and scope before external exchange. Failed exchange, aborted navigation or crash after consumption requires a fresh attempt. States with a different session or inconsistent binding cannot be consumed by that caller. Do not place a token, code, verifier or state in application redirects or telemetry.
5. Exchange the authorization code at GitHub’s fixed token endpoint using the registered redirect, App client ID and secret, and proposed S256 PKCE. Use a distinct verifier per OAuth state. Resolve the GitHub actor with its user credential and list the actor's accessible App installations. Require the candidate to match that result and any bound installation/account target. If setup could not return correlated state, an authorized restart must select a server-vetted target or yield exactly one eligible installation under the proposed fallback. Ambiguous discovery cannot bind an installation. Q06 must approve the selection flow before enabling it. Independently verify App ID, stable installation and target account IDs, suspension state, effective permissions and workspace eligibility with App authentication. Apply the owner-approved organization authority rule in addition to accessibility. An ordinary organization member's installation visibility alone is insufficient for workspace binding. Propose admitting personal installs when the verified actor matches the installation account, and organization installs only through a separately approved authority proof or vetted installation-to-workspace provisioning. Fail closed until Q06 resolves the organization flow. An existing verified Module 01 identity, if required by policy, must match the GitHub actor. Module 05 writes no identity mapping.
6. Recheck live session, scope, operation rights and current installation binding in the final short transaction. Persist the binding or return the same existing binding to the same eligible workspace. Conceal installations bound elsewhere. A callback never links a repository. Redirect with 303 to a fixed same-origin repository route and an allowlisted result. Render cancellation or denial without creating a binding, with restart available from the protected UI. Use no-store and no-referrer, and exclude callback query strings from proxy and application logs.
7. An eligible project manager discovers the approved installation and its permitted repositories, selects an existing repository and explicitly submits the link. Verify the stable provider ID against the eligible installation, then use the Module 03 write guard for local admission and scheduling. Installation webhooks alone cannot create or reassign a workspace binding. [GitHub setup URL](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/about-the-setup-url) · [User authorization](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) · [Installation REST endpoints](https://docs.github.com/en/rest/apps/installations)

### Repository lifecycle (Q04–Q06 proposal)

| Action or event | Scope and outcome |
| --- | --- |
| List and detail | Filter by current workspace and visible project before paging. Resolve item actions through the stored workspace, project and installation. An authorized user sees a safe revoked-status projection. Conceal missing or out-of-scope IDs uniformly. |
| Discover and link | List only installations bound to the requested workspace and provider repositories within the approved selection. Validate provider ID and scope again at link time. Propose selected repository installations and an installation token scoped to the approved discovery set. Propose exactly one active local link per provider repository across workspaces until sharing is approved, with one workspace per installation. Return duplicate 409 for an authorized same-project collision and a generic unavailable response for other collisions, including cross-workspace races. |
| Rename and transfer | Refresh canonical owner/name for the same stable ID after verifying access. A transfer needing a different installation makes the old link inaccessible. Reauthorize any reassignment explicitly, preserve the local ID if approved, and never migrate a link between tenants automatically. |
| Deletion, selection changes, suspension and uninstall | Resolve lifecycle deliveries by stable installation and repository IDs even after access is lost. Invalidate scoped credentials and data access, retain stable identities and history, and revalidate before restoring access. Newly selected repositories become discovery candidates after verification. They do not become linked automatically. |
| Unlink and relink | Unlinking is conditional and disabled pending approval. Proposed local tombstone for an authorized manager on an Active project, cancel/fence sync, retain commit, PR and Module 06 review FKs, and publish unavailable freshness to Module 08. No GitHub deletion or uninstall. Reuse the same local identity only on explicitly authorized same-project relink after provider verification. Propose refusing a new project or workspace claim while a historical binding exists until ownership and retention rules are approved. |

### Role-based access control (Q04/Q06 proposal)

Every cell requires a verified current workspace member. Project columns require current assignment for Lead and Member, with Module 03's approved Owner/Admin project visibility and management inheritance. Installation actions remain independent of inherited project management. Provider grant and local permission are both required.

| Action | Workspace Owner | Workspace Admin | Project Lead | Authorized Project Member | Unassigned Workspace Member |
| --- | --- | --- | --- | --- | --- |
| Start connection, bind or manage workspace installation | Allow with provider proof | Allow with provider proof | Deny, use existing bound install | Deny | Deny |
| Discover installations/repositories for project linking | Active project | Active project | Assigned Active project, eligible installs only | Deny | Deny |
| Link existing repository | Active project | Active project | Assigned Active project | Deny | Deny |
| List linked repos, view details and sync state | Visible project | Visible project | Assigned | Assigned | Deny |
| Browse branches/files, commits and PRs | Visible project + access | Visible project + access | Assigned + access | Assigned + access | Deny |
| Unlink if approved | Active project | Active project | Proposed assigned Active project | Deny | Deny |
| Retained history | Authorized history only | Authorized history only | Assigned + policy | Assigned + policy | Deny |

Proposal for routine browsing is current local access plus verified installation access. Q06 decides whether to add verified GitHub identity or per-user provider authorization. Project Leads can never discover installations unrelated to their authorized target. Workspace installation administration here is local status/connection authority. Provider-side suspension, uninstall and repository-selection settings remain in GitHub. Separate management routes require approval.

## GitHub permissions, events and credentials

### GitHub App permission matrix

These are GitHub requirements for the proposed capabilities. Q06 approves the registration and subscriptions. [Permissions required for GitHub Apps](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps) · [App REST operations](https://docs.github.com/en/rest/apps/apps) · [Reviews REST operations](https://docs.github.com/en/rest/pulls/reviews) · [Git refs](https://docs.github.com/en/rest/git/refs)

| GitHub permission | Access | Owner | Operation and security justification | Classification |
| --- | --- | --- | --- | --- |
| Metadata (repository) | Read, mandatory for GitHub Apps | 05 | Canonical repository identity/details and repository lifecycle subscription. | MVP |
| Contents (repository) | Read | 05 | List branches and commits, resolve refs, read files and receive push. Branches and commits use this permission. | MVP |
| Pull requests (repository) | Read | 05, 06 | List/get PRs, list PR files or read reviews where applicable, receive PR and approved review events. Reviews use this permission. | MVP metadata, conditional review integration |
| Installation and selection | No separate Administration or organization grant for the listed App endpoints | 05 | App JWT for known installation lookup and token minting, installation token for installation repositories and user token for accessible installations. Apply local eligibility and verify the scope returned. | MVP |
| Pull requests (repository) | Write | 06 | Approved attributed review submissions and PR review comments only, dispatched with authorized user credentials. Check the actual endpoint for each proposed action, including general PR conversation comments, before approval. Scope Module 05 tokens to read even if the App gains write access. | Conditional Q06 and Module 06 |
| Administration, Issues, Actions, organization Members and unrelated permissions | None | — | FR-05 operations use the permissions above. Local reviewer assignment alone needs no provider write. | Excluded |

### Webhook event matrix

| Event | GitHub availability / minimum | Module handling | Release classification |
| --- | --- | --- | --- |
| push | Contents read | Inspect branch ref and deletion/force flags. Refresh eligible commit facts from current ref or bounded pinned commit history. Ignore tags for default-branch import. | MVP proposed subscription |
| pull_request | Pull requests read | Re-read canonical PR for supported state or metadata changes, including opened, edited, reopened, synchronize and closed. Read merged status from authoritative fields. | MVP proposed subscription |
| pull_request_review | Pull requests read | Route approved submitted, edited or dismissed facts to Module 06 after resolving the scoped PR. | Conditional Q06, enable only with durable consumer |
| installation | Delivered by default to GitHub Apps | Handle created, deleted, suspend, unsuspend and permission acceptance as applicable. Verify current access and update existing bindings. | MVP lifecycle |
| installation_repositories | Delivered by default to GitHub Apps | Revalidate added/removed selection. Apply local access holds for potential removals even during provider denial. | MVP lifecycle |
| repository | Metadata read | Recheck canonical name, owner and access for relevant lifecycle changes such as rename, transfer, deletion or visibility change where delivered to the installation. Provider access checks also cover undispatched transitions. | MVP proposed subscription |
| ping | Provider setup event | Verify signature and record terminal receipt. No installation or repository required. | MVP fixture and staging smoke |
| Other events/actions | Provider-specific | Validate the signed envelope and record a minimal ignored outcome. Q06 may approve additional actions after reviewing scopes. | Outside active matrix |

Use the pinned GitHub API version where applicable. Validate action names and delivery to the actual GitHub App against published payloads and an isolated registration. Conditional user-token revocation handling, including GitHub-provided authorization lifecycle events, needs Module 01/Q06 design. [GitHub event payloads](https://docs.github.com/en/webhooks/webhook-events-and-payloads) · [GitHub App webhooks](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/using-webhooks-with-github-apps)

### Credential lifecycle (Q06/Q07 proposal)

| Material | Owner, storage and use | Expiry, rotation and recovery |
| --- | --- | --- |
| App ID, client ID, slug, allowed GitHub origin, API version and registered URLs | App-level typed backend configuration. Validate at startup. Public IDs are configuration identifiers, with no browser need for raw configuration. | Rotate or replace through a staged registration change. Treat a new App ID as a different grant and reauthorize bindings. |
| App private key and OAuth client secret where used | App-level secret-store references injected into the server. Access limited to integration runtime. Isolate dev, staging and production registrations and backup access. | Issue and validate replacement key, switch signing, evict cached JWTs, revoke old key. Handle suspected compromise by revoking and assessing affected installations and tokens. Rotate OAuth secrets through the registered App. |
| App JWT | Server-only in memory. RS256, configured issuer (GitHub recommends client ID), Bearer header, accurate UTC clock and GitHub's suggested 60-second issue-time skew allowance. | GitHub allows expiry up to 10 minutes ahead. Propose five minutes and refresh before expiry. On failure verify clock, issuer and current key. Never fall back to broader credentials. |
| Installation access token | Tenant credential, minted at the App installation token endpoint. Use least permission and targeted repository IDs where supported. In-memory cache isolated by environment/App/workspace/installation and exact permission/repo set, with single-flight refresh and generation checks to prevent late refresh repopulation. No database persistence. | GitHub expiry is one hour. Honor returned expires_at, refresh early, evict on suspension, selection change, scope change or 401. Allow one fresh-token retry of a safe read only after scope revalidation. Revoke where appropriate and supported. Cache TTL is never proof of continued access. |
| Webhook secret | App-level random secret from approved secret storage, independent of JWT signing and user encryption. HMAC on raw bytes. | Coordinate sender/receiver cutover. If an overlap is approved, accept only active and explicitly time-limited previous keys, compare safely, then retire the previous key. On compromise revoke immediately and investigate accepted receipts. |
| GitHub user credentials | Per-user tenant-sensitive credential. For proof-only connection use ephemeral server memory and discard after the attempt. Any approved durable credential belongs to Module 01, encrypted at rest with managed keys. Module 06 consumes an actor-bound capability. | Honor provider expiration and refresh fields. GitHub's expiring user tokens have an eight-hour access and six-month refresh lifetime. Serialize refresh-token rotation and handle revocation, expiry and reauthorization in Module 01. No installation-token substitution for attributed writes. |
| Callback state and PKCE | Session-bound proposal above. Keep only a digest of state and protect verifier as short-lived server secret material. | Single-use, atomically consumed, expires and is removed with session revocation or bounded cleanup. On ambiguous or expired exchange restart. |

Never place private keys, JWTs, access or refresh tokens, webhook secrets or verifiers in frontend storage, Vite configuration, DTOs or logs. Use safe audit fields only. [App JWT](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app) · [Installation tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) · [User tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)

## Repository browsing and validation

| Surface | Proposed behavior |
| --- | --- |
| Overview | Return authorized canonical name, visibility, default branch, local link/access state, permitted actions and explicit freshness. Default branch can be absent for empty repos. |
| Branches | Page GitHub branches with provider-supported pagination. Resolve a selected exact branch to its full current commit SHA before browsing. Carry the SHA across a navigation snapshot to avoid moving-ref mismatches. Unknown branch or deleted ref returns scoped 404. |
| Directory and file | Path omission means root. Resolve each path against the pinned tree. Use fixed GitHub Git Trees/Blobs or Contents endpoints selected by the adapter. Inspect tree entry type first, refuse symlink following, gitlinks/submodule access and arbitrary downloads. Page bounded, sorted local slices of a bounded nonrecursive tree response, report truncation explicitly and never follow a provider download URL. Fetch a regular blob only if within the display cap. Decode bounded Base64 and strict UTF-8, treat binary, unsupported and oversized files as typed display states. Render as text. GitHub Contents has a 1,000-entry directory limit and size-dependent media support. |
| Commit history | Propose showing synchronized default-branch import facts, with label for historical reachability and partial coverage. Branch selection for file browsing does not imply per-branch analytics or cached commit history. If separately approved, a branch-scoped live history uses pinned head SHA and provider pagination. |
| PR list / detail | List scoped synchronized metadata by state/filter with freshness. A proposed individual read resolves repo-local PR number, and Module 06 owns detailed review UI. |
| Unavailable | Distinguish empty repo, missing ref/path, unsupported file, service/throttle, archived project and revoked access. Private contents are live only and no-store. Before emitting an upstream response, recheck current session, membership, project and access gates. Discard responses from revoked or obsolete scopes. |

[GitHub Contents API](https://docs.github.com/en/rest/repos/contents) · [Git Trees API](https://docs.github.com/en/rest/git/trees) · [GitHub commits API](https://docs.github.com/en/rest/commits/commits) · [Pagination](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api)

### Upstream REST operations

| Capability | Fixed GitHub endpoint family | Credential and scope |
| --- | --- | --- |
| Verify App and actor association | `GET /app/installations/{installation_id}`, `GET /user`, `GET /user/installations` | App JWT for the first call and user access token for the other two. Require the candidate in the paginated user result as well as the App result. |
| Mint, discover and revoke access | `POST /app/installations/{installation_id}/access_tokens`, `GET /installation/repositories`, `DELETE /installation/token` | App JWT to mint. Installation credential to list its effective selection or revoke that credential. Validate returned IDs and permissions. |
| Read repository facts and refs | `GET /repos/{owner}/{repo}`, `GET /repos/{owner}/{repo}/branches`, `GET /repos/{owner}/{repo}/branches/{branch}` | Installation credential scoped to the expected repo. Verify provider ID after resolving owner/name. |
| Browse Git objects and commits | Repository `GET /git/commits/{sha}`, `GET /git/trees/{sha}`, `GET /git/blobs/{sha}` and `GET /commits` | Use the verified branch→commit→tree→blob chain. For import, use the commits endpoint with the pinned SHA and bounded pages. No arbitrary blob/SHA lookup supplied by the browser. |
| Read PRs and route review facts | Repository `GET /pulls`, `GET /pulls/{number}` and, for Module 06, `GET /pulls/{number}/reviews` | Installation credential for permitted reads. Re-read PR detail when the list shape cannot prove merged/closed state. Review actions remain behind Module 06's actor capability. |

[App REST operations](https://docs.github.com/en/rest/apps/apps) · [Installation REST operations](https://docs.github.com/en/rest/apps/installations) · [Branches](https://docs.github.com/en/rest/branches/branches) · [Pull requests](https://docs.github.com/en/rest/pulls/pulls)

### Input validation

| Input | Proposed boundary rule (Q03/Q06/Q07) |
| --- | --- |
| Local IDs, provider IDs, PR numbers | Use shared UUID validator on local IDs. Use positive canonical decimal strings, no sign, exponent or leading zero for external IDs and PR numbers. Propose bounded PostgreSQL positive bigint range with lossless wire parser, or approved exact wider type if provider evidence requires it. Use no JavaScript Number conversion. Validate and explicitly narrow needed provider fields before trust. |
| Branch and commit | Accept exact branch names conforming to Git ref rules, slash allowed, maximum 255 UTF-8 bytes proposed. Reject control characters, disallowed ref syntax, revision expressions and leading/trailing ambiguous whitespace. Accept a full hexadecimal commit SHA from the approved hash format (currently 40 hex for the proposed contract), normalize hex case and require a signed `ref_cursor` bound to the repo, actor, scope and SHA. A SHA lookup alone does not establish repository provenance. Accept `branch` or `commit_sha` or neither, with neither resolving default. Historical commit browsing from imported facts requires separate eligibility approval. |
| Path | Decode the query value once via strict request parsing. Preserve filename bytes represented by valid UTF-8. Reject absolute paths, empty internal segments, dot and dot-dot segments, backslashes, NUL/control bytes and ambiguous encoded separators or double-encoding. Proposed maximum 1,024 UTF-8 bytes and 64 segments. Encode segments independently and query values through the URL API. Document unavailable filenames outside this policy. |
| Pagination and filters | Propose shared signed opaque cursors, maximum 2,048 characters, scoped to principal, route, workspace/project/repo, normalized filters, sort and pinned ref as applicable. Limit 1–100, default 25. Reject unknown, repeated or incompatible fields. Use enumerated state/archive filters with exact matching. No search required for MVP discovery. |
| OAuth | Strict phase-specific allowlist of single query fields. State is exactly 43 base64url characters under the proposal. Treat code as opaque bounded printable data, proposed maximum 1,024 bytes, and only accept the approved setup actions or OAuth errors. Never reflect provider error descriptions or accept redirect destinations from requests. |
| Webhook and upstream | Require one delivery GUID, one bounded event token and one well-formed SHA-256 signature header. Require expected JSON shape, allow additive provider fields but persist only required data. Use JSON byte, depth, field and array bounds before projection, lossless external numbers, and bounded upstream response streaming. Initial proposed webhook limit 2 MiB, file display 256 KiB, pending fixture validation and Q07. Oversized valid provider events may require GitHub operator recovery. |

Build upstream URLs from fixed method/path templates, configured `HTTPS` api.github.com and the fixed GitHub authorization/token routes. Encode canonical segments and queries, prohibit user-supplied URLs, validate host, port, scheme and route on provider Link pagination (or extract only approved page parameters), and reject arbitrary redirects. On repository rename, resolve the current repository via an approved fixed lookup and verify stable ID. Never forward Authorization across origins. Verify TLS and validate media types and payload shapes. Render filenames, file contents, commit messages, PR text and provider names as inert text, with no embedded HTML, SVG, remote previews or navigation to unchecked URLs.

## API catalogue

Methods and paths are relative to `/api/v1`. PDF marks an existing path. Request details, DTOs and new status/error mappings are proposed for Q03/Q06. All browser operations require a verified Module 01 session with current scope, except HMAC-only webhook ingress. Apply shared origin policy to regular browser reads, exact Origin and `X-CSRF-Token` to normal mutations, the special same-origin CSRF-protected fetch for connect, and session-bound state for callback. Browser payloads are no-store. Success JSON uses `{"success":true,"data":{}}`. Error JSON uses `{"success":false,"error":{"code":"…","message":"…"}}`. Redirects and 204 are bodyless exceptions. Types use snake_case, UUIDs for local identities, strings for provider IDs and UTC ISO 8601 timestamps. Scope collection requests explicitly, and derive scope for item requests from stored parents. Apply validation rules above and reauthorize each page. Omitted inputs mean no query/body.

| Method and path | Source | Purpose, scope and permission | Inputs | Success and ordering | Special restrictions / errors |
| --- | --- | --- | --- | --- | --- |
| GET `/github/connect` | PDF | Start installation or user proof, Workspace Owner/Admin with optional Active project authority. | Query `workspace_id`, optional `project_id`, mode=install or authorize. | 200 ConnectionStart. | Dedicated GET CSRF protection. 409 `PROJECT_ARCHIVED` with archived project. Provider setup failures use shared mapping. |
| GET `/github/callback` | PDF | Complete scoped setup or OAuth stage. Verified initiating session and action authority. | Query setup state, `installation_id` and setup_action as allowed, or OAuth state + code, or state + error. Allowlist phase-specific provider fields once verified. | 303 to fixed next OAuth stage or local result. | 400 `CONNECTION_STATE_INVALID` on malformed, expired or replayed state, 401 on missing session, concealed denial for foreign install. Valid cancellation using bound state redirects with cancelled result. |
| POST `/repositories` | PDF | Link existing eligible repository, project manager on Active project. | Body `workspace_id`, `project_id`, `installation_id` (local UUID), `github_repo_id`. | 201 RepositoryDetail, Location `/api/v1/repositories/{id}`. | Exact Origin and CSRF. 409 `REPOSITORY_LINK_EXISTS` or `PROJECT_ARCHIVED`, concealed conflicting external binding, provider rate/failure mapping. Schedules initial sync atomically. |
| GET `/repositories/:id` | PDF | Details and sync state, visible project. | Path id. | 200 RepositoryDetail. | Archived history subject to policy. Minimal notice for known revoked access. Cached metadata is labeled and gated. |
| GET `/repositories/:id/files` | PDF | Browse directory or display file, project read and live provider access. | Path `id`, query `branch` or `commit_sha`, optional `ref_cursor` for a signed branch snapshot, optional `path`, and directory `limit`/`cursor`. | 200 BrowseResult. Directory sort by exact name then path. | 404 `REPOSITORY_REF_OR_PATH_NOT_FOUND`, 409 `REPOSITORY_ACCESS_REVOKED` for visible link with denied provider access, 409 `PROJECT_ARCHIVED` if live archived browsing remains disabled. Provider throttle/failure mapping. |
| GET `/repositories/:id/pulls` | PDF | Scoped PR metadata list, project read. | Path id, query state, limit, cursor. | 200 Page<PrSummary> with freshness. Sort `provider_created_at` DESC, number DESC. | Respect archive/history and current provider access gates. Partial data explicitly marked. |
| POST `/github/webhooks` | PDF | Provider inbound delivery. No browser session, Origin or CSRF. | Raw JSON + three required GitHub headers. | 202 newly queued; 200 duplicate, ignored or ping. JSON receipt, no payload data. | Durable commit before 2xx. See ingress dispositions below, including 400/401/413/415/503. |
| GET `/repositories` | Q03 | List linked repositories for visible project. | Query `workspace_id` and `project_id`, limit, cursor. | 200 Page<RepositorySummary>, `created_at` DESC, id DESC. | Current visibility per row. Archived and revoked summaries follow history rules. No hidden totals. |
| GET `/repositories/:id/branches` | Q03 | Branch selection, project read and live provider access. | Path id, query limit, cursor. | 200 Page<BranchSummary> in provider order. | Same archive, throttle and revocation behavior as files. |
| GET `/repositories/:id/commits` | Q03 | Synchronized commit history, project read. | Path id, query limit, cursor. | 200 Page<CommitSummary> with freshness, `committed_at` DESC, sha DESC. | See approved coverage before enabling optional branch-aware history. Archive/history and revoked gates as PR list. |
| GET `/repositories/:id/pulls/:number` | Conditional Q03 | Read one PR summary, project read. | Path id and decimal number. | 200 PrSummary with freshness. | Scoped 404 for missing PR. Prefer list/deep link or Module 06 workflow unless detail is needed. Archive/history and revoked gates apply. |
| GET `/github/installations` | Q03/Q06 | Discover link-eligible local installations for target project. | Query `workspace_id`, `project_id`, limit, cursor. | 200 Page<InstallationSummary>, `created_at` DESC, id DESC. | Active project and linking privilege. Workspace management scope without project is a separate Q06 decision. |
| GET `/github/installations/:id/repositories` | Q03/Q06 | Discover eligible GitHub repository candidates. | Local installation UUID id, query `workspace_id`, `project_id`, limit, cursor. | 200 Page<RepositoryCandidate> in provider order. | Align installation/workspace and verify selection before return. Conceal foreign IDs, apply rate/failure mapping. |
| DELETE `/repositories/:id` | Conditional Q03–Q06 | Remove local link if approved, project write guard and unlink permission. | Path id, exact Origin and CSRF. | 204. | 409 `PROJECT_ARCHIVED`, authorized idempotent replay under the approved tombstone policy, no provider write. |
| GET `/repositories/:id/sync-status` | Conditional Q03 | Scope and permissions mirror repository details. Add only if details cannot serve polling. | Path id. | 200 Freshness. | Same history and revoked restrictions as details. Repository details suffice for the proposal. |

Every regular endpoint uses 400 `VALIDATION_ERROR`, 401 `AUTHENTICATION_REQUIRED`, 403 `PROJECT_ACTION_DENIED` or `CSRF_REJECTED` where applicable, uniform 404 for missing or concealed resources (proposed `REPOSITORY_RESOURCE_NOT_FOUND` for Module 05), and shared 429 `RATE_LIMITED` with Retry-After, 503 `SERVICE_UNAVAILABLE` and 500 `INTERNAL_ERROR` as applicable. Allow a proposed 502 `GITHUB_UPSTREAM_ERROR` for invalid/upstream failures and 429 `GITHUB_RATE_LIMITED` for user-visible provider throttle with safe Retry-After. Never pass through credentials, provider internals or unauthorized identifiers. A bounded inline provider failure does not start background retries for interactive reads. Provider order cursors can drift when GitHub data changes, with deduplication and restart available if a cursor is invalidated. Local canonical reads label freshness below. Manual retry remains advanced.

| DTO | Proposed fields |
| --- | --- |
| ConnectionStart / callback / receipt | authorization_url (server-built `HTTPS` GitHub URL). Callback carries an allowlisted local result or next fixed OAuth stage. Receipt data is received: true. |
| InstallationSummary / RepositoryCandidate | Installation local id, account_login, account_type, access_status. Candidate `github_repo_id`, full_name, visibility, default_branch, link_eligible and safe reason if applicable. Never identify a foreign binding. |
| RepositorySummary / RepositoryDetail | id, `workspace_id`, `project_id`, full_name, visibility, default_branch, archive_state, link_status, access_status and freshness. Detail adds scoped `installation_id` and server-computed permitted actions where authorized. Revoked projection keeps identifiers, flags and safe status only unless Q04/Q05 approve history fields. |
| BranchSummary / BrowseResult | Branch `name`, `head_sha`, `is_default` and `ref_cursor` for the scoped branch snapshot. Directory/file responses may renew that cursor within its approved absolute lifetime. Discriminated variants directory (path, `commit_sha`, entries and `next_cursor`, truncated), text (path, `commit_sha`, encoding=utf-8, text, size_bytes), unavailable (path, `commit_sha` if available, reason=empty_repository, binary, too_large or unsupported). Entries contain name, path, kind and optional size only. |
| CommitSummary / PrSummary | Whitelisted fields from the synchronized metadata contracts below. Author projection is approved stable ID and optional display login or local attribution when authorized. No raw payload, unverified email or token. |
| `Page<T>` / Freshness | items, `next_cursor` (null at end), freshness on cached-source collections. Freshness carries sync_status, coverage, `last_attempted_at`, `last_successful_sync_at`, last_verified_at and optional retry_at; include access_status in standalone freshness. Poll details only while authorized and respect backoff. |

[Shared architecture API](../../ARCHITECTURE.md#api-catalogue) · [OpenAPI baseline](../openapi.yaml)

## Initial synchronization, freshness and event ordering

### Durable initial import (Q05–Q07 proposal)

1. Verify repository access outside a transaction. In one short transaction, use Module 03's transaction-bound project guard, revalidate actor and workspace→project→installation alignment, verify captured local access revision, insert the repository and set its import checkpoint and due time. Return the durable pending link. The repository row is the initial-sync schedule. After restart, the worker claims due rows and expired leases without an in-memory queue or new job table.
2. Under a short claim transaction, set lease token, deadline and attempt epoch; release all locks. Resolve current installation and target access and retrieve repository metadata. Pin the default-branch head SHA, record import policy and start time, and import commits reachable from the pinned SHA. For empty repos record verified empty coverage. Propose up to 500 commits or 90 days by committer time, whichever boundary is encountered first, and up to 200 PRs created within 90 days across open and closed plus up to 200 open PRs irrespective of age. Derive merged from provider facts, deduplicate overlapping windows and record caps, dates and scope in coverage. PR ordering by creation and bounded pages can drift; no snapshot or inclusive completeness claim on a mutable provider list. Q06 owns final caps, branch scope and PR window. Define a bounded per-push import policy using authoritative current ref and compare ranges when available. A force update or truncated compare sets a coverage gap and may schedule an event-triggered bounded import on the repository row. Delayed push deliveries never move a stored branch view backwards.
3. Fetch one bounded page outside a transaction and validate results. Apply upserts and advance the checkpoint together using the same bounded transaction and current lease fencing. Checkpoint includes stage, pinned SHA, safe page/offset, counters, boundary dates and truncation, never a credential or a provider-supplied URL. On an invalid checkpoint or unusable pinned ref, restart only the affected stage within the approved attempt budget and preserve idempotent rows and incomplete coverage. A crash before commit repeats the same page. A crash after commit resumes from its successor. Reclaim expired leases and stop execution for the former owner.
4. Revalidate project policy, link, installation, access hold, lease and revision before each final write after network reads. Interactive admission uses the initiating member's current authorization. Once linked, approved synchronization runs as a scoped service, independent of whether the initiating member later leaves. Archive, revoked access or unlink can pause or cancel the import and fence workers; see lifecycle policy below. User cancellation is pending Q05/Q06 and no endpoint is proposed for it.
5. Set last-success time only after all required stages of the approved scope commit. Keep successful pages on partial failure with partial coverage, set last attempt and schedule retry or terminal failure with safe reason. Restart-based catch-up or restoration may enqueue a bounded refresh on the same row when access is freshly proven, subject to archive and scope policy. Periodic discovery of missed events remains advanced.

### Proposed status and freshness model

| Axis | Values and transitions |
| --- | --- |
| Local link | linked → unlinked only if approved. Same-project reactivation requires fresh verification, explicit permission and new scheduled import. |
| Provider access | unverified → allowed after authoritative proof; allowed → hold on suspected loss or lifecycle signal; hold → allowed or revoked after scoped provider verification. Proven suspended or removed access → revoked; fresh authoritative proof required for recovery. An upstream timeout, throttle or ambiguous 404 is insufficient to declare permanent revocation. Deny private data on uncertain access. |
| Sync work | pending → syncing on claim → synced after last page. Transient interruption → pending with retry due; terminal exhaustion → failed. Lease expiry consumes an attempt and reclaim follows retry rules. Pause or cancel on policy change without treating interruption as completion. |
| Display freshness | stale is a derived projection for retained data outside Q06 approved age/coverage or after a failed update, known gap or dirty state. access_revoked is a derived presentation from the access axis. Partial coverage can coexist with pending, syncing or failed. A single webhook refreshes affected facts without marking an incomplete import synced. Live browse may use a new provider check while previously synchronized history remains stale. |

Track `last_attempted_at`, `last_successful_sync_at` (PDF `synced_at`), `last_provider_observed_at`, `last_verified_at`, and coverage per repository. Propose labeling data stale after 24 hours without completing the requested source scope or when a gap is known, pending Q06. May expose authorized cached metadata with age, bounds and partial/stale labels while provider access has a current proof under the approved policy. Without current proof return safe source-unavailable status. Do not show revoked private contents or metadata beyond the approved historical projection. Distinguish verified empty from unavailable in Module 08 and profile projections.

### Idempotency and order (Q05/Q06 proposal)

- Uniqueness in PostgreSQL is authoritative for delivery GUID, install ID, repository link, repository/SHA and repository/PR number plus provider PR ID. Upserts assert stable identity agreement. Retries that encounter an identity mismatch halt and audit a safe invariant error.
- A webhook is a change signal, not a timeline. Resolve mutable facts via authoritative scoped GitHub reads. Before a network fetch capture current installation access epoch and repository projection revision. In the final transaction lock in the documented order and require the same epochs and current lease. Upsert only after the compare-and-set succeeds, then advance the projection revision with the facts and applicable work outcome. On mismatch discard the response and re-read or requeue within a bounded contention policy. For PRs additionally reject an older provider `updated_at`. Equal timestamp conflicts use a fresh canonical read and the same revision fence. Provider reads can lag and have no universal version. Record irreconcilable uncertainty as stale and retry boundedly, rather than promoting it to current. Signed access-loss signals close local gates before any later authoritative restore. GitHub event timestamps are advisory.
- Upsert commits as immutable SHA facts, preserving historical rows on force push or branch deletion. A branch rename, delete, force update or unresolved gap invalidates relevant coverage. Live branch browsing resolves current refs. Avoid treating append-only historic rows as current branch membership. PR reopen/close/merge state always comes from the provider, with stale compare-and-set failures unable to roll it back.
- Use one PostgreSQL transaction for the bounded writes, checkpoint or delivery outcome, and any Module 06 persistence supported on the same transaction client. For multi-repository lifecycle delivery, gate the installation first where applicable and process bounded batches with a durable cursor in the delivery; the final batch commits the terminal outcome. Repository-scoped writes check the gate and epoch for every batch. If Module 06 integration cannot use the same transaction, keep the delivery nonterminal with a durable stage and stable handoff key in the existing delivery row, and require an idempotent consumer acknowledgement before marking processed. Conditional review events remain gated until one of these contracts is approved and tested.

### Metadata contracts (PDF pp. 33–36, 42)

| Entity | PDF fields and proposed extensions | Semantics |
| --- | --- | --- |
| Repository | PDF id, project_id, installation_id, github_repo_id, full_name, `synced_at`. Proposal adds aligned workspace, owner/name, visibility, default branch, local/access state and provenance. | Stable GitHub repository ID and local UUID survive rename. GitHub remains authoritative for names, visibility and refs. |
| Commit | PDF repository_id, sha, author_github_id, committed_at. Proposal adds message, provider_authored_at and optional validated provider URL. | Cover merge commits once and commits appearing on multiple branches once per repo. Git author data is untrusted. Use GitHub's resolved author account ID when present, preserving the distinction between an attributed account and verified authorship, and Module 01 verified link at projection time. Never match by unverified email or username. Keep unknown authors as unmapped. Retention on force push/deletion follows Q05/Q08. Module 08 decides time semantics and contribution calculations. |
| PR | PDF id, repository_id, number, state, author_github_id, created_at and merged_at. Proposal adds provider PR ID, title, head/base refs and SHAs, provider created/updated/closed timestamps and local synchronized time. | Create local ID once. Resolve by local ID for Module 06 and by repository/number for provider operations. Canonical state open, closed or merged. Merged requires the provider merge field or merge timestamp from the relevant API. Reopen updates state without changing IDs. Preserve review FKs after revoke or archive. Bound and validate text before storage. |

## Webhook registration and durable processing

### Raw-body ingress and dispositions (Q06/Q07 proposal)

Mount POST `/github/webhooks` before global JSON parsing and browser Origin/session/CSRF middleware. Enforce body and time bounds at ingress, reject unsupported content type or encoding and preserve original bytes. Require one `X-GitHub-Delivery`, `X-GitHub-Event` and `X-Hub-Signature-256`. Parse sha256= plus 64 hexadecimal characters, calculate HMAC-SHA256 over the untouched bytes and compare equal-length digests in constant time. Only then parse lossless JSON, validate event/action/identifiers using the event allowlist, resolve installation and repo against existing local bindings, and insert the unique delivery with its disposition. Scope resolution uses indexed local reads. Any provider reads or fanout run asynchronously. On signed possible access removal, propose atomically recording a pending access gate with the delivery registration. Treat delivery/event headers as routing and dedupe metadata. HMAC covers body bytes and does not cover the headers. Validate expected event/action shape before acting and compare a stored body digest when the same delivery GUID reappears. Use unresolved access-changing deliveries indexed by stable installation/repo to fail closed. For a selection delivery affecting several repositories, an installation-wide temporary hold is the conservative proposal until the affected set is verified. Record local access revision changes in the same transaction as gated registrations for known bindings, then resolve restoration races or explicitly escalate gates with authoritative reads. Final linking and callback binding check these gates by provider ID, including a lifecycle delivery registered before the corresponding local row. A terminal access-verification failure keeps its hold until resolution. Do not acknowledge until the registration transaction commits. Aim below GitHub's 10-second delivery window and set a smaller approved internal deadline. [Webhook validation](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) · [Webhook best practices](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks)

| Condition | Proposed receipt behavior |
| --- | --- |
| Missing, malformed or invalid signature | 401 `WEBHOOK_SIGNATURE_INVALID`. No delivery write. |
| Missing/invalid GUID, event, JSON or required event content | 400 `VALIDATION_ERROR`. No queued delivery. |
| Oversized or unsupported media/encoding | 413 `WEBHOOK_PAYLOAD_TOO_LARGE` or 415 `WEBHOOK_MEDIA_UNSUPPORTED`. Preserve stable safe envelope. |
| Supported data event, scoped bound installation/repo | 202 after unique pending insertion. Revoked data activity is ignored with durable receipt unless a supported event is needed for access verification. |
| Unknown install or unlinked repository | Durable minimal ignored receipt for data events. Valid lifecycle events may queue for existing-binding verification or terminal disposition without creating scope. Keep registered lifecycle loss signals even if GitHub access already changed. |
| Unsupported signed event/action | 200 after minimal ignored receipt, no regular payload projection. |
| Duplicate GUID | 200 after confirming previous commit. Never enqueue again. Audit signed conflicting envelope without replacing the first accepted delivery. |
| Database failure or unknown durable outcome | 503 `SERVICE_UNAVAILABLE`. An approved operator redelivery of the same GUID safely resolves commit ambiguity. GitHub does not automatically redeliver failures. |
| Ping | 200 after durable processed marker with no sync work. Still verify signature and headers. |

[Handling failed GitHub deliveries](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries)

### Worker lifecycle (Q05–Q07 proposal)

| Stored status | Transition and recovery |
| --- | --- |
| pending | Newly registered and due. Claim atomically → processing. |
| processing | Holds random lease token, `expires_at` and incremented attempt counter. Fenced final transaction → processed, ignored, `retry_scheduled` or failed. Bounded progress can checkpoint under the same token. |
| `retry_scheduled` | Safe temporary error or expired lease, with durable `next_attempt_at`. Claim only when due. Preserve cursor and progress. |
| processed | Durable final success and applicable downstream acknowledgement. Terminal. |
| ignored | Unsupported, irrelevant or intentionally policy-suppressed delivery with audited reason. Terminal. |
| failed | Permanent invalid data, irreconcilable authorization/config failure or exhausted retry budget. Terminal with safe reason and operator alert. Revocation holds stay effective until resolved through approved verification. |

Claim a small ordered due batch with SELECT FOR UPDATE SKIP LOCKED and update its lease in the same short transaction. Due order uses `next_attempt_at` then `delivery_id` (repo ID for initial work). Separate bounded expiration query transitions expired leases to retry or failed. Reclaims consume the original attempt. Rotate tokens on claim; lease heartbeat and completion are conditional on current token and unexpired deadline. Use scoped short final transactions with the global lock order below. Read GitHub and do expensive decoding outside all database locks. Propose 60-second leases, heartbeat for bounded longer work, five failed/expired attempts, exponential delay starting at 30 seconds with jitter and a 15-minute local cap, honoring longer provider Retry-After/reset. Normal committed checkpoints/yields do not exhaust a failure budget. Use an absolute retry age window approved in Q06/Q07. On shutdown stop claiming, finish bounded in-flight transactions within grace or allow lease expiry. Keep readiness bounded, track queue age, rate-limit budget and terminal counts, and audit only safe classification and local correlation IDs. Repeated processing is at least once. Dashboard/manual retry and unattended missed-delivery reconciliation are advanced. Terminal remediation by authorized operators requires a documented approved procedure and must preserve dedupe and fencing. [PostgreSQL locking](https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE)

### Shared GitHub REST failure handling

| GitHub result | Provider transport behavior |
| --- | --- |
| Primary/secondary limit (429 or qualifying 403) | Parse rate budget and reset, honor Retry-After and zero-remaining reset, use the later applicable boundary. For secondary throttling without hints, wait at least one minute before retry, increasing delay after repeated signals. Return safe 429 and retry time to the UI or persist worker retry. |
| 401 | Evict the relevant token. Renew once for a safe eligible read, otherwise classify as configuration/authorization failure. Token creation uses bounded retries and never falls back to broader credentials. |
| 403/404 access or missing data | GitHub may conceal private resources with 404. Resolve with the approved App/installation checks, distinguish missing path/ref from repository denial, gate access and fail closed while uncertain. Do not endlessly retry confirmed permission loss. |
| Timeout, transient network or 5xx | Bound connect/total request time (proposed total 5 seconds per read), response size and retries. Inline reads may attempt one safe retry only within total request budget. Durable workers schedule bounded retries for transient failures. |
| Invalid upstream response | Reject before storage or render, map to safe 502, audit validation class and use bounded retry only for a plausibly temporary read failure. |
| External write with uncertain outcome | Module 06 owns intent and reconciliation. Shared transport surfaces uncertainty. A write requires approved actor credential, capability and caller policy and cannot be blindly replayed. |

Use per-installation budgets plus a bounded process-wide budget shared by interactive and worker traffic, proposed one concurrent provider request per installation initially, separate App-auth/user credential budget and reserved room for interactive requests. For multi-process runtime, coordinate budgets under Q07 before enabling concurrency that makes process limits unsafe. Control provider per_page, maximum pages, bytes and cursor age. Do not rotate credentials to bypass quotas. Apply bounded source handling to Module 06 reads as well. [GitHub REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) · [REST troubleshooting](https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api)

## Database requirements (Q05–Q07 proposal)

Use codesync schema and proposed columns below. All columns are NOT NULL unless marked nullable (?), with no implicit defaults except those shown. All instants are timestamptz. Local IDs are uuid, with the existing application UUID generation convention. Provider IDs and PR numbers are positive bigint with lossless parsing and decimal-string transport. Use named CHECKs for status values, lengths and row invariants. All listed FK deletions are RESTRICT; history retention follows Q05/Q07/Q08. Database-generated times are statement_timestamp() by default on creation/receipt or initial updated_at, with updates set by the owning service. An immutable row's updated time changes only when its permitted metadata is enriched.

| Table | Columns, types and defaults | Keys, constraints and retention |
| --- | --- | --- |
| github_installations | id uuid; workspace_id uuid; github_installation_id bigint; github_app_id bigint; account_github_id bigint; account_login text; account_type text; access_status text default unverified; access_epoch bigint default 0; provider_created_at?, provider_updated_at?, suspended_at?, last_verified_at?, revoked_at?, created_at, updated_at instants. | PK id; UNIQUE github_installation_id for the proposed single-App model; UNIQUE (workspace_id,id) for repo FK; workspace_id FK workspaces(id). Bound login/type and allow only approved account and access values. Epoch nonnegative. No plaintext credentials. Keep revoked rows for matching lifecycle events and downstream history. Multi-App registration needs a reviewed composite provider key. |
| repositories | id, workspace_id, project_id, installation_id uuid; github_repo_id bigint; full_name, owner_login, name, visibility text; default_branch? text; link_status text default linked; access_status text default unverified; projection_revision bigint default 0; sync_status text default pending; sync_checkpoint jsonb default {}; sync_failures integer default 0; sync_next_attempt_at? instant; sync_lease_token? uuid; sync_lease_expires_at?, last_attempted_at?, synced_at?, last_provider_observed_at?, last_verified_at?, provider_updated_at?, unlinked_at?, archived_sync_paused_at?, created_at, updated_at instants; last_sync_error_code? text. | PK id; UNIQUE github_repo_id across retained bindings under the proposed no-sharing/foreign-relink policy; FK (workspace_id,project_id) → projects(workspace_id,id); FK (workspace_id,installation_id) → github_installations(workspace_id,id). Positive provider ID, nonnegative counters/revision, approved visibility/link/access/sync values and bounded names and checkpoint shape. Unlinked requires unlinked_at. Lease fields pair and are set exactly while syncing; claimable pending rows have next_attempt, paused rows remain nonclaimable. Insert link with due time and verified scope; retain row for child FKs. |
| commits | repository_id uuid; sha text; message text; author_github_id? bigint; provider_authored_at? instant; committed_at instant; provider_url? text; first_seen_at, updated_at, last_synced_at instants. | PK (repository_id,sha); FK repository_id → repositories(id); normalized SHA CHECK, bounded message and URL, positive subject ID when present. No local author FK because identity projection uses current verified link. No automatic removal on force push, branch deletion, archive or access loss. |
| pull_requests | id, repository_id uuid; github_pr_id, number bigint; title, state, head_ref, base_ref, head_sha, base_sha text; author_github_id? bigint; provider_created_at, provider_updated_at, last_synced_at, created_at, updated_at instants; provider_closed_at?, merged_at? instants. | PK id; UNIQUE (repository_id,number), UNIQUE (repository_id,github_pr_id); FK repository_id → repositories(id). Check normalized refs/SHAs, text bounds and allowed states; merged requires merged_at, open has no merged_at; define close timestamp consistency from verified provider fixtures. Preserve id for Module 06 review FKs and retained history. Local created_at is row insertion; PDF PR creation time maps to provider_created_at. |
| webhook_deliveries | delivery_id uuid; event text; action? text; github_installation_id?, github_repo_id? bigint; workspace_id?, installation_id? uuid; payload? jsonb; payload_digest? bytea; status text default pending; attempt_count, failure_count integer default 0; next_attempt_at?, lease_expires_at?, provider_event_at?, completed_at?, payload_expires_at? instants; lease_token? uuid; work_checkpoint jsonb default {}; access_gate_pending boolean default false; last_error_code? text; received_at, updated_at instants. | PK delivery_id; optional same-workspace FK (workspace_id,installation_id) → github_installations(workspace_id,id), MATCH FULL. Provider IDs are nullable for ping/irrelevant event. Check bounded event/action, positive IDs, 32-byte digest, nonnegative counters, approved states, paired lease fields exactly while processing, pending/retry due time, terminal completed_at, and payload expiry when present. Verify resolved provider and local installation agree under lock. Raw request used for HMAC only. Persist minimal validated event facts needed for processing/recovery; keep sensitive payload projection access restricted and encrypted as required by Q07. |

Sync checkpoint contains a versioned allowlist of stage, scope and progress values plus coverage where applicable. Delivery checkpoint holds bounded fanout progress and any approved downstream acknowledgement stage/key. Avoid unchecked tenant identifiers in JSON. Expiry purges payloads after terminal retention window and recovery needs, leaving a minimal GUID tombstone for the approved replay/dedupe horizon. Do not purge a pending access gate or payload needed by an active retry/handoff. Propose 30 days after terminal for restricted payload and 90 days for redacted processing history, with longer GUID tombstones subject to Q07; redelivery beyond the horizon requires an approved operator policy. No automatic purge of commit, PR, review or binding rows is proposed. Limit payload access to worker and approved operations privileges; no browser or analytics access. Verify encryption in transit, at rest and in backups. [Security policy](../../SECURITY.md)

| Query / integrity | Proposed index |
| --- | --- |
| Workspace installation discovery | github_installations (workspace_id, created_at DESC, id DESC). |
| Project repo page, aligned installation lookups and provider resolution | repositories (workspace_id, project_id, created_at DESC, id DESC), (workspace_id, installation_id, id). UNIQUE github_repo_id serves stable provider lookup. |
| Commit page and scoped time range | commits (repository_id, committed_at DESC, sha DESC). Evaluate separate author/time index only with actual projection plans. |
| PR age/state and source analytics | pull_requests (repository_id, provider_created_at DESC, number DESC) and (repository_id, state, provider_created_at DESC, number DESC). Evaluate partial merged_at range index with Module 08 plans. |
| Initial work and leases | Partial indexes on (sync_next_attempt_at,id) for pending claimable rows and (sync_lease_expires_at,id) for syncing rows. |
| Due delivery work and lease recovery | Partial (next_attempt_at,delivery_id) for pending and retry_scheduled, (lease_expires_at,delivery_id) for processing. |
| Access gates and provider event-time query | Partial (github_installation_id,github_repo_id) for access_gate_pending; scoped (installation_id,provider_event_at DESC,delivery_id) where event time is known, contingent on operator query evidence. Index terminal payload expiry if the bounded cleanup plan requires it. |

Do not add a sync job table for one initial import per repository. Revisit only if independent concurrent jobs per repository become an approved requirement. The callback state extension is separate from scheduling and must prove atomic consumption and session lifecycle support before implementation. If it cannot, propose only a hashed-state relation with session binding, context, expiry and used_at, with a unique digest and expiry index under Q05/Q06.

### Transactions, migration and rollout

Use one checked-out client for each atomic unit. For final writes, use existing workspace → project locking where applicable, then installation → repository → child rows, with IDs ordered within a resource type. Check current eligibility in that transaction. Installation-wide access gates can commit on installation/delivery rows without taking project locks, then fan out in separately ordered project transactions. Supplemental delivery/initial claim transactions hold only their queue row, release locks before scope/network work, and finalizers acquire delivery rows after resource locks before verifying fence and committing outcome. Initial job uses the repository lease row itself. Access gate updates and binding changes serialize on installation state/epoch, and repo-specific closing holds invalidate affected writes. Keep bounded SQL/lock deadlines and verify deadlock/retry behavior before raising concurrency.

Use the next available ordered migration after the inspected 005. Do not modify applied migrations. Extend existing scoped keys through additive DDL and grant only necessary runtime and worker operations within existing deployment ownership. Keep destructive schema removal outside the rollout. Verify fresh 001→new and seeded upgrade 005→new using disposable PostgreSQL. Check preexisting workspace/project rows, runtime grants, indexes, FK restrictions, plans and conditional rollback or forward repair. On deployment rollback disable new routes/workers safely, preserve queued and linked state, and define recovery and compatibility before resuming. [Database rules](../DATABASE_RULES.md) · [Module 03 guard](MODULE_03.md#archive-transactions-and-concurrency)

## Project archival, access revocation and security

| Change | Required or proposed disposition |
| --- | --- |
| Project archive | Approved Module 03 project guard blocks ordinary local writes, including link and any future unlink or review action. Proposed baseline pauses new initial/import refresh work for archived projects, retains historical facts and suppresses live file browsing until Q04–Q06 settle it. If scope permits, serve retained metadata with age and source access status. |
| Provider-driven events after archive | Register authenticated events independently of archive. Always apply access-loss/security cleanup. Under the proposed baseline mark routine mutable metadata events ignored by archive policy with durable reason and coverage gap. Conditional continuation for already-admitted confirmed provider outcomes or background projection requires explicit Q04–Q06 policy. |
| In-flight sync/provider calls | Recheck state under the relevant final write guard or access policy after network work. Discard stale responses and fence workers. For interactive reads, recheck current scope before rendering or serialization. Operations already observed by a client cannot be recalled. Clear browser state after session denial or scope change. |
| Workspace/project membership removal | Current authorization queries immediately deny new access after committed removal. Reuse Module 02/03 grant resolution and their removal handoffs as optional invalidation signals only. Keep history linked to stable IDs. Rejoin conveys current authorized scope only. |
| Installation/repository access removal | Apply closed gate, evict scoped tokens and cached material, notify downstream through scoped access contracts, and deny live or cached private data. Retain historical rows behind current local, provider and historical policy. Restored access requires authoritative proof before reactivation. |

| Boundary | Required controls and verification |
| --- | --- |
| Browser → CodeSync | Verified server session, exact-origin CSRF where applicable, callback state and replay prevention, fixed redirects, no-store/no-referrer, CSP and inert external text. Authorize by workspace, project, action and property, including guessed IDs and retained facts. Deny unauthorized enumeration. |
| CodeSync → GitHub | Allowlisted TLS destinations and fixed paths, bounded time and responses, lossless provider IDs, per-installation tokens only, credential rotation and safe rate budgeting. Verify installation App/user association and repository selection. Prevent SSRF, redirect forwarding and tenant token reuse. |
| GitHub → CodeSync | Raw-body HMAC and constant-time comparison, strict headers, event/payload bounds and unique durable receipt. Register access-loss signals despite upstream denial. |
| Database, worker and operations | Parameterized queries, scoped composite FKs, short fenced transactions, least grants, restricted payload storage and retention, encrypted backups and staged restoration. Redact private keys, callback secrets, tokens, provider payloads, SQL values and private repository content. Record safe audit reason, actor or local correlation ID when allowed, queue health and revocation outcomes. |

Q07/Q09 govern operational thresholds, supported browsers, retention, staged rollout and applicable ASVS evidence. [Security policy](../../SECURITY.md) · [Frontend rules](../FRONTEND_RULES.md) · [Backend rules](../BACKEND_RULES.md)

## Frontend interfaces

Use protected /repositories and /repositories/:id routes and the existing CodeSync navy, magenta and cyan theme, Inter/system typography, shell and workspace switcher. Compose under frontend/src/features/repositories, use the shared typed transport, and keep tab/form state local or in navigation. For **every** interface, implement labeled loading and empty states, safe errors with an appropriate recovery action, and success feedback for explicit actions. Use semantic controls, visible focus, aria-live status where appropriate, focus return from dialogs, keyboard and touch access, reduced motion and narrow/wide layouts. Prefer stacked controls on narrow screens and confine horizontal scrolling to code or tables that need it. For provider throttling explain retry time without tight polling. For initial and stale data, show coverage and age; for revoked scope remove private content immediately and suppress provider actions. Clear scoped responses on logout, session rotation, workspace/project change or access loss, cancel in-flight requests and discard late responses using identity/scope generation keys. No browser credentials or persistent private response cache. Fields and actions below are proposals unless otherwise approved.

| Interface and placement | Controls, inputs and API | Authorization, feedback and lifecycle behavior |
| --- | --- | --- |
| Repository List, /repositories | Scoped project choice, list, detail links, pagination and link action. GET /repositories. | Project readers see list and sync badges. Empty state offers link only to allowed managers on Active projects. Archive shows authorized history. Revoked rows use safe status and no browse shortcuts. |
| GitHub Connection, list dialog | Workspace/project context and Connect/authorize button. GET /github/connect and callback navigation. | Workspace Owner/Admin with provider proof. Keep focus during start, return to result on callback, show cancellation, pending provider approval or retry. Hide archived linking entry. |
| Installation Selection, picker step | Installation selection and next control, GET /github/installations. | Eligible manager sees only scoped installs. Explain no eligible or suspended installation without revealing foreign installations. Back/retry refreshes scope. |
| Repository Picker, link dialog | Repository choice, bounded pages and confirmation. GET /github/installations/:id/repositories and POST /repositories. | Active project manager. Use single pending submit, preserve selection on recoverable error, handle duplicate without exposing a different project, focus success and show initial sync. |
| Repository Overview, detail | Summary, tab navigation, canonical branch and sync/access display. GET /repositories/:id. | Project readers, archived and revoked safe projections per policy. Announce pending, partial, failed or stale metadata with age. |
| File Browser, Files tab | Breadcrumb links, branch/ref context, paged directory list. GET /repositories/:id/files. | Project read and live access. Explain empty repo, missing path and truncated listing, suppress for archived/revoked policy. |
| Branch Selector, Files control | Labeled selector, paging and default option. GET /repositories/:id/branches. | Project read and live access. Handle branch disappearance, no branches, throttling and reset to default; isolate pinned SHA when selection changes. |
| File Content Viewer, Files preview | Plain text pre/code, path and size. GET /repositories/:id/files. | Live access required. Show binary, oversized or unsupported reason. No HTML execution or remote fetch. Use a labeled keyboard-scrollable region and clear immediately on revoke/scope change. |
| Commit History, Commits tab | Paged rows, author mapping, timestamps and coverage. GET /repositories/:id/commits. | Project read, show pending/stale vs empty, as well as authorized archive history. Suppress private metadata on revoke unless policy permits it. |
| Pull Request List, Pull Requests tab | State filter, paged rows, PR status and approved Module 06 deep link. GET /repositories/:id/pulls. | Project read and source policy. Pending/partial/archived history stays labeled. Review controls live in Module 06 and remain gated. |
| Synchronization Status, overview panel | Status, timestamps, coverage, next eligible retry and bounded refresh. GET /repositories/:id. | Authorized read only. Reflect partial, throttled, terminal and access cases. Disable polling on archive pause/revocation where applicable. Advanced retry dashboard stays separate. |
| Repository Access Revoked State, shared panel | Safe notice, back to list, permitted workspace reconnect affordance. Consume detail or denied read. | Accessible announcement, no private preview. Distinguish revoked from an outage, redirect safely on local membership denial. |
| Repository Unlink Confirmation, conditional dialog | Clearly named local unlink action and confirmation. Conditional DELETE /repositories/:id. | Active project plus approved policy. Review/history impact text, no GitHub deletion. Recheck on submit and announce completion. Return focus to list after success. |

## Backend responsibilities

| Boundary and location | Responsibility |
| --- | --- |
| Repository and GitHub routes/controllers, backend/src/modules/repositories | Explicit parser and policy chain; controllers translate typed inputs into service calls, project response DTOs and fixed redirects. |
| Connection/callback and installation services | Own connection state operation, atomic consumption, GitHub proof, workspace binding and authorized discovery. Module 01 owns user identity policy and the session contract. |
| Repository services and scoped repositories | Model link admission, browsing, local projection and lifecycle ownership. Scoped parameterized repositories own SQL. Module 02 current authorization and Module 03 project guards supply authoritative decisions. |
| Backend GitHub integration, backend/src/integrations/github | Auth adapter, App JWT, token mint/cache/revoke, shared HTTP transport, validation, pagination, budgets and normalized errors. Provide actor-bound capability calls to Module 06 through composition. |
| Initial sync, commit sync and PR sync services | Claim scheduled import, resolve access, checkpoint bounded pages, upsert stable facts and validate freshness revisions and access gates. |
| Webhook signature middleware and registration service | Raw-body ingress, constant-time verification, scoped durable dedupe, access gate and safe receipt mapping. |
| Durable worker and retry scheduler, backend/src/workers | Own process lifecycle, bounded claim/heartbeat, checkpoints, retries and lease recovery. Compose in the Express deployment with the shared pool budget. |
| Transactions and downstream handoffs | Service defines atomic unit and passes one transaction client. Compose review-event handling and contribution read interfaces with their owners. |
| Audit and central errors, backend/src/middleware and app composition | Safe request correlation, rate enforcement and redacted outcomes. Keep readiness bounded, wire raw route before JSON, and protect private data at the controller and proxy. |

No additional service, external queue, Redis or infrastructure is needed for the proposed design. Network I/O stays outside database transactions. [Project structure](../../PROJECT_STRUCTURE.md) · [Backend rules](../BACKEND_RULES.md)

## Cross-module dependencies and handoffs

| Owner and direction | Input → output, authorization | Transaction, idempotency and unavailable behavior |
| --- | --- | --- |
| [01 Identity](MODULE_01.md) → 05, and 05 → profile composition | Verified principal/session and scoped verified GitHub account ID → permitted actor proof and contribution projection. Module 01 owns user credentials and determines who can see peer/profile fields. Editable GitHub URL is insufficient for attribution. | Consume connection state against live session atomically. Resolve attribution in an authorized read snapshot, keyed by stable provider user ID. Return unmapped/unavailable contribution status until verified identity and projection contracts ship. |
| [02 Workspace](MODULE_02.md) → 05 | Workspace ID and actor → current membership/role, committed revocation as optional invalidation. Module 05 checks installation-level action and scope. | Recheck in guarded writes and reads. Revocation is effective on commit regardless of events. Duplicate invalidations are harmless. Missing or concealed membership fails closed. |
| [03 Projects](MODULE_03.md) → 05 | Scoped project and actor/service intent → visibility, management and archive eligibility; requireWriteEligibility for local project mutation. | Same client, workspace→project locking, recheck eligibility after provider I/O. Archive does not rewrite existing history. If guard unavailable, block affected mutations; provider security cleanup has separate scoped admission. |
| 05 → [06 Reviews](MODULE_06.md) | Scoped local PR UUID (or repo + PR number) → stable PR identity, source freshness and approved provider capability. Signed review delivery → normalized local PR ID, GitHub review ID, actor/provider state, delivery ID and access context. Module 06 owns reviewer eligibility, authorization, submission and history. | Shared short transaction with idempotent provider review ID upsert or approved durable handoff with acknowledgement. Reject uncertain writes until reconciled by 06. Gate review subscription when 06 consumer unavailable and source actions when access revoked; preserve confirmed history. |
| 05 → [08 Analytics](MODULE_08.md) | Authorized scope plus half-open UTC window → scoped commit/PR facts, verified attribution coverage, import bounds, freshness and availability. Module 08 checks reporting scope and owns formulas. | Use consistent authorized reads before aggregation, stable repo/SHA and repo/PR keys. No metric writes in 05. Missing, withheld or stale source is explicit and does not imply zero. Q08 resolves historical eligibility after force push, unlink and archive. |

## Testing and acceptance

These are planned cases, with future runtime execution required. Conditional entries depend on named decisions, installed modules or isolated GitHub App credentials. Use synthetic fixtures, disposable PostgreSQL, provider doubles and approved private test-only installations. No production secrets or repositories. Assert denial and absence of unauthorized writes through the real entry point. After Phase 3 approval, record commands, results, fixture versions and evidence owners. Formatting and traceability checks for this document do not certify runtime behavior.

### Unit tests

| ID | Functionality | Preconditions | Scenario | Expected result |
| --- | --- | --- | --- | --- |
| M05-U01 | Callback shape and state | Deterministic state clock | Submit bad state or duplicate parameter | Safe 400; no exchange or binding. |
| M05-U02 | Expiry | Issued state whose deadline passes | Attempt callback | 400 and no effect, including at expiry boundary. |
| M05-U03 | Identifier/ref/path validation | Lossless ID fixtures and Git ref matrix | Submit unsafe branch, invalid SHA, duplicate query or ambiguous path | Strict rejection before provider call; valid slash branch and large lossless ID round-trip. |
| M05-U04 | Freshness projection | Partial, pending, successful, stale and revoked source fixtures | Project details and cached source output | Correct status/time/coverage; revoked fields gated. |
| M05-U05 | Retry classification | Fixed clock and jitter source | Classify reset, secondary throttle, timeout and permanent denial | Correct bounded retry or terminal decision; no blind write retry. |
| M05-U06 | PR transitions | Same local PR and authoritative fixture versions | Open, close, reopen and merge | Local identity stable; correct provider state and timestamp. |

### Mocked GitHub adapter tests

| ID | Functionality | Preconditions | Scenario | Expected result |
| --- | --- | --- | --- | --- |
| M05-A01 | Valid callback | Current verified initiator and approved install proof | Complete callback | Scoped verified install bound once; no repository or identity-link write. |
| M05-A02 | Foreign installation | Callback cites an install absent from actor's eligible proof or bound elsewhere | Submit otherwise valid flow | Concealed denial with no binding. |
| M05-A03 | Cancel installation | Approved cancellation fixture or abandoned setup | Cancel or omit callback | Fixed safe restart UX and no binding. |
| M05-A04 | Branches | Scoped repo and paginated refs | List branches and resolve slash-containing branch | Validated page and pinned SHA. |
| M05-A05 | Directory navigation | Bounded fixture tree and nested path | Navigate and page tree | Stable results for pinned ref with correct path and cursor. |
| M05-A06 | File content | Allowed text blob under cap | Open file | Bounded UTF-8 content from authorized repo/ref. |
| M05-A07 | Empty repository | Empty repo/access verified | Open Branches/Files | Defined empty state, no fabricated default ref. |
| M05-A08 | Binary/oversized file | Binary and oversized fixtures | Request each preview | Typed unavailable status, no unsafe rendering or unbounded read. |
| M05-A09 | Provider rate limit | Retry-After, reset and secondary examples | Read while throttled | Safe delay, worker schedule or 429 with Retry-After. |
| M05-A10 | Expired installation token | Concurrent eligible reads and expiring token | Trigger renewal and one upstream 401 | Single refresh per exact scope, at most one safe read replay. |
| M05-A11 | Rename/transfer | Same stable repo ID; eligible rename and ineligible transfer fixtures | Refresh canonical facts | Rename preserves local ID, ineligible transfer holds access. |
| M05-A12 | Deleted/inaccessible repository | Provider denial and lifecycle verification fixtures | Read and revalidate | Distinguish missing path, ambiguous access and confirmed revocation; never emit private data under uncertainty. |
| M05-A13 | Invalid provider response | Malformed response or provider Link | Fetch repository/page | Safe rejection before projection, no arbitrary outbound request. |

### Webhook fixture tests

| ID | Functionality | Preconditions | Scenario | Expected result |
| --- | --- | --- | --- | --- |
| M05-W01 | Valid signature | Exactly signed raw bytes | POST payload with whitespace | Signature succeeds, 202 only after committed receipt. |
| M05-W02 | Invalid signature | Existing signed fixture | Change raw byte or supply wrong HMAC | 401, no registration. |
| M05-W03 | Missing signature | Valid body and delivery ID | Omit signature | 401, no registration. |
| M05-W04 | Malformed request | Fixture set with malformed HMAC, missing GUID, invalid JSON and oversized body | Send each request | 401/400/413 as specified and no processing. |
| M05-W05 | Unsupported event and ping | Signed envelopes | Deliver each | Terminal ignored or processed receipt, no repo write. |
| M05-W06 | Duplicate delivery | Previously committed GUID | Redeliver with matching or conflicting signed body | 200, one receipt and one work unit, conflict safely audited. |
| M05-W07 | Registration failure | Inject DB failure before commit | POST valid delivery then redeliver | 503, no premature ack, redelivery can register safely. |
| M05-W08 | Installation revocation | Bound installation with selected repositories | Deliver valid deletion or suspension while token fails | Receipt retained, gate denies access and stable history remains. |
| M05-W09 | Selection removal | Two repositories on one install | Remove one via signed event | Only affected private scope is gated and cleanup remains durable. |

### Database and Express integration tests

| ID | Functionality | Preconditions | Scenario | Expected result |
| --- | --- | --- | --- | --- |
| M05-D01 | Authorized link | Verified manager, active project and vetted installation | Link through POST | 201 and same-transaction pending sync row. |
| M05-D02 | Duplicate link | Existing link | Retry or concurrently link same provider repository | One row, same-project conflict and foreign concealment. |
| M05-D03 | Foreign installation and project denial | Two workspaces and a nonmanager | Link across scope or without project authority | Safe 404/403 and no mutation. |
| M05-D04 | Repository listing | Visible and hidden repos | List current project with cursor | Scoped stable pages, no leak/count of hidden repo. |
| M05-D05 | Commit history/PR list | Imported rows with distinct timestamps and ties | List and paginate each | Stable tie-breakers, state filter and freshness. |
| M05-D06 | Constraint enforcement | Fresh plus upgrade disposable databases | Insert duplicate IDs and inconsistent composite FKs, attempt restricted deletes | Expected constraints and least role grants apply. |
| M05-D07 | Initial sync and paginated import | Pinned head and multiple commit/PR pages | Run import to completion | Scope caps, pages and exact timestamps persisted; complete within chosen scope. |
| M05-D08 | Partial import failure | Page 1 committed and failure injected on next page | Observe and retry | Partial coverage visible, checkpoint retained, no success timestamp for incomplete import. |
| M05-D09 | Conditional unlink and relink | Approved policy and PR/review rows | Unlink authorized Active project then revalidate and relink | Stable IDs, no upstream deletion, correct retention and scope. |
| M05-D10 | Callback replay | Bound one-use state | Replay success URL in same session or concurrent callback | One exchange at most, no extra binding. |

### Worker concurrency tests

| ID | Functionality | Preconditions | Scenario | Expected result |
| --- | --- | --- | --- | --- |
| M05-C01 | Atomic claim | Due rows and two workers | Claim concurrently | Disjoint leases and bounded query execution. |
| M05-C02 | Initial sync crash | Checkpoint before/after final commit | Kill worker and restart | Repeat or resume correct page; stale lease cannot finalize. |
| M05-C03 | Webhook crash | Active delivery lease and controlled failures | Crash before or after outcome commit | Retry eligible unfinished work, preserve committed terminal outcome. |
| M05-C04 | Retry schedule | Transient error and due clock | Process and claim before/after due | Correct delay and bounded retries; no network under SQL locks. |
| M05-C05 | Retry exhaustion | Attempt at configured limit | Fail or let lease expire | Terminal failed outcome with safe reason and no endless claim. |
| M05-C06 | Commit and PR dedupe | Overlapping import and event rows | Replay pages and events | One row per stable identity with preserved keys. |
| M05-C07 | Initial/webhook race | Older response arrives after newer commit | Race across scopes and same repository | Old revision is fenced; no stale overwrite or outcome promoted. |
| M05-C08 | Out-of-order events | Reverse PR close/reopen and access changes | Process delayed deliveries | Canonical state wins; safe access gates survive delayed or ambiguous reads. |
| M05-C09 | Atomic outcome and idempotency | Inject exception between upsert and status/ack | Replay | No partial final write, stable counts and recoverable progress. |

### Security tests

| ID | Functionality | Preconditions | Scenario | Expected result |
| --- | --- | --- | --- | --- |
| M05-S01 | Authorized initiation | Owner/Admin, live verified session and approved project | Start with allowed source and CSRF | One bounded state created, URL fixed to configured GitHub flow. |
| M05-S02 | Unauthorized initiation and discovery | Unassigned user, anonymous user and foreign manager | Attempt connect and installation/repo discovery | 401, safe 403/404 as applicable; no state write or upstream enumeration. |
| M05-S03 | Cross-workspace and guessed IDs | Two workspaces and unknown UUID | Request foreign repository detail and private files by guessed/local UUID | Uniform concealed 404 and no upstream call. |
| M05-S04 | CSRF, Origin, session and open redirect | Attacker origin, foreign session and malicious return target | Initiate GET/POST or replay callback with manipulated query | No unauthorized admission, redirect or callback effect. |
| M05-S05 | Credential redaction | Synthetic unique secrets and sensitive request | Capture structured logs, errors, DTOs and proxy traces | No secrets, callback query, private payload or unauthorized content. |
| M05-S06 | SSRF and unsafe path | External redirect, fake host and encoded path fixtures | Supply through cursor, provider Link or file path | No request outside fixed templates or repo scope. |
| M05-S07 | Installation access revoked | Cached token and prior private preview | Suspend/uninstall or remove repo selection mid-request | Current route and provider operations are denied after gate; cached private data hidden. |
| M05-S08 | Archived write and race | Active project and coordinated archive | Race link, an in-flight worker and archive | Archive-first blocks local write; cleanup proceeds; provider projection follows approved disposition. |

### Browser tests

| ID | Functionality | Preconditions | Scenario | Expected result |
| --- | --- | --- | --- | --- |
| M05-B01 | Link and browse | Mocked permitted provider and manager | Keyboard-select installation/repo, link, navigate tabs at narrow and wide layouts | Focus, feedback, progress and repository routes work. |
| M05-B02 | Safe rendering | Untrusted filename, code, commit and PR fixtures | View all affected components | Content displayed as inert text, no execution or remote request. |
| M05-B03 | Scope isolation | In-flight delayed request in old project | Switch workspace/project or logout | No stale response repopulates UI or flashes prior private data. |
| M05-B04 | Empty/error/stale/revoked | Provider/worker fixtures for each state | Open detail, poll, throttle, then revoke | Accessible distinct states, bounded refresh and private content cleared. |

### Real GitHub App integration tests

| ID | Functionality | Preconditions | Scenario | Expected result |
| --- | --- | --- | --- | --- |
| M05-G01 | App setup and authorization | Conditional Q06 and isolated App with approved test credentials | Install on allowed account, authorize exact actor and link selected repo | Verify actual setup/OAuth query behavior, permissions, callback binding and successful scoped reads. |
| M05-G02 | Lifecycle and redelivery | Conditional isolated App and public HTTPS test webhook | Test ping, push, PR changes, revoke selection and redeliver | Verified headers/events, durable receipts, stable outcomes and access denial. |
| M05-G03 | Credential lifecycle | Conditional isolated test installation and operator access | Rotate test key/secret, expire token and revoke install | Valid replacements work, old credentials fail as expected and no cross-scope reuse. |

Real GitHub tests are blocked until approved isolated credentials and registration are available. No live App settings or test credentials were verified for this revision.

### Cross-module integration tests

| ID | Functionality | Preconditions | Scenario | Expected result |
| --- | --- | --- | --- | --- |
| M05-I01 | Membership revocation | Module 02/03 current grants and linked private repo | Remove workspace grant or project assignment during read | Current requests denied immediately after commit; safe history preserved and stale response discarded. |
| M05-I02 | Verified contribution attribution | Conditional Module 01 verified mapping | Import linked, unknown and forged email/username authors | Only a verified stable account mapping produces permitted local attribution. |
| M05-I03 | Review-event handoff | Conditional approved Module 06 persistence and event subscription | Deliver signed review twice and inject consumer failure | Stable scoped PR and review identity, retry until durable ack, consistent terminal outcome. |
| M05-I04 | Analytics freshness | Conditional Module 08 source contract | Query partial, stale, unavailable, revoked and verified-empty facts | Source coverage affects display; unavailable is not counted as verified zero. |
| M05-I05 | Archive/security cleanup | Approved archive disposition and Module 03 gate | Archive mid-import, then revoke installation | Ordinary project mutations blocked; applicable signed cleanup remains durable. |

## Eight-phase implementation roadmap

All phases are proposed and require the module's applicable approvals. Phases 1–6 can be implemented independently of Modules 06/08 with explicitly gated handoffs. Approved test doubles suffice for local slices. Real provider behavior and enablement require Phase 8 evidence.

| Phase | Prerequisites and dependencies | Development tasks and deliverables | Exit evidence | External GitHub setup |
| --- | --- | --- | --- | --- |
| 1. Schema, config and Modules 01–03 | Project Phase 3 approval, Q03–Q07 affected baseline, migrations through 005 | Add approved schema and grants, startup validation and scoped guard composition. | Fresh/upgrade, grants, scoped FK and guard evidence (D06, S08). | Decide App ownership, secret references and integration environments. Synthetic config for local checks. |
| 2. App authentication and connection | Phase 1, Q06 actor/organization proof and state contract | Implement App/user proof and tenant token adapter, local installation binding and fixed callbacks. | U01–U02, A01–A03, D10, S01–S04 with mocked provider. | Register isolated App, setup and authorization URLs, scoped keys and approved account list. |
| 3. Discovery, linking and browsing | Phase 2, Q03 DTOs, Q04 permissions and Q06 selection/limits | Wire discovery, atomic link, detail, file and branch browsing and repository UI. | D01–D04, A04–A08, S03/S06 and B01 records. | Enable approved read permissions, install on selected test repo. |
| 4. Initial sync and metadata | Phase 3 plus approved Q05/Q06 import coverage and fences | Implement paged commit/PR import, stable projections and durable checkpoints. | D05/D07/D08 and C02/C06/C07. | Seed representative branches, history and open/closed/merged PRs in isolated repo. |
| 5. Webhook registration and worker | Phase 4, Q06 event matrix and Q07 secret/size limits | Verify raw signature, register, claim and process work, maintain access gates. | W01–W09, C01/C03. | Configure signed HTTPS webhook and approved explicit subscriptions; verify lifecycle defaults and ping. |
| 6. Retries, ordering, limits and frontend state | Phases 4–5 and approved operational budgets | Add bounded retry, stale arbitration, rate-limit handling and frontend freshness/recovery. | A09/A10, C04–C09 and B02–B04. | Use controlled fixtures for limits; verify configured headers without stressing GitHub. |
| 7. Handoffs, archive and revocation | Approved Q04–Q08, Modules 01–03; Modules 06/08 for respective integrations | Enforce archive and revocation paths, compose PR, review and contribution interfaces. | I01/I05 independent of downstream; I02–I04 conditional on owning contracts. | Validate repository removal and restored access, opt in to review events only after consumer approval. |
| 8. Release verification | All affected decisions, test environment and Q09 evidence owner | Run concurrent, security, browser, restore and real App acceptance; verify rollout/recovery. | G01–G03, role matrix, ASVS evidence, scans, query plans and approved load, migration, backup/restore and staging smoke results. | Approved test-only credentials, HTTPS callbacks and webhook, test account and repos. Isolated and production App settings reviewed separately. |

## External GitHub App configuration and release evidence

- Record the App owner and operational access, registration visibility, allowed personal and organization targets, selected repositories and approved provider-user authorization mode. Require organization approval or vetted provisioning under Q06. Use official App settings and environment-specific test installations. [Register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app)
- Register the HTTPS setup and user authorization callback path at /api/v1/github/callback using explicit stage configuration, and active webhook /api/v1/github/webhooks. Validate GitHub redirect and update settings, pinned API version, subscribed events, webhook signature and callback correlation in staging. Store environment-specific App key, optional OAuth client secret and random webhook secret through the approved secret loader. [REST API versions](https://docs.github.com/en/rest/about-the-rest-api/api-versions)
- Approve staging delivery monitoring, redelivery handling and secret rotation, access denial, terminal failure alerting and restore procedures. Confirm permitted GitHub endpoints, payload sizes, logs and operator access using the evidence cases above. Periodic missed-event reconciliation and the retry dashboard retain advanced classification.

## Decisions and readiness

| Decision | Required before affected implementation |
| --- | --- |
| Q01 | Preserve the release classification question for durable user identity linking. Proof-only user authorization and identity/credential storage require separate approval. |
| Q03 | Confirm all additional routes, request/response shapes, cursor behavior, status/error codes, scope transport, GET initiation source check and callback response behavior. Keep PDF paths intact. |
| Q04 | Approve workspace connector/admin versus project lead privileges, browsing provider-user requirement, historical visibility and role/archival/revocation behavior. |
| Q05 | Approve aligned FKs, callback persistence seam, sharing/relink/unlink and tombstone policy, scheduling and fencing columns, archive dispositions, retention and migration constraints. |
| Q06 | Approve App owner and target authority, setup/callback correlation, actor/user authorization and durable credential dependencies, repository selection and sharing, permissions/events, import limits and freshness, access gate recovery, review capability and durable handoff. |
| Q07 | Approve service and retry budgets, payload bounds/retention, expiry, concurrency/deployment mode, key rotation, auditing, restore readiness and SLOs. |
| Q08 | Resolve contribution time/identity coverage, historical eligibility, unavailable projections and source freshness across Modules 01/06/08. |
| Q09 | Approve browser and accessibility matrix, GitHub test ownership, ASVS and load/recovery evidence before release. |
| Q10 | Confirm source/deployment target and operational ownership as needed for approved GitHub registration and staging. |

The owner approved Phase 3 and the standalone Module 05 MVP on 2026-12-11. The approved GitHub connection policy covers personal installations with selected repositories and proof-only OAuth. Review and analytics handoffs remain gated on their owning contracts. The routes and operational setup are documented in OpenAPI and the operations guide. Live provider acceptance requires an isolated GitHub App and production release requires separate staging and recovery evidence. [Recorded approvals](../ASSUMPTIONS_AND_QUESTIONS.md) · [OpenAPI](../openapi.yaml) · [Module 05 operations](../MODULE_05_OPERATIONS.md)
