# Module 08 — Developer Analytics & Dashboard

[Module overview](MODULE_OVERVIEW.md) · [Architecture PDF](../../Codesync%20sys%20arch.pdf#page=21), pp. 21–22, 26, 36–37, 40, 42 and 47–49 · FR-09

## Purpose and boundary

Provide authorized dashboard summaries, activity and task, project, workload, GitHub and review analytics. Own the metric definitions and read interfaces. Source modules retain their data and transaction ownership.

## Functionalities and submodules

| Submodule | Metrics and workflow |
| --- | --- |
| Scope and summary | Apply project, team and date filters to permitted data. Show active project and sprint counts, open tasks and pending PRs. Present recent authorized task, review and commit events ordered by time. |
| Project progress | Current snapshot. Calculate 100 × current Done non-deleted project tasks ÷ all non-deleted project tasks. Supply the same definition to the Module 03 project overview. |
| Task completion | Count distinct tasks entering Done in the selected interval from task events. Separately calculate the ratio of completed tasks from the due-date cohort to all tasks due in the interval. |
| Team workload | Calculate 100 × a member's open assigned tasks ÷ all open assigned tasks in scope using project membership and tasks. Display unassigned tasks separately. |
| GitHub contributions | Count distinct commit SHAs per repository and merged PRs in the interval. Display them separately with freshness and identity-coverage context. |
| Review analytics | Count submitted reviews and calculate the median latency from PR creation to its first non-author review. |

**Advanced delivery.** Analytics drill-down and CSV export (pp. 22, 49).

## Inputs and outputs

- **Inputs** include authenticated scope, permitted `project_id` and `team_id`, UTC `from` and `to`, and applicable cursor.
- **Outputs** include aggregate DTOs, cards/charts and text summaries, recent activity, current-snapshot labels, null ratios for zero denominators displayed as N/A, sync time and incomplete GitHub data/identity coverage.

## API requirements

| Method | PDF path | Operation |
| --- | --- | --- |
| GET | `/analytics/summary`, `/analytics/progress` | Return summary counts or current authorized project progress. |
| GET | `/analytics/completion`, `/analytics/workload` | Return completion or scoped workload data. |
| GET | `/analytics/contributions`, `/analytics/activity` | Return separate GitHub contribution measures or newest authorized activity. |

Page 37 shows `project_id`, `from` and `to` on summary. Q03 governs exact DTOs/pagination and placement of review analytics. Q04 and Q08 govern team permissions, defaults, eligible open statuses, deleted-task history and partial identity display.

## Database requirements

Use read-only authorized SQL over workspace/team and project membership, `projects`, `tasks`, `sprints`, `task_events`, `commits`, `pull_requests` and `review_events`, plus the approved identity/freshness projections. Apply half-open UTC ranges `[from,to)` to interval metrics and avoid duplicate counts from membership joins. Keep snapshots explicitly current. Verify index and query cost on representative data.

## Frontend requirements

Build Dashboard and AnalyticsFilters under `/analytics`, with summary cards, project/task charts, team overview, review/contribution views and recent activity. Use navigable filters, keyboard-accessible inputs, readable chart summaries, and distinct current, empty, unassigned and incomplete-source states. Avoid developer rankings based on commit counts.

## Backend requirements

Validate filter ranges, IDs and allowed combinations. Resolve member/project and lead/team scope before aggregation, and bound activity queries. Keep formula ownership in one service and expose the progress result through a scoped read interface at composition. Present stale or partially mapped provider data with the corresponding coverage and freshness indicators.

## Dependencies and handoffs

[Module 01](MODULE_01.md) supplies identity and approved identity mappings. [Module 02](MODULE_02.md) supplies team/workspace scope. [Module 03](MODULE_03.md) supplies current project policy and consumes the canonical progress result. [Module 04](MODULE_04.md), [Module 05](MODULE_05.md) and [Module 06](MODULE_06.md) supply work, GitHub and review facts. Compose progress at the application boundary to keep project writes independent of reporting.

## Security and acceptance

Demonstrate scope selection → aggregation → charts/cards → recent activity for permitted members and leads. Deny cross-tenant IDs and unauthorized aggregates. Hand-check fixtures for completion and due cohort, first non-author review latency, join duplication and UTC cutoffs. Test invalid ranges, no data, zero denominators, unassigned work, stale sync and incomplete identity. Verify the project overview and dashboard agree on current progress.
