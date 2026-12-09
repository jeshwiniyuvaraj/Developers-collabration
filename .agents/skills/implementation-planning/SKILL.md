---
name: implementation-planning
description: Plan CodeSync features or cross-module changes from the architecture PDF, approved decisions, dependencies and verification risks.
---

# implementation planning

## When to use

Use before foundational, multi-module or unclear implementation work and for architecture review.

## Required workflow

1. Read AGENTS.md, constraints, the relevant PDF pages and approved decision log entries.
2. Identify actors, use cases, contracts, data, entry points, dependencies and rollout constraints. Mark gaps and get owner decisions before affected implementation.
3. Define the smallest reviewable slices in dependency order. For each slice name affected areas, acceptance, required tests and rollback or recovery concerns.
4. Verify tooling and library compatibility, feasibility and approval gates. Record architectural choices and explicit scope exclusions.

## Engineering rules

Keep the nine-module boundary, preserve working behavior and use existing integration paths. Use SOLID, DRY, KISS and YAGNI to justify concrete choices. Treat screenshots as layout evidence and phase descriptions as approval boundaries.

## Security considerations

Map trust boundaries, roles, abuse resources, cross-tenant effects, secrets, and backup/restore dependencies. Include release evidence and owner decisions in the plan.

## Common mistakes to avoid

Treating proposal examples as final API contracts, introducing optional packages early, inventing lifecycle rules, and beginning implementation at an approval gate.

## Verification checklist

- [ ] Requirements traced to PDF or recorded owner decisions.
- [ ] Dependencies, risks, test criteria and rollout steps are concrete.
- [ ] Missing requirements and phase gates are recorded and respected.
