# Module 03 — Projects & Milestones

[Module overview](MODULE_OVERVIEW.md) · [Architecture PDF](../../Codesync%20sys%20arch.pdf#page=11), pp. 11–12, 28–33, 36, 39, 42, 47 and 49 · FR-04

## Purpose and boundary

Own project information, membership, milestones and lifecycle within a workspace. Provide project scope and write eligibility to dependent features. Module 04 owns tasks and sprint state, and Module 08 owns the progress formula consumed by the project overview.

## Functionalities and submodules

| Submodule | Workflow and responsibilities |
| --- | --- |
| Project catalog and overview | Create, view and update projects with name, description, deadline and status. Search and filter permitted projects. Display the canonical task-derived progress. |
| Project membership | Assign verified workspace members to a project. Workspace admins or leads manage projects under the approved matrix. Assigned members read and collaborate in scope. |
| Milestones | Create/view milestones and update title, due date and status so teams can track milestone readiness. |
| Archival | Transition from Active to Archived as a soft state, retain project history and prevent project writes after archive. |

**Advanced delivery.** Milestone timeline visualization (pp. 12, 49).

## Inputs and outputs

- **Inputs** include workspace/project scope, name, description, deadline, status, `member_id`, milestone ID, `milestone_title`, due date and approved search/filter values.
- **Outputs** include authorized project listings and overview, membership and milestone DTOs, archive state, scoped project assignments for profiles, write eligibility for dependent modules, and the displayed progress snapshot.

## API requirements

| Method | PDF path | Operation |
| --- | --- | --- |
| GET, POST | `/projects` | List/search scoped projects or create a project. |
| GET, PATCH | `/projects/:id` | Read the project overview or update approved fields. |
| POST | `/projects/:id/archive`, `/projects/:id/members` | Archive the project or assign a scoped member. |
| PATCH | `/milestones/:id` | Update an authorized milestone. |

Q03 governs milestone creation/listing routes and DTOs. Resolve project role inheritance, archived history access and past-deadline rules in Q04–Q05.

## Database requirements

Own `projects` by workspace, `project_members` keyed by project and user with project role, and `milestones` by project. Enforce the workspace membership prerequisite for assignments and scope milestone writes by their parent project. Keep archive state durable and history linked. Verify indexes for scoped listing, membership lookup and milestone deadlines against actual queries.

## Frontend requirements

Build ProjectList, ProjectDetail and Milestones under `/projects` and `/projects/:id`. Provide scoped search/filter, project and milestone forms, member assignment, archive confirmation, and overview progress from the shared read interface. Show archived state and present denied or stale writes clearly.

## Backend requirements

Validate workspace/project/milestone scope server-side. Use the workspace authorization interface for assignment and each protected operation. Expose a scoped project read and a write guard usable by project-dependent services. Coordinate the archive check with local mutations so concurrent writes honor the archive transition.

## Dependencies and handoffs

[Module 01](MODULE_01.md) supplies identity and [Module 02](MODULE_02.md) supplies current workspace membership. This module supplies project policy to [Module 04](MODULE_04.md), [Module 05](MODULE_05.md), [Module 06](MODULE_06.md) and [Module 07](MODULE_07.md). Wire the progress view from [Module 08](MODULE_08.md) over Module 04 data at application composition after both are available.

## Security and acceptance

Demonstrate create → assign members → add milestones → track work → view progress → archive. Verify denied cross-workspace assignment, resource lookup by guessed ID, valid/invalid deadlines under the approved policy, and blocked post-archive writes with retained authorized history. Compare overview progress with the live dashboard and test concurrent archive/write behavior.
