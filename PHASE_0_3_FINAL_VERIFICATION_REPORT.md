# DiningOS Phase 0.3 Final Verification Report

**Verification date:** 2026-12-03  
**Scope:** Independent live-environment and source review of Phase 0 and Phase 0.2
remediation. No source, configuration, SQL, migration, frontend, session,
seed, or database record was modified.

## 1. Executive summary

**Overall verification: PASS WITH LIMITATIONS**

The current server on port 3307 is reachable, but it exposes only
`information_schema` and `test`; neither protected database is present.
Port 8080 has no listener. Therefore fresh database invariance, live API,
authentication, and database-backed regression checks are not possible in this
environment.

The source-level remediation evidence passes: all Java sources compile with
`-Xlint:all`, migration safety tests pass, and database-independent production
configuration tests pass. The saved baseline is available and is byte-for-byte
identical to the repository migration baseline, but it cannot prove the state
of an absent protected database.

No database write was executed. No MariaDB or backend service was started,
stopped, restarted, or reconfigured.

## 2. Environment status

| Check | Result | Evidence |
|---|---|---|
| MariaDB TCP listener/identity | PASS WITH LIMITATIONS | TCP probe reached MariaDB `10.11.19-MariaDB`, port `3307`, hostname `DEVANSHs-MacBook-Air.local`. |
| Protected database presence | FAIL for this verification | Read-only `SHOW DATABASES` returned only `information_schema` and `test`; `diningos` and `diningos_dev` were absent. |
| Backend listener | NOT RUN | No process listened on 8080; `curl http://127.0.0.1:8080/api/health` refused the connection. |
| Running backend environment/database | NOT RUN | The backend is not running, so current runtime mode and selected schema cannot be observed. |
| Development source isolation | PASS WITH LIMITATIONS | [`AppConfig.fromEnvironment`](backend/src/diningos/AppConfig.java#L74) defaults development to `diningos_dev` and rejects another development database name. This was database-independently tested. |
| Production source isolation | PASS WITH LIMITATIONS | Production requires explicit URL, user, password, `diningos`, secure JDBC SSL mode, and explicit origins in [`AppConfig`](backend/src/diningos/AppConfig.java#L74). No live production process was available to validate runtime values. |
| Test database isolation | PASS WITH LIMITATIONS | Test mode rejects `diningos` and `diningos_dev`. The generic `test` schema is empty, but no identity/credential evidence established it as a safe, approved disposable fixture. |

No `DININGOS_*` environment variables were exposed or printed. Credentials
were not included in any command or report.

**Sanitized live output:**

```text
MariaDB server: 10.11.19-MariaDB
MariaDB port: 3307
Visible databases: information_schema, test
Test table count: 0
HTTP 8080: connection refused
```

The server probe was read-only and did not select or alter either protected
database.

## 3. Original database invariance

**Result: NOT RUN**

The original `diningos` database is absent from the currently reachable
MariaDB server. Therefore no fresh inspection could compare:

- 29-table inventory;
- table DDL, keys, indexes, constraints, and collations;
- per-table row counts;
- role and permission grants;
- restaurant/settings seed data;
- user-role relationships.

### Available baseline evidence

The private saved baseline at
`~/.copilot/session-state/64cc073b-2506-46aa-84dc-b63c1ab0f87a/files/db-backups/V1__baseline.sql`
is present and contains 29 `CREATE TABLE` statements.

The repository baseline
[`V1__baseline.sql`](database/migrations/V1__baseline.sql) also contains 29
statements. Their SHA-256 digests are identical:

```text
72436d4595d55de98ddd1c957d488dcbd186917029b8888a40f64bbf42361beb
```

This is evidence that the saved and repository baseline files agree. It is not
evidence that `diningos` has not changed. It must not be represented as fresh
database verification.

## 4. Development database verification

**Result: NOT RUN**

`diningos_dev` is absent from the reachable MariaDB server. Fresh schema,
row-count, seed, and relationship checks could not be performed.

Source review confirms the development default and explicit URL rules target
`diningos_dev`, and development rejects `diningos`. Runtime redirection from
the absent backend cannot be observed.

## 5. Migration safety

**Result: PASS WITH LIMITATIONS**

### Source evidence

- [`MigrationRunner.readMigrations`](backend/src/diningos/MigrationRunner.java#L220)
  validates filenames, sorts versions, and rejects duplicate versions.
- [`applyMigrations`](backend/src/diningos/MigrationRunner.java#L90) calculates
  the next expected version and rejects gaps.
- Applied migrations are matched by version and checksum before execution:
  [`verifyAppliedMigrations`](backend/src/diningos/MigrationRunner.java#L637).
- `executeMigration` executes statements transactionally and
  [`recordApplied`](backend/src/diningos/MigrationRunner.java#L708) runs only
  after execution succeeds.
- Destructive SQL is classified by a tokenizer and statement analysis in
  [`isDestructiveStatement`](backend/src/diningos/MigrationRunner.java#L279).
- Executable MariaDB comments are rejected in
  [`isExecutableComment`](backend/src/diningos/MigrationRunner.java#L384).
- Destructive approval is parsed as `V<version>` plus a lowercase 64-character
  SHA-256 in [`parseApproval`](backend/src/diningos/MigrationRunner.java#L402).
- Approval is validated against the exact file version and checksum before
  application. No global bypass or generic wildcard approval exists.

### Executed source-level tests

Command:

```sh
javac -Xlint:all -cp backend/lib/mariadb-java-client-4.0.0.jar \
  -d <private-session-build> \
  backend/src/diningos/*.java backend/tests/diningos/*.java
java -ea -cp <private-session-build>:backend/lib/mariadb-java-client-4.0.0.jar \
  diningos.MigrationRunnerTests
```

Result:

```text
PASS: non-destructive SQL variants
PASS: destructive SQL variants
PASS: executable SQL comments rejected
PASS: exact version and SHA-256 approvals
RESULT: 4 migration guard tests passed.
```

Exit code: **0**.

Test coverage includes `DELETE` across line/comment boundaries, mixed case,
`ALTER TABLE DROP/MODIFY/CHANGE/RENAME`, `DROP/TRUNCATE/REPLACE/RENAME`,
ordinary comments, executable comments, safe `ADD`/`UPDATE`/`DROP DEFAULT`,
and exact version/checksum mismatch behavior.

No migration was executed against MariaDB.

### Remaining limitation

MariaDB DDL can auto-commit, so a failed multi-statement migration may leave
partial DDL despite not inserting `schema_migrations`. This is documented in
[`MIGRATIONS.md`](MIGRATIONS.md). Live disposable-database migration failure
and rollback behavior was not executed.

## 6. Authentication and authorization

**Result: NOT RUN**, with source-level PASS WITH LIMITATIONS evidence

The backend port is unavailable and no protected accounts or sessions exist
in a reachable database. It would be unsafe to test login or reset state
against unknown data.

The source review found:

- Centralized session and business authorization in
  [`Authorization.java`](backend/src/diningos/Authorization.java#L7);
- Mandatory password-change enforcement;
- Role and database-permission checks;
- Restaurant identity derived from `UserSession.restaurantId`, not a frontend
  restaurant parameter;
- 24-hour session expiration and server-side token hashing;
- HttpOnly session cookie, configurable SameSite, and production Secure flag;
- Process-local login limiter;
- Password-change behavior that does not revoke other sessions;
- Logout deletes only the supplied session token.

These controls remain source-level findings only. Live login, logout,
expiration, cookie, cross-tenant, lockout, cleanup, and last-seen checks were
not executed.

## 7. API and security verification

**Result: PASS WITH LIMITATIONS**

### Source evidence

- Health is a narrow readiness response and does not return database
  version, schema, credentials, URL, or driver details:
  [`Main.health`](backend/src/diningos/Main.java#L54).
- Startup/database and health failures use generic API responses and
  redacted structured logs:
  [`AppLog`](backend/src/diningos/AppLog.java).
- CORS and credential behavior use configured exact origins:
  [`ApiResponse`](backend/src/diningos/ApiResponse.java).
- POST requests with a disallowed Origin are rejected, and
  `Sec-Fetch-Site: cross-site` is rejected:
  [`rejectUnsafeMutationOrigin`](backend/src/diningos/ApiResponse.java#L52).
- Unsupported HTTP methods receive 405 and an `Allow` header.
- Production requires explicit HTTPS origins and rejects wildcard, localhost,
  loopback, paths, queries, fragments, and userinfo:
  [`isSecureProductionOrigin`](backend/src/diningos/AppConfig.java#L243).
- Production requires `verify-ca` or `verify-full` and database connection
  setup verifies a non-empty MariaDB `Ssl_cipher`:
  [`verifySecureTransport`](backend/src/diningos/Database.java#L51).
- The session cookie is HttpOnly and sets Secure in production:
  [`sessionCookie`](backend/src/diningos/AuthController.java#L177).

### Executed database-independent configuration test

Command:

```sh
java -ea -cp <private-session-build>:backend/lib/mariadb-java-client-4.0.0.jar \
  diningos.Phase0IntegrationTests --configuration-only
```

Result:

```text
PASS: configuration isolation
RESULT: 1 database-independent test groups passed.
```

Exit code: **0**.

Live health, live CORS, live Secure-cookie, live route-method, and live TLS
behavior remain **NOT RUN** because the API is absent.

## 8. Regression test results

### Full test script execution

Command:

```sh
cd backend
./test.sh
```

Exit code: **2**.

Actual output:

```text
PASS: non-destructive SQL variants
PASS: destructive SQL variants
PASS: executable SQL comments rejected
PASS: exact version and SHA-256 approvals
RESULT: 4 migration guard tests passed.
Set DININGOS_ENV=test before running the backend integration tests.
EXIT_CODE=2
```

### Counts

| Category | Count |
|---|---:|
| Migration guard test groups passed | 4 |
| Database-independent configuration test groups passed | 1 |
| Java backend source compilation passed | 1 |
| Integration test groups executed | 0 |
| Integration test groups failed | 0 |
| Integration test groups not run | 12 |
| Live API checks executed | 0 |
| Live database invariance checks executed | 0 |

The 12 unrun integration groups are:

1. configuration isolation;
2. rate limiter cooldown/reset;
3. health and exact routes;
4. migration integrity/idempotence;
5. authentication/cookie session;
6. password-change enforcement;
7. dashboard role/tenant isolation;
8. POS bootstrap/order validation;
9. orders/status/table state;
10. invoices/manual payments;
11. Super Admin restaurant provisioning;
12. CSRF origin/unsupported methods.

The configuration isolation group was subsequently run directly and passed.

### Why the complete suite was not run

No test environment variables were configured. The generic `test` schema is
empty and no existing disposable schema could be positively identified. The
test runner refuses `diningos` and `diningos_dev`, but it cannot establish
that `test` is an approved disposable fixture. Writing to it was therefore
not attempted.

## 9. Tests not run and reasons

- Original `diningos` table/row/DDL/grant verification — protected schema
  absent.
- `diningos_dev` verification — protected clone absent.
- Live API health and route compatibility — port 8080 down.
- Live login/logout/session/cookie/rate-limit checks — backend and test users
  unavailable.
- Live tenant-isolation and cross-tenant writes — no protected database and
  no approved disposable fixture.
- Migration application/checksum/duplicate/ordering against MariaDB — no
  approved disposable migration database.
- Live TLS and production Secure-cookie checks — no production process/config.
- Database-backed integration suite — no isolated, migrated, credentialed
  disposable database identity.
- Protected database read-only SQL — both schemas absent, as determined by
  `SHOW DATABASES`.

## 10. Remaining risks and blockers

1. Final database invariance cannot be signed off until `diningos` is restored
   or made available with read-only access and compared against the saved
   baseline.
2. `diningos_dev` must be available for fresh clone verification.
3. The backend must be available for live health/API/auth/CORS/cookie checks.
4. An already-existing, positively identified disposable test database and
   credentials are required for the complete integration suite.
5. The production runtime configuration and TLS endpoint have not been
   observed, so secure transport and explicit origins are source-verification
   findings only.
6. Login rate limiting remains process-local and session revocation remains
   incomplete across password changes.
7. DDL migration partial-commit behavior needs disposable-database testing
   before destructive migration sign-off.

## 11. Evidence commands

Sanitized commands executed:

```sh
lsof -nP -iTCP:3307 -sTCP:LISTEN
lsof -nP -iTCP:8080 -sTCP:LISTEN
curl -sS --max-time 3 -i http://127.0.0.1:8080/api/health
/Applications/XAMPP/xamppfiles/bin/mysql \
  --protocol=tcp -h127.0.0.1 -P3307 --connect-timeout=3 \
  -NBe 'SELECT VERSION(), @@port, @@hostname'
/Applications/XAMPP/xamppfiles/bin/mysql \
  --protocol=tcp -h127.0.0.1 -P3307 --connect-timeout=3 \
  -NBe 'SHOW DATABASES'
/Applications/XAMPP/xamppfiles/bin/mysql \
  --protocol=tcp -h127.0.0.1 -P3307 --connect-timeout=3 \
  -NBe "SELECT COUNT(*) FROM information_schema.TABLES \
        WHERE TABLE_SCHEMA='test'"
grep -c '^CREATE TABLE' database/migrations/V1__baseline.sql
grep -c '^CREATE TABLE' <saved-baseline-path>
sha256sum database/migrations/V1__baseline.sql <saved-baseline-path>
javac -Xlint:all -cp backend/lib/mariadb-java-client-4.0.0.jar \
  -d <private-session-build> \
  backend/src/diningos/*.java backend/tests/diningos/*.java
java -ea -cp <private-session-build>:backend/lib/mariadb-java-client-4.0.0.jar \
  diningos.MigrationRunnerTests
java -ea -cp <private-session-build>:backend/lib/mariadb-java-client-4.0.0.jar \
  diningos.Phase0IntegrationTests --configuration-only
cd backend && ./test.sh
```

No credentials, passwords, cookies, tokens, personal data, or SQL result
values were printed.

## 12. Final recommendation

The remediation source is coherent and database-independent checks pass.
However, the protected databases and backend are unavailable, and no approved
disposable test database is present. The requirement for independent live
verification is therefore not satisfied.

**Final decision: PASS WITH LIMITATIONS — ADDITIONAL VERIFICATION REQUIRED**

Do not start Phase 1 until a separate verification run confirms:

1. both protected schemas and fresh baseline invariance;
2. the running backend environment and database selection;
3. live API/auth/authorization/CORS behavior;
4. migration behavior against a positively identified disposable test database;
5. the complete existing integration suite.
