# CodeSync database rules

Applies to PostgreSQL schema changes, repositories, transactions, analytics, privileges and migrations. Use the [architecture PDF](../Codesync%20sys%20arch.pdf) for logical entities and metric definitions on pp. 30–36, and for security and recovery expectations on pp. 44–48. Use the [architecture](../ARCHITECTURE.md) for dependencies and the [decision log](ASSUMPTIONS_AND_QUESTIONS.md) for unresolved integrity, retention and analytics rules.

## Mandatory rules (MUST DO)

- **Model ownership and relationships explicitly.** Identify each entity's owner, cardinality, optionality, and delete/archive behavior. Normalize shared facts and use join tables for many-to-many memberships and assignments. Use UUID entity IDs where appropriate, preserve upstream identifiers without precision loss, and use composite keys where the relationship defines identity. Use snake_case and `timestamptz` for instants.
- **Enforce invariants in PostgreSQL.** Define primary keys and foreign keys. Use NOT NULL, UNIQUE and CHECK constraints where required. Use row-local checks for row-local invariants. Enforce cross-table invariants with appropriate keys, constraints or transaction-safe service logic. Make delete behavior explicit and default to restrictive relationships. Preserve archived history and approved soft-delete behavior.
- **Enforce scope in relationships and queries.** Encode same-scope references with composite foreign keys or an equivalent approved design where expressible. For example, validate task/project alignment for sprint assignment and project/channel alignment within a workspace. Constrain reads and writes to authorized scope, including aggregates and background work.
- **Define transaction ownership.** A service owns each atomic operation. All its queries use one checked-out client and roll back on failure. Release the client in every path. Protect last-owner changes, task moves and events, sprint closure, token consumption, and message/webhook deduplication using appropriate locking, atomic predicates or unique constraints. Keep lock ordering consistent and retry only entire, safe transactions for recognized transient failures.
- **Change schema through ordered migrations.** Review previous migration history, use unique ordered versions, and preserve applied migrations. Before shipping, document lock impact, expected data volume, version compatibility, backfill, and rollback or forward repair. Obtain explicit approval for destructive changes. Migrations define schema authority.
- **Use bounded parameterized SQL.** Bind all untrusted values, pass tenant scope explicitly and map dynamic identifiers to fixed, approved constants. Set configured pool and statement limits and budget connections across processes. Use stable scoped cursors with a unique tie-breaker. Validate query costs and plans for changed hot paths with representative data.

## Restrictions (MUST NOT DO)

- Do not manually change a deployed schema, edit a migration already applied, or make destructive changes without explicit approval. Do not use a schema snapshot as a substitute for the migration chain.
- Do not replace modeled memberships or relational constraints with JSON blobs or unchecked IDs. Do not infer workspace ownership from a globally unique UUID.
- Do not concatenate untrusted input into SQL, permit dynamic identifiers from request text, run queries outside an intended transaction through the pool, or expose driver errors or credentials.
- Do not silently add broad cascading deletes, index every column, or duplicate indexes already provided by a primary or unique constraint. Do not run `EXPLAIN ANALYZE` on mutating statements against live data as a routine check.
- Do not use administrator or migration credentials in the runtime, disable certificate verification in production, or seed with production data.

## Best practices

- Keep SQL and mappings in module repositories. Apply SOLID and Clean Architecture by keeping persistence details behind the service boundary. Apply DRY to authoritative invariants and KISS to data shape. Justify measured denormalization with a reconciliation and maintenance plan.
- Design indexes around actual scope/filter, join and ordering predicates. Review foreign-key referencing columns and add an index when lookup or referential-action workloads justify it. Consider partial indexes for relevant active-row queries and use plans to check that intended predicates and cursor order are supported.
- Inspect `EXPLAIN` and use `EXPLAIN (ANALYZE, BUFFERS)` against representative disposable data when actual execution is needed. Inspect estimated versus actual rows, sort and scan behavior, buffers and latency. Account for lock, disk and write costs.
- Prefer compatible expand/backfill/contract migrations when rolling versions share a schema. Bound batch size and make backfills resumable. Assess the tradeoffs of concurrent index creation for large live tables. Where selected, use a migration step outside a transaction block and plan cleanup if creation leaves an invalid index.
- For CodeSync analytics, use authorized source rows and approved formulas from PDF p. 36. Use UTC half-open time ranges. Distinguish current snapshots from historical totals, preserve null for zero-denominator results, and test that membership joins do not multiply counts.

## Security requirements

- Use private networking with verified production TLS. Separate owner/migration, application runtime and backup/restore roles. Grant only required schema, table, sequence and routine privileges and review default and public grants. Verify migration-managed grants with the actual runtime role.
- Use separately managed credentials per environment, redact connection details and sensitive SQL parameters, and keep credentials out of source, fixtures and the frontend. Restrict access to session, auth-token, GitHub token and webhook payload data. Follow the hashed/encrypted storage and retention rules in [SECURITY.md](../SECURITY.md).
- Review the SQL scope boundary on every query. If row-level security is approved, test policies with ordinary and privileged roles, including table-owner/bypass behavior. Keep application authorization and scoped queries in force.
- Maintain daily encrypted backups and periodically prove restoration in isolated staging per the security policy. Verify schema, representative data and access after restore and record observed recovery results.

## Folder structure

| Path | Responsibility |
| --- | --- |
| `database/migrations/` | Ordered schema, constraint, index and privilege changes |
| `database/schema.sql` | Generated schema reference when introduced |
| `database/seed.sql` | Synthetic development/test seed data |
| `backend/src/database/` | Connection configuration, pool and transaction support |
| `backend/src/modules/<feature>/<feature>.repository.ts` | Feature-scoped SQL and row mapping |
| `backend/test/integration/` | Disposable PostgreSQL tests for queries, constraints, migrations and integration behavior |

## Testing and verification standards

- [ ] Apply the migration chain to an empty disposable database and upgrade the prior supported schema with representative seeded data. Inspect constraints, indexes, grants, and backfill results. Verify rollback or documented forward repair for affected deployments.
- [ ] Test required, duplicate, foreign-key, cross-scope and deletion behavior for affected records. Exercise authorization-scope predicates through the normal API or worker and test effective runtime grants directly.
- [ ] Run rollback and coordinated concurrency cases for affected operations, including scoped duplicate deliveries, stale updates, and last-owner protection where relevant.
- [ ] Verify affected query plans, cursor stability, metric results and bounded query behavior on representative data. Record commands, schema version, fixture size and observed outcomes. For changes affecting recovery, use the applicable staging restore procedure.

## Official references

- Schema and performance. [PostgreSQL constraints](https://www.postgresql.org/docs/18/ddl-constraints.html), [multicolumn indexes](https://www.postgresql.org/docs/18/indexes-multicolumn.html), [CREATE INDEX](https://www.postgresql.org/docs/18/sql-createindex.html), [EXPLAIN](https://www.postgresql.org/docs/18/using-explain.html)
- SQL and transactions. [node-postgres queries](https://node-postgres.com/features/queries), [node-postgres transactions](https://node-postgres.com/features/transactions)
- Access and recovery. [PostgreSQL privileges](https://www.postgresql.org/docs/18/ddl-priv.html), [row security policies](https://www.postgresql.org/docs/18/ddl-rowsecurity.html), [backup and restore](https://www.postgresql.org/docs/18/backup.html), [OWASP ASVS](https://asvs.owasp.org/)
