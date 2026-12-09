# CodeSync constraints

These restrictions apply to every agent task. Follow [AGENTS.md](AGENTS.md) and record unresolved requirements in [the decision log](docs/ASSUMPTIONS_AND_QUESTIONS.md).

## Code

- Do not duplicate business rules or known reusable logic. Do not introduce unnecessary files, components, layers, abstractions, or dependencies.
- Do not write oversized functions that combine unrelated responsibilities. Do not put business logic or SQL in controllers.
- Do not hardcode credentials or environment-specific configuration. Give meaningful constants names and explain domain-derived values.
- Do not ignore errors, swallow rejected promises, or leave partial writes. Do not use TypeScript `any` where a precise type or narrowed `unknown` works.
- Do not leave incomplete TODOs, stubs, or placeholder implementations in a completed change. Track deferred scope in documentation.
- Do not change unrelated modules or overwrite working implementations unnecessarily.

## Security

- Never expose secrets, passwords, API keys, tokens or database credentials in source, browser bundles, logs, API responses, screenshots, fixtures or output. Never commit local `.env` files. A committed `.env.example` may contain names and safe examples only.
- Never trust frontend validation or authorization alone, bypass validation, or expose sensitive fields, internal errors or stack traces.
- Never implement authentication without server-side authorization on protected operations. Never grant unrestricted database access or run the application with its schema owner account.
- Never interpolate untrusted data into SQL. Use bound values and fixed allowlists for identifiers and sort expressions.
- Never disable security middleware for convenience, allow unrestricted or reflected credentialed CORS, or disable TLS certificate verification in production.
- Never store plaintext passwords or log passwords, tokens, session IDs, raw sensitive payloads, or sensitive personal information.
- Never trust user-supplied paths or uploaded content. Keep MVP avatar handling to validated HTTPS URLs without server-side fetching. Apply explicit allowlists to repository path handling and keep outbound GitHub destinations fixed.

## Agent conduct

- Never assume missing requirements or invent business logic. Ask before implementing uncertain behavior. Obtain Phase 3 approval before starting the foundation.
- Never delete existing files without documented justification and explicit approval. Never make destructive database changes without explicit approval.
- Never install packages before checking necessity, provenance, maintenance and compatibility.
- Never claim checks passed without running them. Never mark implementation complete with required failed or blocked checks.
