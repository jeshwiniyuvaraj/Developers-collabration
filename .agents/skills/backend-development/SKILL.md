---
name: backend-development
description: Build CodeSync Express REST and realtime entry points, middleware, validation, services, repositories and error contracts.
---

# backend development

## When to use

Use for API and socket contracts, request pipelines, domain services, health and lifecycle wiring.

## Required workflow

1. Identify caller, operation, contract, schema and policy. Read the relevant endpoint catalogue and resolve gaps.
2. Trace route → session → CSRF → validation → resource policy → controller → service → repository.
3. Specify status codes, transaction scope, retries and safe errors. Route sockets and REST through the same domain service where they share behavior.
4. Update the API contract and test normal entry points with disposable PostgreSQL.

## Engineering rules

Keep routes declarative, controllers transport-only, services responsible for invariants and transaction scopes, and repositories scoped and parameterized. Validate startup config. Use bounded cursor lists and short readiness checks. Mount raw webhook parsing before JSON. Return async work so Express can forward rejections.

## Security considerations

Apply limits, validated principals, scoped DTOs and redacted logs. Authorize before writes, including asynchronous and bulk paths. Route external failures through the safe error mapper.

## Common mistakes to avoid

SQL in controllers, broad repository reads, duplicating message write rules, serializing raw rows, and treating a rejected upstream request as success.

## Verification checklist

- [ ] Contract, schema and documented error mapping agree.
- [ ] Success, malformed request, missing session, denied scope and conflict are covered where relevant.
- [ ] Transaction rollback, health, upstream failure and redaction are verified for changed behavior.
