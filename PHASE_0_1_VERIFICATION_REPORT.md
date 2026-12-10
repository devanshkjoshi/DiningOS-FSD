# DiningOS Phase 0.1 Independent Verification

**Review date:** 2026-12-03  
**Scope:** Independent, read-only review of the Phase 0 repository state and
the database snapshots available in the private session workspace. No
application source, SQL file, database schema, or database record was modified
for this review. No destructive SQL was run.

## Overall result: FAIL

Several core checks pass by source inspection and isolated, database-free
probes: development defaults to `diningos_dev`; test configuration rejects
both protected schemas; protected API handlers use centralized authorization;
tenant-scoped POS services use the authenticated restaurant ID; and health
responses omit database diagnostics.

Phase 1 should **not** begin on the assumption that Phase 0 is independently
verified and production-safe. Two material gaps were found: the migration
destructive-statement guard accepts destructive SQL forms, and production
configuration permits a plaintext MariaDB URL and silently retains development
localhost CORS origins. In addition, the live database and API were unavailable
during this review, so current row counts, DDL, grants, and live endpoint
behavior could not be independently confirmed. No fixes were made.

## 1. Environment isolation — PASS WITH LIMITATIONS

### Verified

- [`AppConfig.fromEnvironment`](backend/src/diningos/AppConfig.java#L69)
  defaults to `development`, whose default URL names `diningos_dev`, and rejects
  any other database name in that environment. Test mode requires an explicit
  URL and rejects both `diningos` and `diningos_dev`.
- Production requires non-blank explicit URL, user, and password and accepts
  only the `diningos` database name. It cannot fall back to the development URL
  or default `root`/empty-password values when required production settings are
  missing.
- [`Database.getConnection`](backend/src/diningos/Database.java#L12) checks
  `SELECT DATABASE()` against the configured database name after connecting.
- Database-independent invocations of the existing
  `testConfiguration` and `testRateLimiter` methods passed. The source checks
  production missing configuration, wrong database targets, and development
  default selection.

### Findings

- The production URL parser validates the JDBC prefix and schema name, but
  does **not** require encrypted MariaDB transport. An in-memory probe
  successfully constructed production configuration with
  `sslMode=disable`. A production deployment can therefore explicitly use a
  plaintext database connection.
- If `DININGOS_ALLOWED_ORIGINS` is absent or blank, production also receives
  the hardcoded localhost development origin list. Production should not
  silently inherit development browser origins.
- Configuration does not enforce a least-privilege database account. An
  operator can explicitly configure a privileged account.
- The Java HTTP listener binds to loopback and uses HTTP. Production therefore
  depends on an external TLS-terminating proxy for browser HTTPS; cookie Secure
  is enabled by production configuration, but HTTPS itself is not configured
  by this server.

Relevant code: [`AppConfig.databaseName`](backend/src/diningos/AppConfig.java#L169),
[`Database.getConnection`](backend/src/diningos/Database.java#L12), and
[`Main.createServer`](backend/src/diningos/Main.java#L27).

## 2. Migration safety — FAIL

### Verified by inspection

- [`MigrationRunner.readMigrations`](backend/src/diningos/MigrationRunner.java#L152)
  accepts versioned filenames, sorts by version, and rejects duplicate
  versions. `schema_migrations.version` is also a primary key.
- [`MigrationRunner.applyMigrations`](backend/src/diningos/MigrationRunner.java#L60)
  rejects checksum mismatches, checks the next version against the recorded
  maximum, executes a migration, and records it only after execution succeeds.
- [`MigrationRunner.markExistingBaseline`](backend/src/diningos/MigrationRunner.java#L102)
  does not execute V1 statements or seed inserts. It creates
  `schema_migrations` if absent, checks existing table definitions and seed
  counts, then records the baseline. This tracking-table creation is a schema
  side effect, distinct from executing the baseline.
- [`verifyBaselineSchema`](backend/src/diningos/MigrationRunner.java#L421)
  compares the baseline table inventory and `SHOW CREATE TABLE` output.
  [`normalizeSql`](backend/src/diningos/MigrationRunner.java#L465) removes
  variable `AUTO_INCREMENT` counters and normalizes whitespace; the existing
  integration suite previously exercised the MariaDB counter difference.
- [`executeMigration`](backend/src/diningos/MigrationRunner.java#L372) calls
  `recordApplied` only after successful execution. A failure is not recorded
  as applied. MariaDB DDL may auto-commit, however, so a failed multi-statement
  migration can leave partial schema changes without a migration record.

### Material safety gap

[`validateStatements`](backend/src/diningos/MigrationRunner.java#L196) checks
only a small set of exact leading strings. A database-free in-memory probe ran
the migration splitter and validator and found both of these were accepted:

- `DELETE\nFROM test_table WHERE id=1`
- `ALTER TABLE test_table DROP COLUMN secret`

Therefore the guard does not reliably reject destructive SQL. The current V1
file contains only its 29 `CREATE TABLE` statements and role/permission seed
inserts, with no `DROP`, `TRUNCATE`, or `DELETE`; this does not make the
validator safe for future migrations.

### Baseline verification limitation

[`verifySeedCounts`](backend/src/diningos/MigrationRunner.java#L472) checks
role, permission, and grant row counts and checks only the `restaurant_admin`
role ID. It does not compare the full expected role names/IDs or exact
role-to-permission assignments. Thus a database with different grants but
matching counts can pass baseline marking. The earlier Phase 0 run recorded
exact grant comparisons, but the live database was unavailable to repeat them
now.

The earlier Phase 0 integration run tested V1 re-application and checksum
mismatch. Duplicate-version filename handling, version gaps, and a deliberately
failed migration were verified only by source inspection in this review, not
by execution.

## 3. Authorization and tenant isolation — PASS FOR IMPLEMENTED ROUTES

### Mounted routes and guards

[`Main.createServer`](backend/src/diningos/Main.java#L27) mounts:

- `GET /api/health` — public readiness endpoint.
- `POST /api/auth/login` — public login.
- `GET /api/auth/me` — session required.
- `POST /api/auth/change-password` — session required.
- `POST /api/auth/logout` — callable without an existing session to revoke it
  if supplied and clear the cookie.
- `GET|POST /api/restaurants` — Super Admin, `platform.manage`, and completed
  password-change requirement.
- `GET /api/dashboard` — Restaurant Admin, `reports.view`, restaurant context,
  and completed password-change requirement.
- `/api/pos/*` recognized routes — Restaurant Admin, route-specific
  `orders.manage` or `billing.manage`, restaurant context, and completed
  password-change requirement.
- Other paths — fallback 404; no business operation.

The four API controllers present in the source are Auth, Dashboard, Restaurant,
and POS. Dashboard, restaurant, and recognized POS business routes call
[`Authorization.requireBusinessAccess`](backend/src/diningos/Authorization.java#L22).
Auth identity routes call `requireSession`; login and health are intentionally
public. No mounted business route was found performing an operation before
its required server-side authorization check.

### Tenant checks

- Controllers pass `Authorization.restaurantId(user)`, derived from the
  authenticated session, into restaurant-scoped services. Request
  `restaurantId` query parameters do not select the tenant.
- POS bootstrap filters restaurant, menu, category, and table queries by that
  value. Order creation checks table ownership and compares each selected
  menu item's restaurant. Order reads/status changes, invoices, and payments
  include restaurant predicates.
- The Phase 0 integration suite contains cross-restaurant read and write
  checks. Those database-backed tests were not rerun in this review because
  MariaDB was unavailable.
- No routes were found for the planned menu/category/staff/QR modules. They
  are absent, not unguarded implemented operations; requests fall through to
  404. Authorization for future endpoints remains unverified.

Relevant implementation: [`POSController.handle`](backend/src/diningos/POSController.java#L14),
[`POSOrderService.create`](backend/src/diningos/POSOrderService.java#L12),
[`POSReadService.detail`](backend/src/diningos/POSReadService.java#L87),
[`POSInvoiceService.detail`](backend/src/diningos/POSInvoiceService.java#L89),
[`POSService.getBootstrapJson`](backend/src/diningos/POSService.java#L9), and
[`RestaurantController.handle`](backend/src/diningos/RestaurantController.java#L12).

## 4. Authentication and session security — PASS WITH LIMITATIONS

- [`AuthService.login`](backend/src/diningos/AuthService.java#L34) normalizes
  email, uses a prepared statement, requires an active user, verifies the
  existing password hash, and records failures for missing, inactive, or
  incorrect accounts. Login returns a common 401 response for invalid and
  inactive accounts.
- [`LoginRateLimiter`](backend/src/diningos/LoginRateLimiter.java) uses a
  process-random HMAC key for email/IP identifiers, a bounded in-memory map,
  configurable failure windows, and progressive temporary cooldowns. The
  in-memory cooldown/reset test passed. The limiter does not coordinate across
  instances and resets on process restart; distributed attempts can evade
  per-process limits.
- Successful login creates a random token and stores only its SHA-256 hash.
  [`AuthService.authenticate`](backend/src/diningos/AuthService.java#L102)
  requires an active user and unexpired session; expiry is 24 hours.
  [`AuthService.logout`](backend/src/diningos/AuthService.java#L158) deletes
  the current session hash.
- [`AuthController.sessionCookie`](backend/src/diningos/AuthController.java#L177)
  sets HttpOnly, configurable SameSite, path and max age; production
  configuration forces Secure. The cookie settings were source-verified; a
  production database-backed login was not run.
- [`ApiResponse.rejectUnsafeMutationOrigin`](backend/src/diningos/ApiResponse.java#L52)
  rejects untrusted supplied Origins and cross-site POSTs identified by
  `Sec-Fetch-Site`. Missing Origin is allowed for non-browser clients unless
  marked cross-site. All currently implemented state-changing API routes use
  POST. This relies on SameSite and browser Fetch Metadata behavior as
  defense-in-depth.
- Password changes do not revoke other sessions for that user. The active
  session remains valid after password change; this is a production session
  revocation policy gap.
- `Main.main` performs expired-session cleanup at startup via
  [`Database.cleanupExpiredSessions`](backend/src/diningos/Database.java#L53).
  This is a database write when the server starts, so production startup is
  intentionally not part of this read-only verification.

## 5. API compatibility — PASS WITH DOCUMENTED BEHAVIOR CHANGES

The pre-Phase-0 contract was taken from the repository's
[backend audit report](BACKEND_AUDIT_REPORT.md#L408) and its endpoint inventory.
No Git history is available in this workspace to produce a byte-for-byte
source diff; older `backup_before_*` files are historical snapshots, not a
verified exact Phase 0 pre-change tree.

The routes, methods, request field names, primary response structures, cookie
name, 24-hour lifetime, HttpOnly, and development SameSite=Lax behavior remain
aligned with that contract. The protected roles remain Restaurant Admin for
dashboard/POS and Super Admin for restaurant management. Phase 0 regression
tests previously reported passing for auth, POS, orders, invoices/payments,
and restaurant provisioning; they could not be rerun against the database in
this review.

Observed changes or compatibility concerns:

1. **Health response intentionally removes diagnostics.** The pre-Phase-0
   success response included database details/version/port. Current
   [`Main.health`](backend/src/diningos/Main.java#L54) returns only
   `{success,api,database}` and a generic disconnected response. Consumers
   relying on the old diagnostic fields will need adjustment.
2. **Password-change enforcement is stricter.** Restaurant routes now reject
   Super Admin accounts with `mustChangePassword`; the prior audit specifically
   found this missing. This is a security correction but changes behavior for
   forced-change accounts.
3. **Permissions are now enforced.** POS routes additionally check database
   permissions (`orders.manage` / `billing.manage`); users with the right role
   but missing grants may now receive 403.
4. **Route handling is stricter.** Exact paths return 404 rather than being
   treated as a context-prefix route. Unsupported methods now include an
   `Allow` header and route-specific OPTIONS method lists.
5. **Login has rate limits and an 8 KiB request cap.** Excess attempts are
   rejected with the same generic invalid-credentials response; oversized
   bodies return 413.
6. **Restaurant creation still returns a one-time generated temporary
   password in its authenticated Super Admin response.** This is an existing
   onboarding response contract, not a log entry. The review did not expose or
   record any credential value.

## 6. Logging and health endpoint — PASS WITH LIMITATIONS

- [`AppLog.error`](backend/src/diningos/AppLog.java#L17) logs request ID,
  method, path, exception type, SQL state, and vendor code; it does not log
  exception messages, bodies, headers, cookies, passwords, tokens, or SQL
  values. Known `AppLog.info` call sites log startup environment/database
  name/loopback address and expired-row count, not credentials or personal
  data.
- [`Main.health`](backend/src/diningos/Main.java#L54) returns only API and
  database connectivity state; it does not return database version, schema
  name, URL, credentials, or driver diagnostics. A database-independent
  route probe confirmed health is separate from route dispatch; its readiness
  response could not be tested live because MariaDB was down.
- Limitation: `Main.main` propagates startup exceptions rather than routing
  them through `AppLog`; the JVM may print driver exception diagnostics to
  stderr. Source does not intentionally log credentials, but startup-failure
  output was not exercised.

## 7. Database safety — NOT VERIFIED LIVE

No process was listening on port 3307 during the review. Read-only MariaDB
commands failed with `ERROR 2002` (connection failure); the API probe also
failed to connect to port 8080. Therefore this review could not independently
confirm current:

- 29-table inventory and exact row counts in `diningos`;
- normalized table DDL or role grants in `diningos`;
- business-table row counts, schema, and V1 stamp in `diningos_dev`.

The private Phase 0 workspace contains saved count, schema, and seed
snapshots; the Phase 0 report records that those checks passed at that earlier
time. Those historical results are not represented here as a fresh
2026-12-03 live verification. This review made no database connections that
succeeded and issued no SQL writes.

## 8. Commands and results

| Command/probe | Result |
|---|---|
| `javac -Xlint:all -cp backend/lib/mariadb-java-client-4.0.0.jar -d <private-session-build> backend/src/diningos/*.java backend/tests/diningos/*.java` | **PASS.** Eight warnings: existing text-block whitespace and exception `serialVersionUID` warnings. Output was written outside the project. |
| In-memory calls to `Phase0IntegrationTests.testConfiguration` and `testRateLimiter` | **PASS.** These do not connect to MariaDB. |
| In-memory production config with `sslMode=disable` and no configured origins | **Finding reproduced:** Secure cookie was true, but configuration accepted plaintext DB transport and included localhost origin defaults. |
| In-memory `MigrationRunner` splitter + validator on `DELETE` with newline and `ALTER TABLE ... DROP COLUMN` | **FAIL reproduced:** both destructive forms were accepted. No SQL was executed. |
| Ephemeral `Main.createServer(0)` route probes | **PASS:** POS bootstrap OPTIONS returned 204 with `GET, OPTIONS`; PUT returned 405 with `Allow: GET, OPTIONS`; unknown POS route returned 404; untrusted-origin login POST returned 403. No database access was required. |
| Read-only MariaDB snapshot comparisons | **UNAVAILABLE:** no listener on 3307; CLI returned `ERROR 2002`. |
| `curl http://127.0.0.1:8080/api/health` | **UNAVAILABLE:** connection refused; no API listener. |
| Database-backed integration suite | **NOT RERUN:** isolated test database was also unavailable. Phase 0's earlier 12-group pass is historical evidence only. |

No Java, SQL, database, or frontend files were modified during verification.
The only repository file created for this task is this report.

## 9. Remaining production blockers and recommendation

1. Strengthen and test migration validation so destructive SQL cannot bypass
   checks through whitespace, comments, or DDL forms such as `ALTER ... DROP`.
   Add isolated tests for duplicate versions, version gaps, and partial
   migration failures.
2. Require explicit production CORS origins rather than localhost defaults.
3. Require and verify encrypted MariaDB transport in production configuration;
   use a least-privilege database account and a documented TLS proxy for the
   HTTP listener.
4. Make baseline verification compare exact role IDs/names and exact permission
   grants, not only row counts plus one role ID.
5. When MariaDB is available, repeat read-only inventory/count/DDL/grant
   comparisons for both protected schemas, then rerun the integration suite
   only against the isolated test database.
6. Decide and document whether password changes should revoke other active
   sessions; ensure startup diagnostics remain sanitized.

**Recommendation: do not approve Phase 1 as safe to begin yet.** The current
Phase 0 protections are a useful foundation, but the migration guard is
bypassable and live database invariance was not independently verified in this
review. Report these findings first; no fixes or later-phase work have been
started. Wait for approval before making changes.
