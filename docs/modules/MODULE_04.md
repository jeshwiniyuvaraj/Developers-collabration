# Module 04 — Tasks, Kanban & Sprints

[Module overview](MODULE_OVERVIEW.md) · [Architecture PDF](../../Codesync%20sys%20arch.pdf#page=15), pp. 15–16, 26, 28, 34, 36–37, 39, 42, 47 and 49 · FR-06

## Purpose and boundary

Module 04 owns project tasks, Kanban ordering, sprint lifecycle and task transition records. Module 01 supplies verified identity and sessions. Module 02 owns current workspace membership and roles. Module 03 owns project visibility, grants, archives and write eligibility. Module 08 owns canonical project progress and reporting. Use the existing React/TypeScript SPA, Express/TypeScript modular monolith, REST and PostgreSQL. [Architecture](../../ARCHITECTURE.md) · [Project structure](../../PROJECT_STRUCTURE.md)

| Classification | Scope |
| --- | --- |
| FR-06 MVP | Create, view, assign, edit and delete task work under the approved policy. Search and filter tasks, manage backlog and sprint membership, move cards, check versions, record completion, show sprint progress and close a sprint atomically. |
| Existing approved contracts | Verified sessions, current workspace/project authorization, scope concealment, project archive write protection, the Module 03 transaction guard and its pre-removal cleanup hook. |
| Approved Module 04 baseline | The Module 04 wire fields, values, permissions, validation, lifecycle, storage and edge cases below. The shared OpenAPI defines the implemented routes and migration 005 adds the task, sprint and transition schema. |
| Advanced delivery | Keyboard-driven drag-and-drop and sprint burndown (PDF pp. 16, 49). A basic keyboard move action is part of MVP accessibility (p. 26). |
| Outside FR-06 scope | Subtasks, attachments, time tracking, labels, milestone links, task restoration, sprint deletion/restoration and additional task states. |

The [decision log](../ASSUMPTIONS_AND_QUESTIONS.md) records approval. The [shared OpenAPI](../openapi.yaml) is the source for implemented HTTP conventions. The [architecture PDF](../../Codesync%20sys%20arch.pdf#page=37) illustrates a task created in Todo, a move to Done with `version: 1` and a 409 for a stale version. The proposed contract preserves these behaviors with lowercase wire values and the transition rules below.

## Task management and lifecycle

1. **Create.** A task manager selects an authorized Active project and submits a title plus optional description, assignee, priority, due date and initial status. The server supplies ID, stable creator from the verified principal, timestamps and version 1. Default to Backlog at the tail of the corresponding unscheduled column. Explicit Todo starts at the tail of the unscheduled Todo column, as illustrated on PDF p. 37. Sprint placement is a subsequent move. Priority defaults to Medium. Missing description, assignee and due date default to null. Duplicate titles are permitted. UUID is the task identity.
2. **View.** Open project-scoped task lists, a board in one sprint or unscheduled scope, or a single task. List and detail reads include non-deleted rows only and use current project visibility. Authorized readers can still view retained tasks in Closed sprints and Archived projects. Filters and cursor paging apply after permission and deletion predicates.
3. **Edit and assign.** Allowlist each field and authorize every requested change. Task managers can assign, reassign and clear assignment with `null`. An assignee must be a verified current project assignee with current same-workspace membership. Workspace Owner/Admin authority alone does not qualify the target without a project assignment. Omitted fields retain their value. The actor cannot change task project, creator, timestamps, raw position or a version directly, and a task assignee gains no project or workspace role.
4. **Move.** Use the versioned PATCH to change status, order or sprint scope. A change of sprint preserves task status unless the request includes a permitted status transition. Membership (`sprint_id`) and workflow status (`status`) are independent. The unscheduled backlog is `sprint_id = null` and can include tasks in any status. The Backlog column can appear in a sprint. Transfers can originate from or arrive in Planned or Active sprints and can move directly between eligible sprints. Closure has its own rule for unfinished tasks.
5. **Delete.** With confirmation and the current version, a task manager soft-deletes a live task in an Active project outside a Closed sprint. Atomically set `deleted_at`, clear active assignment and position, update `updated_at` and advance the version. Retain scope, creator, status and existing events. The task leaves boards, ordinary API reads and current progress. Repeat delete returns the same 404 as absent/concealed tasks. An authorized client handling an uncertain outcome should refetch and reconcile the task's absence.

### Proposed status transitions (Q05)

| From / to | `backlog` · Backlog | `todo` · Todo | `in_progress` · In Progress | `done` · Done |
| --- | --- | --- | --- | --- |
| `backlog` | Same | Yes | Denied | Denied |
| `todo` | Yes | Same | Yes | Yes, PDF p. 37 example |
| `in_progress` | Denied | Yes | Same | Yes |
| `done` | Denied | Denied | Yes, reopen | Same |

These are exact proposed PostgreSQL and API values. The column labels preserve the PDF's four states. “Same” permits other authorized changes or a no-op. Ordinary moves use the table, including the single forward skip from Todo to Done. Closure is a system-coordinated exception which sends all unfinished tasks to the unscheduled Backlog column and sets their status to `backlog`. Each transition into Done records a completion occurrence. Done → In Progress records reopening, and later entry into Done creates a new occurrence. Ordering within the same status and sprint transfers with unchanged status do not generate transition rows. Deleted tasks cannot transition. Closed sprint tasks and archived project work allow only the narrowly scoped membership cleanup described below.

## Role-based access control

Every cell requires a verified Module 01 session and current workspace membership. Use Module 03's effective access resolution. An Owner or Admin can manage Module 04 work in a visible same-workspace project without a project assignment under the proposal. For Workspace Members, the lead grant must apply to the target project. “Assigned Project Member” means a project member currently assigned to the specific task. “Other Project Member” is a member of this project who is not that task's assignee. “Unassigned Workspace Member” has no assignment in the project. A lead grant elsewhere gives no access here.

**Proposed Q04 matrix.** Y means allowed subject to lifecycle and field constraints. Own means allowed only while the actor is the current assignee. — means denied.

| Action | Workspace Owner | Workspace Admin | Project Lead | Assigned Project Member | Other Project Member | Unassigned Workspace Member |
| --- | --- | --- | --- | --- | --- | --- |
| Create tasks | Y | Y | Y | — | — | — |
| List/view task or board | Y | Y | Y | Y | Y | — |
| Edit task title/description | Y | Y | Y | Own | — | — |
| Assign, reassign or remove assignee | Y | Y | Y | — | — | — |
| Set priority or due date | Y | Y | Y | — | — | — |
| Change task status | Y | Y | Y | Own | — | — |
| Reorder in current column | Y | Y | Y | Own | — | — |
| Change sprint membership | Y | Y | Y | — | — | — |
| Soft-delete task | Y | Y | Y | — | — | — |
| Read a visible task's transition history | Y | Y | Y | Y | Y | — |
| List/view sprints and backlog | Y | Y | Y | Y | Y | — |
| Create/edit sprints | Y | Y | Y | — | — | — |
| Activate/close sprints | Y | Y | Y | — | — | — |
| View sprint progress | Y | Y | Y | Y | Y | — |

The service evaluates the current assignee and every submitted property under lock. A PATCH with a forbidden property fails in full, including same-value submissions. Members cannot self-assign, transfer their task to another sprint or modify another user's task. On a visible Active project, a disallowed action yields 403. An absent, deleted or concealed object yields an indistinguishable 404. Apply concealment also to foreign sprint, member and task references without reflecting their IDs. Archived projects are read-only to currently authorized readers. Closed sprints are read-only under the same visibility policy. Use scoped audit for the security cleanup exception. [Module 01](MODULE_01.md) · [Module 02](MODULE_02.md) · [Module 03](MODULE_03.md)

## Kanban ordering and concurrency

### Proposed ordering (Q03/Q05)

- **Canonical scope.** One sequence per project, sprint-or-unscheduled scope and status, excluding soft-deleted rows. Canonical order is `(position ASC, id ASC)`. Store a sparse positive `bigint` rank capped at `9007199254740991` and use exact integer arithmetic. Keep rank internal. The project lock serializes all writers to shared ordering, including task create, transfer, close and delete.
- **Move intent.** A task `placement` is `{ kind: "first" }`, `{ kind: "last" }`, or `{ kind: "between", before_id, after_id }`. In `between`, `before_id` is the immediate predecessor and `after_id` is the immediate successor. All anchors must differ from each other and the moving task. Validate anchors in the exact current destination sequence after excluding the moving task. Outside-project, missing or deleted anchors receive a concealed task 404. Visible anchors that are in a different column or no longer adjacent receive 409 `TASK_ORDER_CONFLICT`. The server resolves true first/last under lock even if the column is empty. Status or scope changes without placement append to the destination. A same-column PATCH without placement keeps existing order.
- **Allocation.** Start an empty sequence at rank 1024. Use a stride of 1024 at the tail when room is available, and otherwise use the floored integer midpoint between neighbors or between the boundary and its neighbor. Use 0 and one past the maximum as the open range bounds. If the midpoint cannot fit strictly between the bounds, repack the final destination sequence, including the intended insertion. For `n` cards, assign rank `i × floor((maximum + 1) / (n + 1))` for one-based indices `i`. Require a positive stride. Preserve each untouched task's relative order. Treat a position constraint collision under the guard as an invariant failure and roll back. Validate rank space, bounds and any configured transaction limits before committing. Measure large rebalances and closure workloads against project lock time.
- **Persistence.** Enforce uniqueness for live ranks in each scope with the deferrable constraint below. Defer it for repacking and check final values before commit. A logical reorder changes the moved row's version and timestamp once. Repacking that only changes internal rank leaves untouched tasks' versions and user-facing timestamps intact and emits no events. A move that produces the existing sequence and changes no other approved field is a no-op.
- **Partial and filtered views.** Relative placement uses only neighbors known to be consecutive in a fully loaded, unfiltered destination column. An exact status filter that identifies a single canonical column is compatible with this rule. On any partial or content-filtered column, disable relative drop and offer explicit first/last actions for the full destination. Hidden cards still belong to the canonical sequence. A stale fully loaded client can still receive a conflict when anchors cease to be adjacent.
- **Simultaneous changes.** Two requests for different cards can both succeed in commit order if each current intent remains valid. Competing moves using a changed gap yield a conflict even if the moved card's version is unchanged. An explicit first/last intent always targets the corresponding end of the committed sequence as seen under its lock. Competing writes to the same task require a fresh task version.

### Proposed task and sprint version contract (Q03/Q05)

Use one transaction client at `READ COMMITTED`. Call Module 03's `requireWriteEligibility`, which locks workspace then project, rechecks the verified session and current access and enforces the Active project guard. Hints resolved before locking convey no authority. For item writes, re-read the child from its actual parent after locking. Within the project, lock implicated sprint rows in ascending UUID order before locking task rows in ascending UUID order. Use this child order in closure and any future batch. A scoped pre-removal cleanup callback already holds the workspace/project locks and only touches assignment fields in task rows, so it locks those task rows in UUID order. All versioned task writes recheck action, assignment, source and destination lifecycle, version and any order intent under the same guard. Readers apply current visibility and use one consistent authorized snapshot for composite results. [Module 03 lock protocol](MODULE_03.md#archive-transactions-and-concurrency)

- New tasks start at version 1 (PDF p. 37). Every task PATCH and DELETE requires the expected `version`. PATCH carries it in JSON. Bodyless DELETE carries it as a required query parameter. Use a scoped update predicate on the row ID, project, expected version and live state after locking. A version mismatch returns 409 `TASK_VERSION_CONFLICT`. Never merge a stale patch automatically, even if submitted values now match. Logical task changes advance the version once, including combined field/status/order changes and deletion.
- A fresh same-value PATCH returns the current row without a version/timestamp bump or event. Compare normalized values and the resolved order. Retrying a previously committed task PATCH with its old version yields 409. The client refreshes authoritative state and offers explicit retry with a fresh version/anchors if the intended change is still needed. Create requests have no version or replay key. After an uncertain create outcome, refresh the list before choosing to submit again.
- Closure and revocation cleanup are authorized server-side writes. Lock impacted tasks and advance each changed task from its current version once. A concurrent client PATCH/DELETE carrying the old version cannot override either. Sprint PATCH and close use a separate positive sprint `version` in JSON. A sprint starts at 1. Meaningful metadata or lifecycle updates advance it once. Task membership does not advance sprint version. Progress is computed under a consistent read snapshot.
- Return the shared error DTO, e.g. `{"success":false,"error":{"code":"TASK_VERSION_CONFLICT","message":"This task changed. Refresh and try again."}}`. Keep current values, version, neighboring IDs, raw SQL and constraint details out of errors. The client gets fresh data through authorized GETs. Use `SPRINT_VERSION_CONFLICT` for stale sprint versions and `TASK_ORDER_CONFLICT` for stale placement.
- Hold locks only for local synchronous work. Keep transactions short and use configured statement/lock timeouts. Roll back on any failed check or write. Retry an entire safe transaction only after a known rollback and a recognized transient failure under a bounded retry policy. Treat an uncertain commit as a refetch case. Shared 503 handling applies to temporary database failures.

## Sprint management

| Current status | Proposed actions (Q05) |
| --- | --- |
| `planned` · Planned | Initial state. Edit name and required dates. Activate using sprint PATCH. Accept authorized task membership changes. Direct close denied. |
| `active` · Active | Edit name, start and end dates subject to date validation. Accept authorized task membership changes. Close using the dedicated action. Transition back to Planned denied. |
| `closed` · Closed | Read retained work and closure progress. Metadata edits, activation, reopening and ordinary task insertion/removal/edits/deletion denied. Authorized close replay uses the rules below. |

Require valid calendar dates and `start_date <= end_date`. Propose allowing past, present and future dates and overlaps among sprint calendars. Authorize activation explicitly regardless of calendar date. Limit each project to one Active sprint at a time, with a project-lock check and partial unique index. When another activation wins, return 409 `ACTIVE_SPRINT_EXISTS`. Closure frees the Active slot only on commit. Duplicate names are allowed and distinguished by dates/UUID. Dates never auto-activate or close a sprint or constrain task due dates. The task PATCH supports assignment to or removal from a sprint. The task collection supplies either the sprint board or unscheduled backlog. Project archive preserves sprint status and blocks edits, task transfers, activation and closure.

### Atomic close (proposed Q05)

1. Resolve the verified actor and sprint's real project/workspace. Start one transaction, acquire workspace then project locks with Module 03's guard, and revalidate current scope, management permission and project write eligibility.
2. Lock the scoped sprint and validate expected version and lifecycle. An Active sprint can close. A Planned sprint returns `SPRINT_STATUS_CONFLICT`. An authorized replay on a still-Active project may return the committed Closed DTO when the supplied version equals the Closed version or is exactly one less. Other versions return `SPRINT_VERSION_CONFLICT`. A replay changes no rows or events. Archive takes precedence over an otherwise authorized replay.
3. Under the project lock, lock affected tasks in ascending UUID order. Include non-deleted sprint tasks needed for closure and the destination Backlog rows if ranking updates touch them. Count pre-transfer eligible and Done tasks from the same locked scope. Unfinished tasks are live sprint members whose status differs from `done`. Order the transfer batch by canonical status order then position and UUID.
4. Append unfinished tasks to the canonical unscheduled Backlog column, preserving batch order and rebalancing once if needed. Set `sprint_id = null` and `status = "backlog"`, update timestamps, and increment each transferred task's version once. Record a transition with the close actor for each actual status change. An already-Backlog task still advances its version on transfer and generates no status event. Keep Done tasks in the sprint with their existing state and history. Leave deleted tasks out of counts and transfers.
5. Store the pre-transfer completed and eligible counts and server-generated `closed_at`, set status Closed and advance the sprint version once. Commit tasks, ordering, events and sprint together, then return the committed sprint and progress. Use a common server operation timestamp for closure and generated events, bounded below by prior row timestamps where needed.

A completion committed before closure is counted and retained. If closure transfers the task first, a stale completion against its old version fails and the client refetches. If a task stays in the Closed sprint, ordinary writes fail the lifecycle guard. Concurrent activations, closures, membership moves and project archive serialize through the same project guard. If archive wins, closure cannot start its work. An error after task updates, event inserts or the sprint UPDATE rolls back the entire transaction. Run failure-injection tests at each boundary. Keep external calls outside the lock. If a full close exceeds safe transaction limits, fail and roll back rather than commit a partial transfer.

### Sprint progress

Module 04 owns operational sprint counts. Planned and Active sprint progress reads count live tasks currently in the sprint and the subset currently Done, from the same authorized snapshot. Closed progress uses the frozen pre-transfer counts and `closed_at`, so remaining Done cards do not imply 100% completion. For example, 3 Done among 5 eligible stays 3 of 5 after the remaining 2 are transferred. Return counts and `basis: "current" | "at_closure"` with `as_of`. Show “No eligible tasks” for a zero denominator. The sprint UI can present the counts directly. Module 08 continues to own reporting calculations. Burndown remains advanced.

## Task events and reporting integration

Record a status transition in the same transaction as the corresponding task update. The proposed immutable event carries `id`, `task_id`, `project_id`, `actor_id`, `old_status`, `new_status`, `created_at` and resulting `task_version`. Infer completion or reopening from the state pair. No separate event type is needed for MVP. Closure-generated transitions use the verified close actor and the same state-pair encoding. A create, deletion, assignment cleanup, same-value update, same-status reorder or same-status scope transfer leaves transition history unchanged. Security audit covers deletion, closure and revocation cleanup using redacted metadata. Event versions are unique per task. Stale rejection and same-value handling prevent duplicate effects on retry. A reopened task may legitimately enter Done more than once.

Use stable `users.id` for creator and actor identity. Removing a grant does not rewrite past events. Return actor IDs within the approved project scope. Any display label must come from an already authorized minimal identity projection, with an unavailable label when it cannot be shown. Expose no email or private peer profile data. The public history route is for live, visible tasks only, including retained Closed sprint and Archived project history. Retain events for deleted tasks internally pending approved Q05/Q07 retention and Q08 historical deletion treatment. Propose no automatic purge until those policies are approved. The runtime role cannot update or delete event rows.

| Consumer | Proposed scoped read and consistency |
| --- | --- |
| Module 08 current task facts | Receive verified principal and workspace/project scope. Reuse Module 03 visibility and a scoped, read-only projection of task ID, sprint, status, due date and current assignee, excluding deleted rows. Support a same-snapshot aggregation path so counts use all eligible rows independent of UI pagination. |
| Module 08 historical facts | Scope task events to an authorized project before paging/filtering. Read `new_status = 'done'` in UTC half-open `[from, to)` intervals. Supply task deletion eligibility information only to the approved reporting adapter, with Q08 deciding historical inclusion. Module 08 counts distinct tasks that entered Done in the period. The current task status can differ later. These transition facts do not reconstruct historical backlog membership or point-in-time progress. |
| Module 03 project overview | Consumes Module 08 canonical current progress. Numerator is current Done among all non-deleted eligible project tasks. Denominator is all such tasks, independent of board, sprint and date view. Zero eligible tasks gives available counts of zero and a null ratio shown as N/A. A positive denominator with zero Done shows 0%. If the task source is unintegrated or temporarily unavailable, return the established unavailable result. Authorization denials propagate. Authorized archived views show the current retained snapshot under the approved history policy. |

Keep integration at application composition. No new public analytics route or project-progress formula belongs to Module 04. Q08 owns treatment of deleted tasks in historical reports, eligible open states and exact reporting filters. The Module 01 profile activity section stays source-unavailable until its own scoped integration is approved. [Module 03 progress](MODULE_03.md#canonical-project-progress) · [Module 08](MODULE_08.md)

## REST API contracts

### Shared behavior for every route

All paths are relative to `/api/v1`. Every route requires the verified Module 01 cookie session, Module 02 current workspace membership and Module 03 visibility for the resolved project. Reads use the shared Origin and Fetch Metadata policy and have no CSRF token requirement. Every mutation, including bodyless DELETE, requires the exact configured `Origin` and valid `X-CSRF-Token`. Use `Cache-Control: no-store` and the shared error mapper. Collection GETs require `workspace_id` and `project_id` in query. Collection POSTs require both in JSON. Match the project to the submitted workspace. Item paths take a UUID `id` and resolve its actual parent inside current scope. They accept no client-supplied workspace/project override. On a mismatched or concealed parent return the same absence response as applicable to the item or collection.

Success responses use `{"success":true,"data":...}` except 204, which is empty. Failures use `{"success":false,"error":{"code":"...","message":"..."}}`. GETs accept no body. POST/PATCH accept only allowlisted JSON objects within the shared parser limit. DELETE uses no body. Only listed query/body keys are allowed. Duplicate scalar keys and empty semantic PATCH shapes are invalid. List endpoints are deterministic and cursor-paged unless specified otherwise. Single-resource operations never paginate. DTO field and action projections require Q03/Q04 approval.

| Endpoint and source | Permission and purpose | Request | Success | Scoped conflicts and restrictions |
| --- | --- | --- | --- | --- |
| GET `/tasks` · PDF pp. 16, 39 | Project readers. List, search or load board tasks. | Scope and task filters below, no version. | 200 `TaskPage`. | 404 `PROJECT_RESOURCE_NOT_FOUND`. Archived and Closed scope readable. A supplied sprint UUID must belong to this project or yield `SPRINT_NOT_FOUND`. Changed board cursor boundary yields 409 `TASK_ORDER_CONFLICT`. |
| POST `/tasks` · PDF pp. 16, 37, 39 | Task manager. Create initial unscheduled task. | Body `workspace_id`, `project_id`, `title`. Optional `description`, `assignee_id`, `priority`, `due_date`, `status` limited to `backlog` or `todo`. No query/version. | 201 `Task` with `Location: /api/v1/tasks/{id}` when the proposed detail route is approved. | 404 `PROJECT_RESOURCE_NOT_FOUND` or `ASSIGNEE_NOT_FOUND`. 409 `PROJECT_ARCHIVED`. Allocate initial rank under the guard. |
| GET `/tasks/:id` · proposed Q03 | Project readers. Fetch one visible task for detail, deep links and stale-version refresh. | UUID path, no query/version. | 200 `Task`. | 404 `TASK_NOT_FOUND` for absent, deleted or concealed. Archived/Closed reads permitted. |
| PATCH `/tasks/:id` · PDF pp. 16, 37, 39 | Task manager or current assignee for granted fields. Edit, assign, move or reorder atomically. | UUID path, no query. Body `version` and one or more of `title`, `description`, `assignee_id`, `priority`, `due_date`, `status`, `sprint_id`, `placement`. | 200 `Task` with authoritative version and action flags. Refetch affected columns after move. | 404 scoped task/anchor/sprint/assignee, 409 `PROJECT_ARCHIVED`, `SPRINT_CLOSED`, `TASK_STATUS_CONFLICT`, `TASK_ORDER_CONFLICT` or `TASK_VERSION_CONFLICT`. Guard both current and destination sprints. |
| DELETE `/tasks/:id` · PDF pp. 16, 39 | Task manager. Soft-delete. | UUID path and required integer query `version`. No body. | 204. | 404 `TASK_NOT_FOUND` including repeats, 409 `PROJECT_ARCHIVED`, `SPRINT_CLOSED` or `TASK_VERSION_CONFLICT`. |
| GET `/tasks/:id/events` · proposed Q03 | Project readers. Read bounded history for a visible task with current task authorization. | UUID path, optional `limit`/`cursor`, no body/version. | 200 `TaskEventPage`. | 404 `TASK_NOT_FOUND`, including deleted parent. Archived/Closed reads permitted. |
| GET `/sprints` · PDF pp. 16, 39 | Project readers. List scoped sprint summaries with progress. | Scope, optional `status` and `limit`/`cursor`, no version. | 200 `SprintPage`. | 404 `PROJECT_RESOURCE_NOT_FOUND`. Archived and Closed included when visible and allowed by the filter. |
| POST `/sprints` · PDF pp. 16, 39 | Sprint manager. Create Planned sprint. | Body `workspace_id`, `project_id`, `name`, `start_date`, `end_date`. No query/version. | 201 `Sprint` with `Location: /api/v1/sprints/{id}` when detail is approved. | 404 `PROJECT_RESOURCE_NOT_FOUND` or 409 `PROJECT_ARCHIVED`. Date range is validated and creation is serialized by the guard. |
| GET `/sprints/:id` · proposed Q03 | Project readers. Read sprint metadata and progress for a direct link and fresh version. | UUID path, no query/version. | 200 `Sprint`. Task cards come from GET `/tasks`. | 404 `SPRINT_NOT_FOUND`. Archived/Closed detail is readable. |
| PATCH `/sprints/:id` · PDF pp. 16, 39 | Sprint manager. Edit dates/name or activate. | UUID path, no query. Body `version` plus at least one permitted field `name`, `start_date`, `end_date`, `status` (only `active` when supplied). | 200 `Sprint`. A fresh `active` on an existing Active sprint is a no-op if nothing else changes. | 404 `SPRINT_NOT_FOUND`, 409 `PROJECT_ARCHIVED`, `SPRINT_CLOSED`, `SPRINT_VERSION_CONFLICT` or `ACTIVE_SPRINT_EXISTS`. Validate the merged date range and apply all changes atomically. |
| POST `/sprints/:id/close` · PDF pp. 16, 39 | Sprint manager. Close Active sprint and transfer unfinished work. | UUID path, no query. Body exactly `{ version }`. | 200 `Sprint` with frozen progress. | 404 `SPRINT_NOT_FOUND`, 409 `PROJECT_ARCHIVED`, `SPRINT_STATUS_CONFLICT` or `SPRINT_VERSION_CONFLICT`. Authorized replay uses atomic close rules. |

Task and sprint detail proposals support direct navigation and refresh after conflicts without scanning collections. The history proposal provides bounded public reads where the Q04 history permission applies. Module 08 still uses the internal source contract. Assignment, movement, activation and progress reuse the listed routes. Sprint/task deletion beyond the documented task soft delete has no route.

### Filters, paging and validation (proposed Q03/Q05)

| Field | Validation and semantics |
| --- | --- |
| Scope and reference IDs | Use the shared UUID parser and lowercase normalization. Malformed values give 400. Unknown or concealed referenced objects give a scoped 404. Filter UUIDs must resolve in the authorized project. |
| Task `title`, sprint `name` | Required on create. Trim outer whitespace, normalize NFC, reject control characters. Task title 2–150 and sprint name 2–100 Unicode code points. Duplicates permitted. |
| Task `description` | Optional and nullable plain text, maximum 3,000 code points. Normalize NFC and line endings to LF, trim outer whitespace and preserve interior line breaks/tabs. Reject other controls and normalize blank to null. |
| `status`, `priority` | Exact values from the task/sprint state sections. Priority wire/storage values are `low`, `medium`, `high` with labels Low, Medium, High. Proposed default `medium`. No aliases or case-folded values for enums. |
| Dates | Strict Gregorian `YYYY-MM-DD`, years 0001–9999, valid calendar day. Task `due_date` is optional, accepts past dates and accepts null to clear. A live unfinished task on an Active project is overdue if its due date precedes the server's UTC date. Archived views show the stored date as history. Sprint dates are required and non-null. Validate merged `start_date <= end_date` after locking a sprint. |
| Versions | Positive PostgreSQL `integer` from 1 through 2147483647. Require a JSON integer in PATCH/close and an unsigned decimal query value for DELETE. No client override of creation versions. Treat exhaustion as an invariant failure with rollback. |
| Task `view` and `sprint_id` | `view=list` default, or `view=board`. In list view, omitted `sprint_id` means all project scopes. The literal query `sprint_id=backlog` means unscheduled and a UUID means one sprint. Board view requires either the backlog selector or a sprint UUID. In PATCH, set `sprint_id` to JSON null to unschedule. |
| Task `status`, `priority`, `assignee_id` | Optional exact single values. Assignee filter accepts an eligible project member UUID or literal `unassigned` to find nulls. Eligibility is rechecked on each read. Body `assignee_id: null` removes assignment. |
| Task `due_from`, `due_to` | Optional inclusive date bounds, lower ≤ upper when both supplied. A range excludes null due dates. |
| Task `q` | Optional 0–100 Unicode code points after trim/NFC. Reject controls. Empty normalizes to absent. Match a case-insensitive literal substring in title only using Module 02's normalized key convention and bound, wildcard-escaped input. Combine all filters with AND. |
| `placement` | Exact tagged object shapes in the ordering section. Reject extra keys, duplicate or self anchors and invalid UUIDs. Use the locked canonical sequence for state-dependent checks. |
| Page controls | `limit` integer 1–100, default 25. `cursor` signed opaque and at most 2,048 characters. Bind to principal, collection, workspace, project, item where applicable, normalized filters and ordering. Reject tampered or mismatched cursors with 400. Reapply authorization before returning rows. |

Task list order is `created_at DESC, id DESC`. Board pages sort by workflow column ordinal from Backlog through Done, then `position ASC, id ASC`. A status filter selects one canonical column. Bind a board cursor to its last task's ordering tuple and reject a boundary that no longer matches that tuple or the live filtered scope with `TASK_ORDER_CONFLICT`. Pages are live reads and can drift when other rows change. Deduplicate by ID and refresh after writes or conflicts. Sprint pages use `start_date DESC, id DESC`. Event pages use `created_at DESC, id DESC`. All pages expose `next_cursor: null` at the end. For relative board actions, a fully loaded column starts from the first page and reaches its end with no content filters. Server-side anchor checks remain authoritative.

### Response DTOs (proposed Q03)

| DTO | Fields |
| --- | --- |
| `Task` | `id`, `workspace_id`, `project_id`, nullable `sprint_id` and `assignee_id`, `created_by`, `title`, nullable `description`, `status`, `priority`, nullable `due_date`, `version`, `created_at`, `updated_at`, and `actions`. Action booleans are `edit_details`, `assign`, `edit_schedule_priority`, `move_status`, `reorder`, `move_sprint`, `delete` and `view_events`. |
| `TaskPage` | `{ items: Task[], next_cursor, actions: { create_task } }`. Controls also respect the current view, for example task creation enters the unscheduled scope. |
| `Sprint` | `id`, `workspace_id`, `project_id`, `name`, `start_date`, `end_date`, `status`, `version`, `created_by`, `created_at`, `updated_at`, nullable `closed_at`, `progress` and `actions`. Progress has `completed_task_count`, `total_eligible_task_count`, `basis` and `as_of`. Action booleans are `edit`, `activate` and `close`. |
| `SprintPage` | `{ items: Sprint[], next_cursor, actions: { create_sprint } }`. |
| `TaskEvent` / `TaskEventPage` | Event fields from the reporting section. Page `{ items: TaskEvent[], next_cursor }`. |

Timestamps serialize as UTC ISO 8601 strings. Action flags are advisory for the current snapshot. A project-wide activation conflict or stale permission is still checked on write. Exclude rank, normalized search keys, deleted rows, private identity fields and raw database records from public DTOs.

### Error codes and transaction mapping

| HTTP | Code and usage |
| --- | --- |
| 400 | `VALIDATION_ERROR` for malformed paths, payload/query/filters, unexpected body, invalid placement shape or bad cursor. Includes invalid merged date bounds. |
| 401 | `AUTHENTICATION_REQUIRED` for missing, expired, revoked or unverified session. |
| 403 | `CSRF_REJECTED` for failed shared Origin/browser checks or mutation token. `PROJECT_ACTION_DENIED` for disallowed action or property on a visible Active project after policy checks. |
| 404 | `PROJECT_RESOURCE_NOT_FOUND` for concealed collection scope. `TASK_NOT_FOUND`/`SPRINT_NOT_FOUND` for absent or concealed item or referenced record of that type. `ASSIGNEE_NOT_FOUND` for a missing or ineligible target/filter. Keep messages uniform per resource type and omit IDs. |
| 409 | `PROJECT_ARCHIVED` via the shared guard for visible archived scope. `SPRINT_CLOSED` for ordinary mutation of a Closed sprint or its tasks. `TASK_STATUS_CONFLICT`/`SPRINT_STATUS_CONFLICT` for a disallowed transition, `ACTIVE_SPRINT_EXISTS` for activation collision, and version/order conflicts defined above. On a visible Active project, check action permissions before exposing child state, version or placement conflicts. |
| 429 | `RATE_LIMITED` with shared `Retry-After` behavior for throttled requests. |
| 503 / 500 | `SERVICE_UNAVAILABLE` for recognized transient database/time/lock failure. `INTERNAL_ERROR` for unexpected failures or invariant breakage. Use centralized redaction. |

For writes, use Module 03's concealment and archive guard before action-level checks, then resolve live scoped objects and requested permissions before disclosing state-specific conflicts. For task mutations, check source and destination sprint eligibility, then version, then status transition and placement. Translate the guard's concealed parent result to the appropriate task or sprint 404 on item routes. If the guard reports an already authorized Archived parent, recheck item presence under the held project lock before returning the archive conflict so a deleted task still receives its uniform 404. No external provider is required by these routes. [Backend rules](../BACKEND_RULES.md) · [Shared OpenAPI](../openapi.yaml)

## PostgreSQL schema proposal

Place all three tables in `codesync`. Use owner-generated UUIDs at the service boundary as in migration 004. In the following tables, fields are `NOT NULL` unless marked nullable. Unspecified defaults mean no default, except nullable fields default to null. All FKs are `ON DELETE RESTRICT ON UPDATE RESTRICT`. Immutable IDs and scope have no runtime update grant. Use `text` with named CHECK constraints for enums, following the current migration convention. [Database rules](../DATABASE_RULES.md) · [Project migration](../../database/migrations/004_projects.sql)

| `sprints` column(s) | Type, default and constraints |
| --- | --- |
| `id`, `project_id` | `uuid`. PK `id`, `project_id` FK to `projects(id)`, `UNIQUE (project_id, id)` for scoped references. |
| `name` | `text`. CHECK `char_length(name) BETWEEN 2 AND 100` and `name = btrim(name)`. No name uniqueness. |
| `start_date`, `end_date` | `date`. Both within `0001-01-01` through `9999-12-31` and `start_date <= end_date`. |
| `status`, `version` | `text DEFAULT 'planned'` with CHECK for `planned, active, closed`. `integer DEFAULT 1 CHECK (version >= 1)`. |
| `created_by` | `uuid`. Stable creator FK to `users(id)`. |
| `created_at`, `updated_at` | `timestamptz DEFAULT now()`. CHECK `updated_at >= created_at`. |
| `closed_at` | Nullable `timestamptz`. Required exactly when Closed and between creation and update timestamps. |
| `closed_completed_task_count`, `closed_total_eligible_task_count` | Nullable `integer`. Both required when Closed, both null otherwise. CHECK `0 <= closed_completed_task_count <= closed_total_eligible_task_count` with explicit null checks for the Closed case. |

No sprint soft-delete field. For one Active sprint, add a partial unique index `ON sprints (project_id) WHERE status = 'active'`. Catch only that named conflict as `ACTIVE_SPRINT_EXISTS`. Coherence of the close timestamp and frozen counts is row-local. Lifecycle eligibility is checked by the service inside the shared transaction.

| `tasks` column(s) | Type, default and constraints |
| --- | --- |
| `id`, `project_id` | `uuid`. PK `id`, `project_id` FK to `projects(id)`, `UNIQUE (project_id, id)` for scoped event FK. |
| `sprint_id` | Nullable `uuid`. Composite FK `(project_id, sprint_id) → sprints(project_id, id)`. A null sprint denotes unscheduled scope. |
| `assignee_id` | Nullable `uuid`. Composite FK `(project_id, assignee_id) → project_members(project_id, user_id)`. Under the guard, use Module 03 `isCurrentAssignee` to recheck the verified project/workspace membership, including on reassignment. |
| `created_by` | `uuid`. Stable creator FK to `users(id)`. |
| `title`, `title_key` | `text`. CHECK title length 2–150 and `title = btrim(title)`. Store the Module 02 normalized search key with each title write, including creation. No title uniqueness. |
| `description` | Nullable `text`. CHECK length 1–3,000 when present. |
| `status`, `priority` | `text DEFAULT 'backlog'` with CHECK for `backlog, todo, in_progress, done`. `text DEFAULT 'medium'` with CHECK for `low, medium, high`. |
| `due_date` | Nullable `date`. When present, within `0001-01-01` through `9999-12-31`. |
| `order_scope`, `position` | Generated stored `text` scope key `COALESCE(sprint_id::text, 'backlog')`. Nullable `bigint` rank. Require non-null rank between 1 and 9007199254740991 on live rows and a null rank on deleted rows. Define `UNIQUE (project_id, order_scope, status, position) DEFERRABLE INITIALLY IMMEDIATE`. Standard null-distinct uniqueness keeps multiple deleted rows legal. |
| `version` | `integer DEFAULT 1 CHECK (version >= 1)`. Version monotonicity and stale checks are service invariants on the scoped update predicate. |
| `created_at`, `updated_at`, `deleted_at` | First two `timestamptz DEFAULT now()`. `deleted_at` nullable `timestamptz`. CHECK `updated_at >= created_at`. When deleted, require `created_at <= deleted_at AND deleted_at <= updated_at` and `assignee_id IS NULL`. |

The referenced `project_members` key already exists. Its composite constraints bind grants to an existing workspace membership in the same project workspace. `MATCH SIMPLE` permits nullable sprint and assignee components. Derive task workspace through `projects(workspace_id, id)` and apply both scope keys at the authorization/query boundary. Database CHECK constraints enforce lengths and row-local integrity. Express owns Unicode normalization, controls, calendar parsing and transition checks. The service owns verified-account checks, project and sprint lifecycle restrictions, and canonical rank allocation under lock.

| `task_events` column(s) | Type, default and constraints |
| --- | --- |
| `id`, `project_id`, `task_id` | `uuid`. PK `id`. Composite FK `(project_id, task_id) → tasks(project_id, id)`. Workspace derives through the project. |
| `actor_id` | `uuid`. Stable actor FK to `users(id)`. No live membership FK. |
| `old_status`, `new_status` | `text`. Each has the task status CHECK. CHECK `old_status <> new_status`. |
| `task_version` | `integer CHECK (task_version >= 2)`. `UNIQUE (task_id, task_version)`. Store the version produced by this specific state transition, independent of later updates. |
| `created_at` | `timestamptz DEFAULT now()`. Event timestamp is server-generated. No update/delete timestamps because transition rows are append-only. |

### Indexes and query shape

| Query | Proposed index and predicate |
| --- | --- |
| Project task listing | `tasks (project_id, created_at DESC, id DESC) WHERE deleted_at IS NULL`. |
| Canonical column ordering | Reuse the unique rank constraint index for equality on project, generated scope and status plus rank range/ordering. Split board reads into fixed column ordinals or sort the authorized page by the specified tuple. Check the board continuation plan with representative data. |
| Sprint lookup / current sprint tasks | Sprint PK and scoped unique key. `tasks (project_id, sprint_id, status, id) WHERE deleted_at IS NULL` for closure, sprint lists and progress counts. `sprints (project_id, start_date DESC, id DESC)` for paging. |
| Assignee lookup and cleanup | `tasks (project_id, assignee_id, created_at DESC, id DESC) WHERE deleted_at IS NULL`. Retain support for the unassigned filter. |
| Status and priority filters | For independently frequent filters, `tasks (project_id, status, created_at DESC, id DESC)` and `tasks (project_id, priority, created_at DESC, id DESC)`, both partial on live rows. Use actual plans to confirm before adding either index. |
| Due-date range | `tasks (project_id, due_date, id) WHERE deleted_at IS NULL AND due_date IS NOT NULL`. Measure range selectivity and the cost of sorting by the list cursor order. |
| Task history | `task_events (project_id, task_id, created_at DESC, id DESC)`. |
| Completion interval | `task_events (project_id, created_at, task_id) WHERE new_status = 'done'`. Supports a scoped time range and distinct-task aggregation. |

Start title substring search with the scoped live-task predicates and a bound literal pattern. Benchmark realistic project sizes before adding a separately approved text-search extension or index. Use explicit projections, bounded cursor results, parameterized values and fixed ordering expressions. Avoid per-sprint queries on list reads by aggregating the authorized page's sprint IDs within the same snapshot. Review indexes for FK maintenance if an approved hard-retention path is added later.

### Membership cleanup and migration safety

- Compose a Module 04 dependency cleanup callback into the existing Module 03 `ProjectIntegrations.cleanup` hook. Module 03 calls it on its existing transaction client before deleting the project grant. On workspace exit, Module 02 holds the workspace lock and Module 03 acquires affected project locks in UUID order first. Clear each live assignment to the removed user, including Done work and work under Closed sprints or Archived projects, after locking the rows. Update only `assignee_id`, `version` and `updated_at`. Soft deletion already clears assignment. Preserve stable creators, past events and closure counts. Carry the revocation actor only to the approved security audit. A later rejoin does not restore assignments.
- Keep the restrictive FK. If any needed cleanup fails, roll back the entire grant removal/exit and preserve the existing dependency error behavior for restrictive references, including `PROJECT_MEMBERSHIP_DEPENDENCY` or `MEMBERSHIP_DEPENDENCY` per entry point. Retain the approved last-lead rules. A concurrent new assignment either commits before removal and is cleared, or runs after removal and fails current-eligibility validation. A concurrent stale task editor cannot restore the assignment because the cleanup advances its version.
- Once approved, add the next ordered SQL migration under `database/migrations/`. Keep applied 001–004 intact. New empty relations require no task backfill from the supported Module 03 schema. Use migration-managed grants for the runtime role `codesync_app`. Grant SELECT/INSERT and only necessary UPDATE columns on tasks/sprints. Grant SELECT/INSERT on events. Grant no physical DELETE, TRUNCATE, DDL or event UPDATE. Record FK lock impact against existing tables.
- Test the complete fresh chain and the upgrade from seeded migration 004 using disposable PostgreSQL, the existing checksummed migrator and real runtime-role privileges. Confirm expected constraints, plans, write timings and reapplication behavior. Deploy the cleanup-capable app with the schema before task assignment is enabled. Earlier application versions cannot clear Module 04 assignee references. Recover forward with compatible application and migration fixes. A full rollback with committed work needs an approved restore plan that accounts for intervening writes. [Module 03 operations](../MODULE_03_OPERATIONS.md) · [Migration runner](../../backend/src/database/migrate.ts)

## Frontend, backend and security requirements

| Interface | Behavior and verification |
| --- | --- |
| Project board / SprintBacklog in `/tasks` | In the protected shell, resolve the selected workspace and project before fetching. Keep sprint selection, filters and view in the URL. Group by the four labelled statuses, show priority and due date as text, and provide loading, empty, retry, read-only and scope-unavailable states. Use stable task IDs as keys. Pointer drop and keyboard actions use the same versioned API. |
| Move and ordering controls | Offer native keyboard-operable actions with destination status and permitted sprint selection. Provide first/last placement and relative placement where supported. Keep focus on the moved card or a meaningful destination after success and announce moves or failures. Handle touch, narrow screens and reduced motion. |
| Task detail in `/tasks/:id` | Fetch the scoped DTO directly and show authorized editable fields, assignee picker, transition history and confirmation for deletion. Use the Module 03 roster for the eligible picker. Keep a rejected form draft while showing fresh server state and the latest allowed actions. |
| Sprint planning and progress | Show the sprint list, detail, selected sprint board and unscheduled backlog. Present Planned/Active/Closed status, current or closure counts and plain-text equivalents. Confirm explicitly that unfinished work will transfer on close. After success, refresh sprint, source board, backlog and affected task detail. |
| Optimistic board updates | Keep a scoped pre-move snapshot and one pending move per board view. Apply tentative order and announce pending state. On success reconcile with the returned task and reload affected columns and progress. On error revert optimism, refetch canonical data and allow an explicit retry only after revalidating the user's intent. Discard obsolete responses using the session/workspace/project/query scope and request generation. Clear private data on logout, revocation or scope changes. |

Use `frontend/src/features/tasks/` for typed task/sprint transport, pages and feature state with shared UI and credentialed transport. Use `backend/src/modules/tasks/` for route wiring, strict schemas, transport controllers, services and scoped persistence. Keep project policy and cross-module composition at established boundaries. Return explicit DTOs and apply permission before serializing rows, filter options, action flags or totals. Use current grant checks on every request and only already-approved minimal identity fields. [Frontend rules](../FRONTEND_RULES.md) · [Backend rules](../BACKEND_RULES.md)

Protect object, property and function authorization in each entry point. Use plain-text rendering, shared HTTPS/Origin/CSRF/CSP controls, no-store responses, bounded parser/search/page/mutation costs, and rate limiting per approved Q07 policy. Log request ID, route template, outcome, duration and allowed audit scope/actor keys. Exclude descriptions, search text, raw query/body, cookies, tokens and database details. Audit the committed closure, task deletion and assignment cleanup once. Verify shared policy failures and access revocation without depending on delayed cache invalidation. [Security policy](../../SECURITY.md)

## Delivery and acceptance

| Slice | Acceptance and evidence after approval |
| --- | --- |
| 1. Schema, policies and scoped reads | Fresh and seeded migration-004 upgrade, FK/unique/CHECK/deletion cases through PostgreSQL, actual runtime grants and index-plan evidence. Supertest verifies verified-session, concealment, archived/Closed reads, role and property denials, scope-bound cursors, filters and normalized validation. |
| 2. Task writes, board and accessibility | Test defaults, creation in Todo, transition matrix, repeated completion after reopening, null clears, field-level denial, no-op and stale writes, soft-delete and retained events. Coordinate same-card and different-card races, stale gap, empty/first/last, repack, assignment/removal, and delete/update. Verify rows, versions and event counts. Browser tests cover pointer and keyboard workflows, filtered paging, rollback, explicit retry, focus, mobile and tenant switch without private data flashes. |
| 3. Sprint writes and atomic closure | Test invalid ranges, Planned/Active/Closed rules, overlap, simultaneous activation, closure replay, completion/close and archive/close in both commit orders. Inject failures after transfers, event insert and sprint update. Verify rollback of all rows and no partial close notification. Verify stale task versions after transfer and frozen counts after unfinished work leaves. |
| 4. Revocation, reporting and release | Test assignment versus grant/exit removal, archived and Closed cleanup, lead continuity and restrictive-reference rollback. Seed cross-project and deleted-task records and verify Module 08 source scope, distinct Done entries and snapshot versus closure counts, archived reads, zero and unavailable behavior. Record CI format/lint/types/build and applicable security scans, agreed accessibility coverage, lock timings and restore/compatibility evidence. |

Use Vitest for service rules, Supertest with disposable PostgreSQL for API/persistence, and Playwright for cross-stack flows. Review the approved role matrix, concurrency and migration tests, CSRF/Origin and output-redaction evidence. Measure the repository's proposed local CRUD p95 target at 30 concurrent users with a representative board size and record closure/rebalance lock time. [Development workflow](../../DEVELOPMENT_WORKFLOW.md) · [Constraints](../../CONSTRAINTS.md)

## Approval and release

The owner approved the Phase 3 baseline and delegated the Module 04 operational and verification defaults on 2026-12-10. Module 08 will decide historical reporting eligibility for deleted tasks. See the release checks and recovery procedure for Module 04. [Decision log](../ASSUMPTIONS_AND_QUESTIONS.md) · [Operations](../MODULE_04_OPERATIONS.md)
