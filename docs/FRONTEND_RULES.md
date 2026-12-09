# CodeSync frontend rules

Applies to the React and TypeScript SPA. The [architecture PDF](../Codesync%20sys%20arch.pdf) specifies the screens and role workflows on pp. 5–22, UI conventions on pp. 25–26, and security and acceptance criteria on pp. 43–47. The [architecture](../ARCHITECTURE.md) adapts the examples to TypeScript. Check the [decision log](ASSUMPTIONS_AND_QUESTIONS.md) before implementing an unresolved interaction or contract.

## Mandatory rules (MUST DO)

- **Keep dependency direction clear.** App routes compose layouts and feature pages. Pages coordinate feature hooks, views and API operations. Reusable views accept typed props and interaction callbacks. Feature API modules adapt contract data and use the shared transport. Keep reusable UI independent of router, network and feature internals.
- **Use TypeScript strict mode.** Use PascalCase for components and types, camelCase for functions and variables, `use` for hooks, and kebab-case for feature directories. Preserve snake_case API fields at the boundary. Parse and narrow untrusted JSON before it enters feature state. Model mutually exclusive UI states with explicit types where that prevents impossible combinations.
- **Own state deliberately.** Keep input state close to the component, put navigable filters in the URL, and scope remote state to the authenticated identity and applicable workspace/project. Derive values when possible. Use effects to synchronize external systems and clean up subscriptions and pending work. Use stable entity keys for reorderable lists.
- **Implement the full interaction.** Cover initial loading, empty results, successful data, and recoverable failures. Prevent duplicate submissions while a mutation is pending. Preserve recoverable user input. For the Kanban task version conflict, restore authoritative state and give the user a way to retry with the current version.
- **Build accessible, responsive workflows.** Use semantic HTML, accessible names and form labels, visible focus, logical tab order and useful error descriptions. Manage focus when drawers and dialogs open and close. Supply keyboard Kanban controls, chart summaries in text, and reduced-motion behavior. Use WCAG 2.2 AA as the architecture's proposed verification baseline. Check approved viewport and browser coverage in the decision log.
- **Use the approved product design.** Share PDF theme tokens and typography across shells and features. Use the approved sidebar, mobile drawer, active-route indication, and workspace switcher. Check text and component contrast with real token pairings. Show analytics sync status and use the approved display for a zero denominator.

## Restrictions (MUST NOT DO)

- Do not add screens or actions visible only in illustrative screenshots. Do not infer missing business behavior from a mockup.
- Do not bypass lint or type checking, use unchecked type assertions for API responses, or suppress a hook dependency to hide stale state.
- Do not duplicate API transport, canonical server data, or product calculations in unrelated components. Do not add a global store or dependency without a concrete requirement and compatibility review.
- Do not use index keys in reorderable Kanban or chat lists, leak stale asynchronous results across workspace switches, or report upstream operations as successful before confirmation.
- Do not ship pointer-only core actions, unlabeled controls, color-only statuses, or invisible keyboard focus.

## Best practices

- Apply SOLID by keeping presentation, feature orchestration and transport changes independent. Keep component props limited to what a view consumes. Apply DRY to shared behavior and KISS to state and layout. Extract a reusable component when its behavior has a clear owner and multiple legitimate uses.
- Prefer native controls before custom widgets. Pair inline validation with accessible status feedback and put actionable errors where the user can recover. Verify mobile navigation with keyboard, touch and content zoom.
- Cancel or supersede obsolete scoped requests, debounce approved searches, and paginate through the API. Profile expensive renders before adding memoization or list virtualization.
- Reuse the same UI action and business operation for pointer and keyboard interactions. Deduplicate chat events against stable IDs and reconcile authorized history on reconnect.

## Security requirements

- Use the shared same-origin HTTPS API transport with the approved session-cookie and CSRF flow. Route guards manage navigation. Express decides authorization for every protected operation. Handle 401 and 403 according to the API contract and prevent unauthorized private content from appearing during session restoration.
- Invalidate private cached data and subscriptions on sign-out, session expiry and scope changes. Guard against delayed requests repopulating a previous scope.
- Render profile content, chat, snippets and GitHub diffs as text. Validate destination schemes and approved resource sources before binding URLs. Never inject untrusted HTML or forward credentials to arbitrary origins.
- Keep passwords, session IDs, GitHub credentials and secrets out of browser storage, telemetry, build configuration and URLs. Verification/reset links may carry the approved one-time token. Keep it out of telemetry and avoid retaining it after the flow has consumed it. Follow [SECURITY.md](../SECURITY.md) for browser controls and data handling.

## Folder structure

| Path | Responsibility |
| --- | --- |
| `frontend/src/app/` | Router, protected layouts wiring and application providers |
| `frontend/src/layouts/` | Navigation shells and responsive layout |
| `frontend/src/components/common/` | Shared accessible presentation primitives |
| `frontend/src/features/<feature>/` | Feature pages, components, hooks, typed API functions and colocated tests. Add subdirectories when needed. |
| `frontend/src/services/api.ts` | Shared HTTP transport, credential/CSRF handling and error decoding |
| `frontend/src/styles/` and `frontend/src/main.tsx` | Shared design tokens and global styles, and the SPA entry point |
| `tests/e2e/` | User-visible flows spanning frontend, API and persistence |

## Testing and verification standards

- [ ] Run applicable formatting, lint, strict type checks, component tests and the production build. Record observed results.
- [ ] Test through roles, labels and user actions. Cover affected loading, empty, success and failure states, input validation, submission, and recovery. Verify unauthorized content stays hidden and private state clears when scope changes.
- [ ] Use browser tests for affected protected flows, Kanban conflict recovery, chat reconnect, or analytics empty/sync states. Test delayed responses after workspace switching when scope-dependent data changes.
- [ ] Verify keyboard navigation and focus restoration manually for changed core interactions. Check contrast, reflow and reduced motion. Use automated accessibility checks to supplement manual checks.

## Official references

- React behavior and composition. [Rules of React](https://react.dev/reference/rules), [state structure](https://react.dev/learn/choosing-the-state-structure), [effects](https://react.dev/learn/synchronizing-with-effects)
- Type and UI verification. [TypeScript strict mode](https://www.typescriptlang.org/tsconfig/strict.html), [W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/), [Testing Library principles](https://testing-library.com/docs/guiding-principles/)
- Browser security. [React DOM components](https://react.dev/reference/react-dom/components/common), [OWASP XSS prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html), [OWASP CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
