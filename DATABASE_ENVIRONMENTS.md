# Database Environments

DiningOS uses the existing MariaDB database and JDBC driver. The selected
database is validated both from configuration and after connecting.

## Development

- `DININGOS_ENV=development` is the default.
- The default JDBC URL targets `diningos_dev` on `127.0.0.1:3307`.
- An explicitly configured URL must still target the `diningos_dev` schema.
- Configure `DININGOS_DB_USER` and `DININGOS_DB_PASSWORD` as environment
  variables when the local MariaDB account requires them.

Do not use the original `diningos` schema for development. The development
schema was created from a verified backup and marked against V1.

## Production

Set all of the following explicitly:

- `DININGOS_ENV=production`
- `DININGOS_DB_URL` (MariaDB JDBC URL naming `diningos`, with
  `sslMode=verify-ca` or `sslMode=verify-full`)
- `DININGOS_DB_USER`
- `DININGOS_DB_PASSWORD`

`sslMode=disable`, missing or duplicate `sslMode`, and weaker/unverified
transport modes are rejected. Each production connection also checks that
MariaDB reports a negotiated TLS cipher. The production cookie is always
Secure.

Configure `DININGOS_ALLOWED_ORIGINS` explicitly with comma-separated HTTPS
origins only (scheme and host, optional port). Localhost, loopback addresses,
paths, wildcard origins, and implicit development defaults are rejected.
Credentialed CORS must use exact origins. Use a least-privilege application
account. The Java HTTP listener remains loopback-bound HTTP; deploy it behind a
TLS-terminating proxy.

## Tests

Set `DININGOS_ENV=test` and an explicit `DININGOS_DB_URL` naming a separate
test schema. The test environment rejects `diningos` and `diningos_dev`.
`backend/test.sh` requires a migrated test schema and never creates or drops a
database.

## Related settings

- `DININGOS_API_PORT`: API port; default `8080`.
- `DININGOS_ALLOWED_ORIGINS`: comma-separated exact origins.
- `DININGOS_COOKIE_SAME_SITE`: `Lax` (default) or `Strict`.
- `DININGOS_COOKIE_SECURE`: optional Secure-cookie override outside production.
- `DININGOS_LOGIN_MAX_FAILURES`: threshold; default `5`.
- `DININGOS_LOGIN_WINDOW_MINUTES`: failure window; default `15`.
- `DININGOS_LOGIN_LOCK_MINUTES`: initial cooldown; default `1`.
- `DININGOS_LOGIN_MAX_LOCK_MINUTES`: maximum cooldown; default `15`.

Never commit credentials or include them in logs. Prefer a deployment secret
manager or protected environment injection.
