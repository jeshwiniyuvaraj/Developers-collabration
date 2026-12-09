---
name: database-engineering
description: Design or revise CodeSync PostgreSQL relations, constraints, indexes, migrations, transactions and query plans.
---

# database engineering

## When to use

Use for persistence, access grants, schema evolution and query performance.

## Required workflow

1. Trace entities, ownership, cardinality, deletes and invariants to approved requirements.
2. Normalize tables and choose PKs, FKs, scoped uniqueness and CHECKs. Decide how to enforce cross-tenant relationships.
3. Assess migration locks, backfill, compatibility, rollback and concurrency. Obtain approval for destructive changes.
4. Implement bounded parameterized queries and run migrations on a fresh DB and the prior supported schema. Inspect plans using realistic fixtures.

## Engineering rules

Use migrations as schema authority. Define transaction scopes in services and use the same checked-out client throughout. Bound pool and query timeouts and release clients in all paths. Base index order on predicates, joins and sort keys.

## Security considerations

Grant only required runtime DML. Keep schema ownership and migration access separate. Verify SQL identifiers come from fixed mappings. Use disposable databases and synthetic data for execution plans with side effects.

## Common mistakes to avoid

Trusting a UUID to carry tenancy, using separate pool calls during a transaction, unsafe cascading deletes, index duplication and destructive rewrites during rollout.

## Verification checklist

- [ ] Fresh and upgrade migrations and relevant least-privilege grants verified.
- [ ] Scope, referential integrity, races and rollback tests cover affected writes.
- [ ] Important query plans and rollback or forward-repair paths reviewed.
