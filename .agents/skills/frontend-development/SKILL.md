---
name: frontend-development
description: Build or revise CodeSync React routes, feature components, forms, state and accessible responsive interactions.
---

# frontend development

## When to use

Use for UI behavior, navigation, forms, data fetching, component ownership and accessibility.

## Required workflow

1. Identify PDF route family, actor, acceptance and required UI states. Trace the API contract and protected layout.
2. Locate feature ownership and shared UI. Keep page composition separate from feature interactions and typed transport.
3. Sketch state ownership and invalidation before coding. Cover stale requests and workspace switches.
4. Wire the smallest usable slice and test with keyboard, touch-size and narrow and wide viewports.

## Engineering rules

Use strict TypeScript, semantic components, predictable props and accessible form labels. Prefer local state and derived values. Use URLs for navigable filters and deliberate cache keys for remote data. Provide loading, empty, success and actionable error states. Give Kanban a keyboard move path and charts a text equivalent. Measure before memoizing.

## Security considerations

Use the shared credentialed transport and CSRF mechanism. Clear scoped data on logout or workspace switch. Use plain text for external content and approved URL schemes. Treat route guards and hidden controls as UX.

## Common mistakes to avoid

Duplicating server state in effects, using global state for transient input, leaking an old tenant's response into a new view, and drag-only interactions.

## Verification checklist

- [ ] Correct route, permission UX and all interaction states.
- [ ] Keyboard/focus/reduced-motion and responsive behavior.
- [ ] Type checks, feature tests and browser flow where applicable.
