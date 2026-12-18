# Security Hardening Checklist (`T-407`)

- **Authentication & Sessions**: Argon2id password hashing, HTTP-only `SameSite=Lax` cookies (`Secure` in production), CSRF token (`x-csrf-token`) on all cookie-authenticated mutations, 5-attempt login lockout (15 minutes), optional/enforceable 2FA TOTP + hashed one-time recovery codes.
- **API Tokens**: `ioh_<scope>_<32B>` tokens stored as SHA-256 hashes only; raw token displayed once on creation; scoped to `agent`, `backup_webhook`, `log_ingest`, or `api`.
- **Secrets at Rest**: Notification channel credentials and software license keys encrypted with AES-256-GCM (`APP_SECRET_KEY`).
- **SSRF Protection (D2)**: DNS resolution + strict block on loopback (`127.0.0.0/8`, `::1`), link-local/cloud metadata (`169.254.0.0/16`), max 3 redirects, max 64 KB response body, <=30s timeout.
- **HTTP Hardening**: `@fastify/helmet` CSP & security headers, global rate limiting (300 req/min) + strict login rate limiting (20 req/min), strict CORS in production, 1 MB JSON body limit & 5 MB multipart CSV limit.
- **CSV Injection**: Exported CSV cells starting with `=`, `+`, `-`, `@` are neutralized with a leading `'`.
- **Auditability**: All mutating API endpoints record `audit_log` entries.
