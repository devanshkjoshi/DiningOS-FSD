# Backend Testing

## Prepare an isolated test schema

Create a new, empty MariaDB schema only after verifying that the chosen name is
unused. Do not point tests at `diningos` or `diningos_dev`.

```sh
cd backend
export DININGOS_ENV=test
export DININGOS_DB_URL='jdbc:mariadb://127.0.0.1:3307/diningos_test?sslMode=disable'
export DININGOS_DB_USER
export DININGOS_DB_PASSWORD
./migrate.sh apply
```

Inject the user and password using your platform's protected
environment/secret mechanism before running these commands; avoid putting real
passwords in shell history. The `diningos_test` example is a name only and
must be confirmed absent before creation.

## Compile and run

```sh
cd backend
DININGOS_ENV=test ./test.sh
```

The URL, user, and password remain available from the environment in the same
shell. Tests require the V1 schema to be present and will fail closed if the
configured environment is not test or the target is a protected database.
The suite creates uniquely prefixed temporary rows and removes them in a
`finally` cleanup; it does not create or drop a database.

The integration suite covers configuration isolation, limiter behavior,
health and exact routes, migration checksums/idempotence, authentication and
cookies, expired-session cleanup, password-change enforcement, dashboard and
POS roles/tenant isolation, order transactions/status transitions, invoices
and manual payments, Super Admin provisioning, CORS origin checks, OPTIONS,
and unsupported methods.

Tests start the Node.js HTTP server (`createServer()`) on an ephemeral local port
and communicate with MariaDB through `backend/java/JdbcConnector.java`. They do
not restart or modify a separately running API process.

## Database-independent remediation checks

Run only the migration guard and offline configuration/billing/route checks.
These commands do not connect to MariaDB:

```sh
cd backend
node tests/migration-runner.test.js
node tests/integration.test.js --configuration-only
```

The integration test entry point otherwise requires a separately provisioned,
migrated disposable test schema. It refuses to use `diningos` or
`diningos_dev`; never point it at either protected database.
