# CodeSync agent instructions

Read this file before modifying project files. Then read [CONSTRAINTS.md](CONSTRAINTS.md), [DEVELOPMENT_WORKFLOW.md](DEVELOPMENT_WORKFLOW.md), relevant scoped instructions and skills, and the architecture and security sections affected by the task. Review [open decisions](docs/ASSUMPTIONS_AND_QUESTIONS.md) before changing a contract.

## Required layer rules

Before writing or modifying code, read and follow every rulebook that applies to the affected entry points, dependencies and data paths. For changes spanning layers, apply all relevant rulebooks and their verification checklists.

- [FRONTEND_RULES.md](docs/FRONTEND_RULES.md) for React, TypeScript UI, client state, browser security and frontend verification.
- [BACKEND_RULES.md](docs/BACKEND_RULES.md) for Express routes, middleware, services, auth, realtime, provider integrations and API verification.
- [DATABASE_RULES.md](docs/DATABASE_RULES.md) for PostgreSQL schema, migrations, SQL, transactions, access and persistence verification.

## Objective and approval

CodeSync is a developer collaboration MVP for student teams, developers, project leads, reviewers and workspace administrators. Its objectives are tenant isolation, traceable work, GitHub repository visibility and review, team communication, and scoped analytics. [The architecture PDF](Codesync%20sys%20arch.pdf) defines product scope. The owner mandates TypeScript for React and Express in place of the PDF's JavaScript examples. Ask the owner before implementing an unclear requirement and record the answer with its source. Phase 4 foundation and all feature work require explicit Phase 3 approval.

## Engineering standards

- Use a React/TypeScript SPA, Node.js/Express/TypeScript modular monolith, REST, Socket.IO for chat, and PostgreSQL. Follow [ARCHITECTURE.md](ARCHITECTURE.md) for boundaries and [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md) for ownership and layout.
- Apply SOLID where there is an actual boundary. Give each unit a coherent responsibility, extend through stable seams, preserve substitutable contracts, keep interfaces small, and keep use cases independent of framework and SQL details. Apply DRY to repeated knowledge, KISS to each solution, and YAGNI to speculative features and abstractions.
- Use TypeScript strict mode, narrow unknown data at boundaries, model variants explicitly, and keep functions focused. Use PascalCase for components and types, camelCase for TS functions and variables, kebab-case for feature directories, and snake_case for SQL and public JSON fields. Follow nearby naming and formatting conventions and use configured tooling.
- Compose reusable accessible React components. Keep route and page composition, feature state and domain interactions, and API transport separate. Prefer local state, derive computed state, and share state only when justified. Cover loading, empty, success and recoverable failure. Use semantic HTML, responsive layouts, and keyboard and focus behavior. Route guards serve navigation. The API is authoritative.
- Keep route wiring, transport controllers, business services and SQL repositories distinct. Validate path, query and body against dedicated allowlisted schemas. Validate configuration at startup. Use structured request logging, bounded pagination, health probes, and centralized error mapping. Document endpoint shape, authorization, status codes and failure contracts.
- Use normalized PostgreSQL schemas, keys and constraints, indexes justified by query patterns, versioned migrations and a bounded pool. Parameterize values. Services define transaction boundaries and repositories use the same checked-out client for atomic work. Scope every data operation to the applicable authorized resources.
- Follow [SECURITY.md](SECURITY.md). Use deny-by-default authorization, role plus resource checks, secure session and CSRF controls, least-privilege credentials, and redacted logs. Return a stable safe error code and message. Keep stack traces and database and provider details internal.

## Change, review and completion

- Trace acceptance to the PDF or an approved decision. Check existing behavior and dependencies first. Keep diffs focused, preserve compatible consumers, and document material decisions, contract changes, configuration, migrations and operator impact.
- Write unit tests for service rules, integration tests across Express and disposable PostgreSQL, and frontend and browser tests for relevant flows. Add regression coverage for defects and positive and denied cases for each product feature. Use synthetic fixtures and isolated provider test accounts.
- Use focused branches and Conventional Commits when committing. Obtain peer review before merge. Review tenant isolation, data integrity, backwards compatibility, migration safety, performance, tests and docs. Do not commit, push, merge or deploy unless authorized.
- Before completion, inspect the diff, verify acceptance and scope, run applicable formatting, lint, type checking, tests, build and security checks, and check documentation links. Report actual commands and results. A required failed or blocked check keeps implementation incomplete. For documentation-only changes, verify content, paths, diagrams and skill format and identify runtime checks as inapplicable.

## Skills

Use the relevant entrypoints under `.agents/skills`. Use implementation-planning for new or cross-cutting work, frontend-development for UI, backend-development for REST and realtime boundaries, database-engineering for PostgreSQL, application-security for trust boundaries, testing-and-quality for verification, and code-review for change review.
