---
name: testing-and-quality
description: Select, write and run CodeSync unit, PostgreSQL integration, API, frontend, security and regression tests.
---

# testing and quality

## When to use

Use for behavior changes, defect fixes, acceptance testing, migrations and release verification.

## Required workflow

1. Translate requirements into an authorized success case, denied cases and boundary failures.
2. Match the layer to the invariant. Unit-test rules, exercise REST and sockets through real transports, test persistence against disposable PostgreSQL, and use browser tests for cross-stack flows.
3. Reproduce a bug through its normal entry point, add a regression, fix it, then rerun appropriate targeted and broad checks.
4. Run lint, type checks, relevant tests, build and security checks. Record commands, actual results and impediments.

## Engineering rules

Use deterministic synthetic fixtures and isolated external provider doubles or approved staging accounts. Assert persisted state and absence of unintended writes. Cover concurrency using coordinated operations. Test accessible behavior and user-visible errors through observable interfaces.

## Security considerations

Cover role and cross-tenant denials, invalid CSRF/session state, duplicate deliveries, upstream failure and redacted errors where relevant. Use isolated test targets and keep production credentials out of fixtures.

## Common mistakes to avoid

Mocking away database constraints, testing implementation internals only, trusting retry to hide flakes, and marking unrun checks green.

## Verification checklist

- [ ] Success, negative and relevant regression tests executed.
- [ ] Results for lint, type checks, runtime tests, build and scans recorded.
- [ ] Failures fixed or reported as blockers with observed evidence.
