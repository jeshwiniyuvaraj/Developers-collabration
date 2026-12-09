---
name: code-review
description: Review CodeSync changes for correctness, SOLID and DRY, security, database safety, performance and maintainability.
---

# code review

## When to use

Use for reviewing a diff, integration change, migration, security fix or pre-merge readiness.

## Required workflow

1. Establish change scope and inspect the full diff plus callers, schemas, tests and linked requirements.
2. Trace normal, denied, retried and partial-failure paths. Check compatibility, prior data and deployment order.
3. Review responsibilities, dependencies, duplicated rules, complexity, query shape, request bounds and render cost.
4. Report findings by severity and file/line with scenario, impact and required correction. List verified checks and gaps.

## Engineering rules

Apply SOLID to concrete change boundaries and DRY to duplicated knowledge. Require evidence for performance claims. Flag speculative abstraction, broad changes and fragile migration or rollback paths.

## Security considerations

Check object, property and function authorization, tenant isolation, privilege changes, untrusted data, browser policies, and credential or PII exposure. Keep review examples redacted.

## Common mistakes to avoid

Style-only reviews that miss behavior, guessing about failures without tracing callers, and accepting tests that skip the affected boundary.

## Verification checklist

- [ ] Requirements, security rules, data integrity and failure paths reviewed.
- [ ] Performance and maintainability findings cite concrete evidence.
- [ ] Test status, remaining issues and merge blockers explicit.
