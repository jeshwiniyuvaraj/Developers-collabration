# CodeSync backend rules

Applies to the Node.js, Express 5 and TypeScript modular monolith, including REST, Socket.IO, provider adapters and background jobs. The [architecture PDF](../Codesync%20sys%20arch.pdf) defines the request pipeline and data flow on pp. 27–29, the API on pp. 37–40, and security and deployment on pp. 44–48. Confirm open endpoints and action permissions in the [decision log](ASSUMPTIONS_AND_QUESTIONS.md) before implementing them.

## Mandatory rules (MUST DO)

- **Separate transport, policy and persistence.** Routes register middleware and handlers. Dedicated schemas parse request fields. Controllers map validated values and authenticated context to service calls and serialize explicit DTOs. Services own policies, invariants, transaction boundaries and use cases. Repositories execute scoped, parameterized SQL and map data. Provider adapters own external SDK calls.
- **Keep framework details at the edge.** Use strict TypeScript, narrow untrusted inputs and caught errors from `unknown`, and model known failures explicitly. Use feature public contracts for cross-module interactions. Keep Express request/response types and database-driver types out of domain use cases.
- **Enforce the request order.** Configure proxy trust and global request metadata, redacted logging, headers and applicable request limits. For normal routes enforce session, applicable CSRF and origin controls, schema validation and resource authorization before protected work. Use bounded parsers. Mount the GitHub raw-body handler before the JSON parser. Document public authentication and callback exceptions individually with their own required checks.
- **Validate the full contract.** Parse path, query and body independently, enforce expected content types, size, format and accepted fields, and pass only parsed values onward. Validate upstream payloads and socket events too. Apply domain-specific normalization explicitly and preserve password characters. Allowlist writable properties to prevent mass assignment.
- **Use the CodeSync REST contract.** Keep product routes under `/api/v1`. Use the success `{ success, data }` and failure `{ success, error: { code, message } }` envelopes with the appropriate boolean value. Use default list limit 25 and maximum 100, an opaque scoped cursor, deterministic ordering and a unique tie-breaker. Document schemas, authentication, authorization, status codes and pagination in OpenAPI when the contract is approved.
- **Use consistent HTTP semantics.** Use 200 for a successful read or update, 201 for creation with Location when applicable, and 204 with an empty body for successful deletion. Map invalid input to 400, invalid/missing authentication to 401, denied actions to 403, absent or policy-concealed resources to 404, state/version conflict to 409, throttling to 429, upstream failure to 502, temporary unavailability to 503, and unexpected failures to 500.
- **Centralize failures and lifecycle.** Handle unknown routes and errors centrally after routers. Return the asynchronous work from Express 5 handlers and explicitly handle detached jobs and socket callbacks. Respect `headersSent` and avoid double responses. Validate config before serving. Keep liveness shallow, readiness bounded and minimal, and ensure shutdown drains the HTTP server, sockets, workers and pool.

## Restrictions (MUST NOT DO)

- Do not put SQL in routes or controllers, call provider SDKs directly from domain services, or handle HTTP responses in services.
- Do not infer authorization from a client role, opaque ID, cached membership, or validated request. Do not register a protected operation without its policy.
- Do not query unbounded collections, perform slow synchronous work on the request path, or hold a database transaction open across an external network call.
- Do not pass raw rows to clients, expose error internals, swallow rejected promises, log sensitive payloads, or disable headers, rate limits, CSRF or TLS verification to simplify a feature.
- Do not retry a non-idempotent upstream review write after an uncertain response without reconciling the upstream result. Do not announce chat delivery before durable persistence or GitHub review success before confirmation.

## Best practices

- Apply Clean Architecture and SOLID with narrow interfaces at real persistence and integration boundaries. Apply DRY to authorization, validation and error contracts. Use the existing module and wiring conventions before introducing abstractions.
- Keep controllers thin. Ask the service to enforce business transitions and use the repository to perform scope-constrained operations. On concurrent writes, use the transaction and constraint patterns in [DATABASE_RULES.md](DATABASE_RULES.md).
- Set explicit timeouts and safe retry limits for providers and jobs. Use controlled concurrency and respect upstream rate limits. Capture request or delivery correlation IDs and distinguish retryable from permanent internal failures.
- Share chat write rules between REST and Socket.IO. Verify, validate, persist and deduplicate webhook deliveries before scheduling processing. Make worker processing idempotent and limit work per run.

## Security requirements

- Enforce deny-by-default role, action, resource and field checks. Resolve current workspace/project membership, ownership and applicable upstream GitHub permission. Prevent cross-tenant reads, including lists, aggregates, exports where approved, and room history. Apply updated membership to live room access.
- Use server-side PostgreSQL sessions with production Secure, HttpOnly, SameSite=Lax and host-only cookies. Rotate IDs at login/elevation, enforce approved expiry, and revoke on logout or reset as required. Use synchronizer CSRF tokens and exact origin policy for browser state changes, including login and logout. Authenticate and validate origin at Socket.IO connection and recheck policy for room joins and protected events.
- Use Argon2id and the password policy in [SECURITY.md](../SECURITY.md). Keep generic recovery responses. Store only hashes of single-use account or invite tokens and consume them atomically.
- Prefer one HTTPS origin and configure exact origin allowlists if a cross-origin client is approved. Set security headers including a tested CSP. Configure proxy trust for deployed hops and apply endpoint-specific rate and body limits. Redact secrets and sensitive fields from logs and safe errors.
- Verify GitHub signatures with constant-time comparison over an HMAC of the raw bytes and validate event/installation scope. Use installation-scoped credentials for reads and authorized user credentials for attributed review writes. Apply state-bound callbacks and protect credentials, keys and webhook payloads according to the security policy.

## Folder structure

| Path | Responsibility |
| --- | --- |
| `backend/src/app.ts` and `backend/src/server.ts` | Testable app assembly, and process configuration and lifecycle |
| `backend/src/config/`, `middleware/`, `database/` | Typed configuration, shared HTTP policy and errors, and PostgreSQL pool/transaction support within `backend/src/` |
| `backend/src/modules/<feature>/` | Feature-local `<feature>.routes.ts`, `.schema.ts`, `.controller.ts`, `.service.ts`, and `.repository.ts` where applicable |
| `backend/src/integrations/`, `realtime/`, `workers/` | GitHub/mail adapters, Socket.IO transport, and background processing within `backend/src/` |
| `backend/test/integration/` and `docs/openapi.yaml` | HTTP and persistence integration tests, and the approved REST contract when introduced |

## Testing and verification standards

- [ ] Run formatting, lint, type checking, service tests, applicable Express/Socket.IO integration tests on disposable PostgreSQL, and build. Record observed commands and results.
- [ ] Exercise success, validation failure, unauthenticated requests, role and cross-tenant denials, and conflict paths through real entry points. Assert status codes, error shape, field filtering, and absence of unauthorized writes.
- [ ] Verify affected session/CSRF and origin flows, central error redaction, revoked socket access, webhook signature and duplicate handling, provider failures, and stale task versions. Use synthetic fixtures and provider doubles or approved staging resources.
- [ ] Check contract compatibility and OpenAPI accuracy. For health, limits, worker or query changes, verify the applicable readiness, bounded failure, timeout or load behavior.

## Official references

- Runtime and framework. [Express security](https://expressjs.com/en/advanced/best-practice-security/), [Express error handling](https://expressjs.com/en/guide/error-handling/), [Express proxy configuration](https://expressjs.com/en/guide/behind-proxies/), [Node.js event-loop guidance](https://nodejs.org/learn/asynchronous-work/dont-block-the-event-loop)
- API semantics and contracts. [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html), [OpenAPI Specification](https://spec.openapis.org/oas/latest.html), [Clean Architecture dependency rule](https://blog.cleancoder.com/uncle-bob/2012/08/13/the-clean-architecture.html)
- Defensive controls. [OWASP ASVS](https://asvs.owasp.org/), [OWASP Top 10:2025](https://top10.owasp.org/2025/), [OWASP API Security Top 10](https://api-security.owasp.org/editions/2023/en/0x11-t10/), [OWASP authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html), [OWASP sessions](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html), [GitHub webhook verification](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)
