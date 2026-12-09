# Module 04 — Tasks, Kanban & Sprints

[Module overview](MODULE_OVERVIEW.md) · [Architecture PDF](../../Codesync%20sys%20arch.pdf#page=15), pp. 15–16, 26, 28, 34, 36–37, 39, 42, 47 and 49 · FR-06

## Purpose and boundary

Own project work items, Kanban state and ordering, sprint lifecycle, and task transition records. Consume project membership and archive policy from Module 03. Supply work state and events to reporting consumers.

## Functionalities and submodules

| Submodule | Workflow and responsibilities |
| --- | --- |
| Task management and backlog | Create, view, assign, update and delete tasks. Maintain title, description, priority, due date, status and optional sprint/assignee. Support scoped search and filters. |
| Kanban and completion events | Move and reorder tasks with drag/drop or a keyboard move action. Check the expected version, update status/position/version together and record transitions, including entry into Done. The PDF describes Backlog → Todo → In Progress → Done and allows reopening. |
| Sprint planning and progress | Create, plan, activate, update and close sprints. Present sprint progress and move unfinished work to backlog atomically on close. The lifecycle is Planned → Active → Closed. |

**Advanced delivery.** Keyboard-driven drag/drop and sprint burndown (pp. 16, 49). A keyboard move alternative remains part of core accessibility (p. 26).

## Inputs and outputs

- **Inputs** include `project_id`, task/sprint ID, title, description, `assignee_id`, priority, status, `due_date`, `sprint_id`, requested position and expected `version`, plus sprint name, start/end dates and status.
- **Outputs** include backlog and Kanban views, updated task and version, sprint status and progress, committed transition history, and scoped task/sprint/event projections.

## API requirements

| Method | PDF path | Operation |
| --- | --- | --- |
| GET, POST | `/tasks` | Read scoped tasks or create one. |
| PATCH, DELETE | `/tasks/:id` | Update/move with a version check or delete under approved policy. |
| GET, POST | `/sprints` | Read scoped sprints or create a sprint. |
| PATCH | `/sprints/:id` | Update sprint details or lifecycle state as allowed. |
| POST | `/sprints/:id/close` | Close and return unfinished work to backlog. |

Page 37 shows an initial version of 1, a successful move to version 2 and 409 for a stale update. Confirm the task detail contract in Q03 and action permissions, transition edges, sprint overlap and deletion/history rules in Q04–Q05.

## Database requirements

Own `tasks`, `sprints` and `task_events`. Require same-project sprint and assignee references. Store nullable sprint and assignee, position, version and `deleted_at` on tasks. Record the actor, old/new status and time in task events. Use transactional version checks and update applicable event rows with the task. Commit closure and backlog transfers together. Verify scoped task/order indexes and event-time queries.

## Frontend requirements

Build Kanban, TaskDetail and SprintBacklog under `/tasks` and `/tasks/:id`. Show filters, priority, due dates, assignment controls and sprint progress. Reconcile with the server after 409, restore the current ordering and let the user retry with the latest version. Provide keyboard actions, accessible feedback and close confirmation.

## Backend requirements

Authorize leads to plan sprints and assign work and members to update assigned tasks under the approved matrix. Validate the project, assignee, sprint, transition and ordering inputs. Enforce active project policy. Apply versioned mutations and event recording in the service transaction and expose scoped state/events to authorized readers.

## Dependencies and handoffs

[Module 01](MODULE_01.md) and [Module 02](MODULE_02.md) supply identity and workspace scope. [Module 03](MODULE_03.md) supplies project membership and write eligibility. [Module 08](MODULE_08.md) uses work snapshots and completion events. Module 01 can use approved task activity through its profile read interface.

## Security and acceptance

Demonstrate backlog → sprint → move → complete → close using pointer and keyboard. Reject invalid assignees, out-of-project sprint IDs, unauthorized writes and changes blocked by sprint/project state. Verify a concurrent move yields one committed version and a 409 for the stale writer. Prove rollback leaves sprint and tasks consistent and unfinished work returns to backlog on successful close.
