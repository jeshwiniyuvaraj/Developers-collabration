# Assumptions and questions

Use the [architecture PDF](../Codesync%20sys%20arch.pdf) for product scope. Treat each open item as a decision for the owner. Block the affected implementation until the decision is recorded. The overall Phase 4 start also requires explicit Phase 3 approval.

## Confirmed directives and proposals

- The owner requires TypeScript for both apps. The PDF's JavaScript filenames and shell examples will be adapted to TypeScript and reviewed package scripts in Phase 4.
- The PDF scopes the MVP to nine modules. UI references inform layout. The text defines feature scope. Underlying security and accessibility controls apply to every shipped flow.
- Proposed engineering choices for approval include the release lines in [the architecture](../ARCHITECTURE.md), the same-origin deployment with one initial backend instance described in the PDF, and OWASP ASVS 5.0.0 Level 2 as a release verification target. PostgreSQL provider availability is still open.

## Open decisions

### Module 01 owner approvals

- On 2026-12-09, the owner approved Phase 3 for the Module 01 foundation and the Module 01 portions of Q03, Q04 and Q07 in the implementation conversation. The approved contracts include the uniform registration receipt, resend verification, reset confirmation, password change, current account/session summary, allowlisted profile editing, and the documented session and CSRF behavior.
- The owner approved concealing peer profiles and making project, contribution and activity data unavailable until their owning modules are implemented. Live socket revocation is deferred to Module 07. Module 01 revokes sessions in PostgreSQL.
- The owner approved the editable GitHub profile URL. Verified identity linking and the associated credential, callback, view and disconnect contracts are deferred to Module 05 integration under Q01/Q06. The approval applies only to Module 01.

| ID | Source | Owner decision needed |
| --- | --- | --- |
| Q01 | pp. 5–6, 13–14, 19–20, 42, 49 | Confirm whether GitHub account linking and chat presence, typing and basic search are core. They appear in FR-01 or FR-08 and also under advanced delivery. Confirm basic versus full-text search. Session/CSRF tests and a keyboard Kanban move remain baseline security/accessibility verification. |
| Q02 | pp. 9–10, 20, 38, 40 | Approve full workspace member role/removal paths and the chat history route. The PDF prints `PATCH /workspaces/:id/me`, `DELETE /workspaces/:id/m` and an incomplete chat history GET. Define contracts for invitation issuance, workspace/team browse and management, DM creation, message send/search and Socket.IO events/acknowledgements. |
| Q03 | pp. 7–8, 11–14, 15–18, 21–22, 37–40 | Approve contracts for profile settings/project/contribution views, milestone creation/listing, repository listing/branches/commits, task detail and review queue, and how review metrics are exposed. Confirm DTO fields, filter semantics, stable cursor ordering, and resource concealment policy. |
| Q04 | pp. 6–22, 28–30, 44 | Confirm the full action/resource matrix. Resolve owner versus admin inheritance, admin project access without project membership, who may invite or grant each role, lead and reviewer overlap, peer profile visibility, DM boundaries, and effects of project archive and membership removal on history and live delivery. |
| Q05 | pp. 9–16, 19–20, 28, 32–36 | Approve lifecycle and integrity rules. Confirm invitation expiry/reissue and role changes, supported transitions and reopen behavior, sprint overlap, past deadlines, task/message deletion visibility, DM uniqueness, record retention and cross-scope foreign-key design. |
| Q06 | pp. 13–18, 23, 28, 44, 48 | Confirm GitHub App ownership, organization/install authorization and repository sharing across workspaces, minimum permission/event matrix, identity linking and token refresh/revocation, webhook retry/dead-letter limits, and handling of unknown outcomes for review writes. |
| Q07 | pp. 5, 9, 24, 43–44, 48 | Confirm session idle/absolute timeouts, email verification/reset/invite expiry, allowed origins, endpoint rate limits, SMTP and hosting providers, operational owners, audit/payload retention, and recovery time and recovery point objectives. |
| Q08 | pp. 21–22, 36, 42 | Confirm eligible open statuses, date/filter defaults, historical treatment of deleted tasks, and how partial GitHub identity coverage should be surfaced. The PDF defines the core project-progress and team workload formulas. |
| Q09 | pp. 25–26, 43, 47–49 | Approve supported browsers/viewports, accessibility verification scope, performance fixture and measurement environment, and release evidence owners. Confirm the proposed ASVS Level 2 target and staged rollout requirements. |
| Q10 | pp. 23–24, 41, 48 | Approve the source repository/remote and deployment target. This working directory was supplied with the PDF and no root `.git` directory. Confirm the runtime/database compatibility choice with the target host during foundation. |

When an item is resolved, record the approved behavior, date and source here and update affected architecture, security, API and tests.
