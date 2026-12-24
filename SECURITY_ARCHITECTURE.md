# Security Architecture

## Authentication and sessions

- Existing password hashes use PBKDF2-HMAC-SHA256.
- Login creates a cryptographically random 256-bit session token. MariaDB
  stores only its SHA-256 hash.
- Sessions are server-side, expire after 24 hours, and are sent in the
  HttpOnly, SameSite=Lax `DININGOS_SESSION` cookie. Production adds Secure.
- Startup deletes expired session rows.
- Login failures are keyed by an HMAC of normalized email and peer IP and held
  in a bounded in-memory limiter. It is process-local, resets on restart, and
  is not coordinated across multiple API instances.

## Authorization and tenant boundaries

Authentication, role, permission, and mandatory-password-change checks are
performed by Java handlers, not by frontend navigation. Dashboard and POS
routes remain restricted to Restaurant Admins. Platform restaurant operations
remain Super Admin-only. Restaurant-scoped reads and writes take the tenant
identity from the authenticated session; a client-supplied restaurant ID does
not select another tenant.

Roles and their permissions are stored in the existing `roles`,
`permissions`, and `role_permissions` tables. Missing module APIs remain
unimplemented; a 404 for such a route is not a substitute for authorization.

## Request, database, and logging protections

- SQL access uses JDBC prepared statements for user-controlled values.
- Order, invoice/payment, password-change, and restaurant-provisioning flows
  use explicit transactions where multiple writes must succeed together.
- State-changing POST requests validate browser `Origin`; cross-site requests
  without an Origin are rejected when identified by Fetch Metadata.
- CORS allows configured origins with credentials and does not use a wildcard
  origin.
- API errors use bounded generic messages. Structured logs include request
  IDs and event names without request bodies, passwords, session tokens, or SQL
  exception messages. Startup database failures log only the exception type,
  SQL state, and vendor code; startup configuration errors use static
  non-sensitive messages.
- The health endpoint reports readiness without returning database names,
  URLs, or credentials.
- Production configuration requires MariaDB `sslMode=verify-ca` or
  `verify-full`, explicit non-loopback HTTPS CORS origins, and non-empty
  explicit database credentials. After connection, the backend verifies a
  negotiated MariaDB TLS cipher.
- Migration SQL is tokenized with ordinary comments and quoted values handled
  separately; MariaDB executable comments are rejected. Destructive operations
  require a migration-specific approval matching both the version and the
  SHA-256 checksum of the exact file. This is a safeguard, not a substitute
  for reviewing migrations and testing on disposable databases.

## Deployment requirements and known limits

- Set exact HTTPS origins in `DININGOS_ALLOWED_ORIGINS` in production.
- Use TLS and a least-privilege MariaDB account. Configuration validates the
  target schema but does not prevent an operator from configuring an overly
  privileged database user.
- The HTTP listener is loopback-only and relies on a separately configured
  TLS-terminating proxy in production.
- Configure a shared rate limiter before running multiple API instances.
- Password changes do not currently revoke every other active session; add
  explicit session revocation policy before production use.
- SameSite and Origin checks are defense-in-depth, not a replacement for
  HTTPS, browser hardening, or a full deployment threat model.
- Payment routes record manual payments only; they are not a payment gateway.

This phase preserves existing working APIs and adds infrastructure; it does
not implement the missing restaurant/customer modules.
