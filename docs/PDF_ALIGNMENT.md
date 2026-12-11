# CodeSync architecture PDF alignment

[Architecture PDF](../Codesync%20sys%20arch.pdf) · [Module specifications](modules/MODULE_OVERVIEW.md) · [Owner decisions](ASSUMPTIONS_AND_QUESTIONS.md)

The review used the full PDF, including the nine UI references on pages 5–21, the UI conventions on pages 25–26, the architecture and relationship diagrams on pages 27–30, and the requirements, contracts and verification sections on pages 31–50. The PDF numbers identity and profile separately and lists repository integration before tasks. The second column below uses repository numbering.

| PDF requirement and reference | Repository module | Differences, implementation and remaining dependencies |
| --- | --- | --- |
| FR-01 Authentication, pp. 5–6 | 01 Identity and Access | Sign-in already used the neon reference. Registration, recovery and verification used a different shell. These screens now share the illustrated split panel and the PDF's navy and magenta treatment. The approved display-name, email and password form remains authoritative. Verified GitHub identity linking is gated by Q01/Q06 and Module 05. The screenshot's separate name fields and social buttons are illustrative. |
| FR-02 Profile, pp. 7–8 | 01 User Profiles | The profile already had a personal overview, editor and settings. Its identity rail and overview cards now use the shared header, navigation and accent treatment. The PDF's public peer fields differ from recorded concealment. A new peer contract requires owner approval. Assigned projects, contributions and provider activity depend on separately approved projections. |
| FR-03 Workspaces and Teams, pp. 9–10 | 02 Workspaces | The team directory was a flat list. It now has responsive cards with real team names and descriptions, automatic scoped search and the shared workspace switcher. Existing roster, invitation, activity and settings pages share the application shell. Card metrics shown in the reference depend on later modules. The incomplete PDF membership paths differ from the approved nested API. Socket access revocation depends on Module 07. |
| FR-04 Projects, pp. 11–12 | 03 Projects | The project list was a flat list and the overview had no milestone preview. It now has a semantic project/status/deadline table and a bounded preview of the first three milestones from the authorized API. Search is debounced, filters remain explicit, and archive history retains read-only presentation. Project progress awaits Modules 04 and 08. Milestone timeline is advanced scope. |
| FR-05 GitHub Integration, pp. 13–14 | 05 GitHub Sync | No application routes or storage for installation, browsing, commits, pull requests or signed delivery are present. The GitHub screenshot is an external reference. Delivery needs Phase 3 and Q01/Q03–Q06 approval, an owned GitHub App, and isolated provider verification. |
| FR-06 Tasks and Sprints, pp. 15–16 | 04 Tasks and Sprints | The approved baseline adds scoped task and sprint APIs, a Kanban board with pointer and keyboard moves, versioned edits and atomic sprint closure. Sprint burndown remains advanced scope. |
| FR-07 Code Review, pp. 17–18 | 06 Reviews | No review queue, repository diff, reviewer assignment or attributed write is present. Delivery depends on Module 05, approved reviewer authorization and archive/external-write reconciliation under Q03–Q06. |
| FR-08 Realtime, pp. 19–20 | 07 Communication | No chat routes, history store or Socket.IO transport are present. The PDF's history route and basic versus advanced presence/search differ across sections. The scope, reconnect, revocation and history contracts require approval under Q01/Q02/Q04/Q05/Q07. |
| FR-09 Analytics, pp. 21–22 and 36 | 08 Analytics | The dashboard, charts and canonical aggregates have no application implementation. They need authorized task and provider sources plus approved measures, history and filters under Q03/Q04/Q08. |

The shared shell uses the PDF's navy, magenta and cyan tokens, an Inter-first system fallback font stack, a collapsible desktop sidebar, a keyboard-operable mobile drawer, current-route styling and a top bar with verified account identity. The reference layouts informed the shapes and placement of CodeSync components. The rendered application uses the approved controls, content and data sources.

The pass uses the existing React/TypeScript SPA, Express services, authenticated API transport and PostgreSQL schema. The milestone preview reuses the existing signed-in route and project scope. The updated search controls reuse server-side paging and the current session. No new runtime dependencies, endpoints or migrations are required.

## Browser verification

The [PDF alignment browser test](../tests/e2e/pdf-alignment.spec.ts) navigates the auth screens and the protected profile, workspace, team and project screens against Express and isolated PostgreSQL. It checks real team and milestone content, desktop collapse, mobile reflow and focus restoration, and search that retains focus while updating the scoped URL. The run captures screenshots for visual comparison.

```powershell
$env:PLAYWRIGHT_CHANNEL = "msedge"
npm.cmd run test:e2e -- tests/e2e/pdf-alignment.spec.ts
```

Set `TEST_DATABASE_URL` to the isolated loopback test cluster administrator URL before running browser or integration tests. [Application setup and verification commands](../README.md#local-setup)

The recorded Windows run used Edge, PostgreSQL 17.12, and Node.js 24.19.0. It captured and reviewed 21 browser screenshots against the PDF references. The browser suite passed 10 tests, the PostgreSQL/REST suite passed 38, and the unit suite passed 9. Repository formatting, lint, type checks, production build, local links, and diff checks passed. The npm advisory check reported zero vulnerabilities. The production bundler reported two React Router `use client` directive warnings.

Calculated text contrast for the theme pairings was 4.76:1 for white on magenta, 6.73:1 for muted text on navy surface, and 11.92:1 for cyan on the navy background.

## Files in this pass

- Shared layout and styling in `frontend/src/layouts/auth-frame.tsx`, `frontend/src/layouts/shells.tsx` and `frontend/src/styles/global.css`.
- Auth and profile presentation in `login-page.tsx`, `login-page.css`, `profile-pages.tsx` and `my-profile.css`.
- Workspace cards, search and scope controls in `workspace-pages.tsx`, `workspace-controls.tsx`, `workspace-switcher.tsx`, `team-pages.tsx`, `workspaces.css` and `frontend/src/components/common/use-debounced-search.ts`.
- Project results and the milestone preview in `project-list-page.tsx`, `project-detail-page.tsx`, `projects-api.ts` and `projects.css`.
- Verification and handoff in `tests/e2e/pdf-alignment.spec.ts`, this report and `README.md`.
