# Module 06 — Pull Request Review & Collaboration

[Module overview](MODULE_OVERVIEW.md) · [Architecture PDF](../../Codesync%20sys%20arch.pdf#page=17), pp. 17–18, 28–29, 34–36, 40, 42, 44, 47 and 49 · FR-07

## Purpose and boundary

Own reviewer assignments, review queue, diffs, comments, review actions and synchronized review history. Module 05 owns repository/PR indexing and provider transport. Module 01 owns the verified GitHub user identity. GitHub confirms attributed review results.

## Functionalities and submodules

| Submodule | Workflow and responsibilities |
| --- | --- |
| Review queue and assignments | Open a linked PR and show review status and assignments. Permit authorized project leads to select reviewers. |
| Diff inspection | Fetch changed files and patches from GitHub. Present added and removed lines and make stale/unavailable/truncated patches explicit. |
| Review and history | Submit comments, approval or requests for changes under the authorized GitHub user's identity. Record confirmed metadata, synchronize review events and present review history and status. |

**Advanced delivery.** Inline comments on supported diff lines, with path, line and commit context validated against the current patch (pp. 18, 49).

## Inputs and outputs

- **Inputs** include scoped PR and `reviewer_id`, comment or review body, review event, session, and verified GitHub user context. Inline review may also require path, line and `commit_id`.
- **Outputs** include review queue, file/patch and assignment DTOs, GitHub-confirmed action results, history/status, and scoped review events for analytics.

## API requirements

| Method | PDF path | Operation |
| --- | --- | --- |
| GET | `/pulls/:id/files` | Read changed files and patches. |
| POST | `/pulls/:id/reviewers` | Assign an authorized project reviewer. |
| GET, POST | `/pulls/:id/reviews` | Read review history or submit a review. |
| POST | `/pulls/:id/comments` | Submit a GitHub-attributed PR comment. |

Queue contract and DTOs await Q03. Q04 and Q06 govern local review permissions, upstream credentials, and handling of uncertain review outcomes. Review aggregate placement is coordinated with Module 08.

## Database requirements

Own `review_assignments` keyed by PR and reviewer, with assignment time, and `review_events` with the PR FK, unique GitHub review ID, reviewer GitHub ID, state and submission time. Reference Module 05's scoped PR. Upsert confirmed upstream events by provider ID and keep authorized history queries bounded.

## Frontend requirements

Build ReviewQueue, DiffViewer and ReviewHistory under `/reviews` and `/reviews/:id`. Provide reviewer selection, accessible file navigation, clear patch status and a comment/review form. Show pending, failed or confirmed provider outcomes accurately, preserve recoverable input, and render code/comments as text.

## Backend requirements

Resolve PR and local scope via Module 05 and verify the lead or assigned reviewer action. Read files through the GitHub adapter. Use an authorized user credential for writes, validate allowed review events, and wait for upstream confirmation before recording or reporting success. Reconcile an uncertain outcome before any retry. Consume verified review updates from Module 05 and audit confirmed review changes.

## Dependencies and handoffs

[Module 01](MODULE_01.md) supplies linked user identity. [Module 02](MODULE_02.md) and [Module 03](MODULE_03.md) supply membership and project action policy. [Module 05](MODULE_05.md) supplies PR lookup, GitHub transport and synchronized review events. Publish review projections to [Module 08](MODULE_08.md) and approved activity data to Module 01.

## Security and acceptance

Demonstrate open PR → assign reviewer → inspect diff → comment or submit review → confirmed history. Test cross-project and role denial, revoked credentials, upstream denial, truncated/stale patches and duplicate or uncertain submissions. Verify correct GitHub attribution, safe text rendering and redacted audits. A denied or unconfirmed write must leave local history free of false approval.
