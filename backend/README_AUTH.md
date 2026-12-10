# DiningOS Authentication

## Existing authentication API

- `POST /api/auth/login` accepts URL-encoded `email` and `password`, and sets
  the `DININGOS_SESSION` cookie.
- `GET /api/auth/me` returns the authenticated user, role, permissions, and
  mandatory-password-change state.
- `POST /api/auth/change-password` validates the current password and updates
  the password hash.
- `POST /api/auth/logout` revokes the current server-side session and clears
  the cookie.

Passwords use the existing PBKDF2-HMAC-SHA256 implementation. Session tokens
are cryptographically random; only their SHA-256 hashes are stored in MariaDB.
Sessions expire after 24 hours. Cookies are HttpOnly and SameSite=Lax; the
production environment always adds Secure.

Login failures are rate-limited in process memory. Limits are configurable;
the limiter is not shared across instances and resets on process restart.
Expired sessions are cleaned when the API starts.

## Local setup

Keep the MariaDB JDBC driver in `backend/lib/`. Configure the database through
environment variables as described in
[DATABASE_ENVIRONMENTS.md](../DATABASE_ENVIRONMENTS.md). The default
development target is `diningos_dev`, not `diningos`.

Run `./seed-super-admin.sh` from a secure terminal only when an initial account
is required. The utility prompts for the password without echoing it and stores
only the hash. Treat this as a privileged database operation.

Run `./run.sh` to start the API. Serve the existing frontend through the
configured web origin and set `DININGOS_ALLOWED_ORIGINS` for the deployment.
Do not expose the API publicly over plain HTTP.

See [SECURITY_ARCHITECTURE.md](../SECURITY_ARCHITECTURE.md) for role checks,
tenant isolation, request protections, and known limitations.
