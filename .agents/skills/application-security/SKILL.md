---
name: application-security
description: Threat-model and harden CodeSync identity, tenant authorization, browser controls, GitHub and socket boundaries, secrets and logging.
---

# application security

## When to use

Use for changes affecting access, credentials, sensitive data, trust boundaries, abuse limits or deployment security.

## Required workflow

1. Identify actor, asset, trust boundary and affected OWASP ASVS controls in SECURITY.md.
2. Enumerate allowed and denied actions by scope, object, role and property. Trace joins, caches, rooms and external token scopes.
3. Review session expiry/rotation, CSRF and origin checks, explicit payload schemas, rate limits, headers and redaction as applicable.
4. Add defensive verification for malformed input, missing/revoked credentials, cross-scope access and upstream denial. Record evidence and open risks.

## Engineering rules

Use revocable server-side sessions, Argon2id, atomic single-use tokens, exact origin allowlists and verified TLS. Bind SQL values and explicitly encode output. Preserve signature verification on raw webhook bytes. Use plain-text rendering and approved URLs for untrusted content.

## Security considerations

Never log tokens, credentials, raw sensitive payloads or personal data. Keep secrets in approved stores and isolate environments. Use minimal GitHub and database privileges. Review CSP, CSRF, CORS and trusted proxy configuration on the deployed boundary.

## Common mistakes to avoid

Client-only authorization, trusting opaque IDs, storing credentials in browser storage, skipping socket revocation, and trusting third-party API data.

## Verification checklist

- [ ] Positive and denied paths match the authorization matrix.
- [ ] Session/CSRF, input handling, abuse controls and safe errors checked as applicable.
- [ ] Applicable ASVS evidence and dependency/secret findings recorded.
