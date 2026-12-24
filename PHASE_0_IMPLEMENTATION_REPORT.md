# Backend Phase 0 Implementation Report

## Scope

Phase 0 establishes safe environment separation, migration tracking, security
foundations, and regression coverage while preserving the existing Java 17,
HttpServer, JDBC, and MariaDB architecture. No frontend or database schema
work for new product modules was performed.

## Implemented

- Added `AppConfig` with explicit development, test, and production targets.
  Development defaults to `diningos_dev`; test refuses both protected schemas;
  production requires explicit connection settings and targets `diningos`.
- Added centralized authorization helpers, sanitized request-ID logging, and
  bounded in-memory login throttling.
- Hardened connection checks, cookie/CORS/error helpers, exact route/method
  handling, role/permission/password-change checks, health output, and auth
  session timestamps while retaining the existing authentication and business
  APIs.
- Added the migration runner and V1 schema/seed baseline, plus migration/test
  scripts and environment, migration, security, and testing documentation.
- Added HTTP/JDBC regression coverage for the existing API and migration
  behavior.

## Database safety status

- Original `diningos`: no writes or migrations were performed during Phase 0.
  Final verification found its row counts and normalized table DDL unchanged
  from the saved snapshots. Role/permission seed snapshots are retained in the
  private session workspace.
- `diningos_dev`: created earlier from the verified backup; original table
  definitions, counts, and seed relationships were checked before the V1
  tracking stamp. V1 adds only the runner-owned `schema_migrations` table.
- `diningos_p0_test_64cc073b`: isolated test schema created from V1. The
  integration suite's uniquely prefixed fixtures were cleaned after execution.
- A private backup remains in the session workspace. Treat it and verification
  outputs as sensitive.

## Verification

Executed:

1. `javac -Xlint:all -cp backend/lib/mariadb-java-client-4.0.0.jar -d <private-session-build> backend/src/diningos/*.java backend/tests/diningos/*.java`
   - Passed.
   - Eight warnings remain: one existing text-block whitespace warning and
     serial-version warnings on exception types.
2. `DININGOS_ENV=test ... java -ea ... diningos.Phase0IntegrationTests`
   - Passed: 12 test groups covering configuration isolation, login limiting,
     health/routes, migration checksums/idempotence, authentication/sessions,
     forced password changes, dashboard/POS authorization and tenant scope,
     order lifecycle/transactions, invoices/manual payments, restaurant
     provisioning, CORS, OPTIONS, and 405 behavior.
3. Migration application to the isolated test schema:
   - Passed: V1 applied.
   - Repeat application and schema verification passed in the regression suite.
4. The integration server ran on an ephemeral local port. `/api/health`
   returned readiness without database details. Existing auth, dashboard,
   POS, order, invoice/payment, and restaurant-provisioning tests passed.
5. Final MariaDB read-only checks:
   - Passed: original `diningos` row counts matched the saved 29-table
     snapshot.
   - Passed: normalized `mariadb-dump --no-data` table definitions for
     `diningos` matched the saved DDL snapshot.
   - Passed: `diningos_dev` row counts matched its saved clone baseline.
   - Passed: test users and restaurants with the suite's fixture prefix were
     absent after cleanup.
6. `./migrate.sh mark-baseline` succeeded against `diningos_dev`, and
   `./migrate.sh apply` succeeded idempotently against the isolated test schema.

## Findings and remaining work

- The first expanded migration check exposed that comparing table DDL verbatim
  treated changing MariaDB `AUTO_INCREMENT` counters as schema drift. The
  verifier now ignores only those runtime counters and still checks the
  remaining table definitions; the repeated baseline verification passed.
- The first HTTP test run found the Java test client's cookie jar did not send
  the session cookie as expected. The harness now explicitly sends the
  response cookie; the API session lookup then passed.
- An initial script invocation from the repository root returned “No such
  file”; rerunning from `backend/` passed. The scripts are intentionally
  relative to that directory.
- The test suite uses a custom cookie handler to send the session cookie
  explicitly; the API's Set-Cookie attributes and server-side session lookup
  are both checked.
- Login throttling is in-process and not shared across multiple instances.
- Password changes do not yet revoke all other active sessions.
- Production deployment still needs exact HTTPS CORS origins, TLS, a
  least-privilege MariaDB user, and operational secret management.
- Most Restaurant Admin and Customer QR modules remain unsupported by the
  backend and are outside Phase 0.
- The separately running fixed-port API process was not restarted or used for
  verification; HTTP checks used the current source on an ephemeral port
  against the isolated test schema.

No backend expansion beyond Phase 0 should begin until this report is reviewed
and approved.
