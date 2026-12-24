# DiningOS Phase 0.2 Security Remediation Report

**Scope:** Remediate verified Phase 0.1 blockers only. No Phase 1 functionality
was started. No frontend or database files were changed, and no SQL was run
against `diningos` or `diningos_dev`.

## Overall result: PASS WITH LIMITATIONS

The migration guard and production configuration findings have been addressed
and their database-independent checks pass. The earlier authorization and
tenant-isolation implementation was reviewed and remains present. Live
database, API, and database-backed integration verification is **BLOCKED**:
MariaDB on port 3307 and the API on port 8080 were unavailable before changes
began. No services were started and no protected database was accessed.

The source is ready for another independent Phase 0 verification. Phase 1
should wait until that review and the required live, read-only database checks
can be completed.

## Findings and remediation

### Migration SQL validation — remediated

**Root cause:** The previous validator checked a few exact statement prefixes.
It did not classify `DELETE` split by a newline/comment or destructive
`ALTER TABLE` clauses such as `DROP COLUMN`.

**Changes:**

- [`MigrationRunner.java`](backend/src/diningos/MigrationRunner.java#L279)
  now tokenizes SQL words, quoted values/identifiers, symbols, and ordinary
  comments before classifying operations. Matching is case-insensitive and
  independent of whitespace or line breaks. MariaDB executable comments
  (`/*!...*/` and `/*M!...*/`) are rejected rather than ignored.
- The guard detects `DROP`, `TRUNCATE`, `DELETE`, `REPLACE`, `RENAME`, calls
  and dynamic execution, destructive routine bodies, `WITH ... DELETE`, and
  destructive `ALTER TABLE` operations, including `DROP`, `MODIFY`, `CHANGE`,
  and `RENAME`. It permits safe `ADD`, `UPDATE` transformations, and
  `ALTER COLUMN ... DROP DEFAULT` without blanket-blocking those SQL forms.
- [`MigrationRunner.applyMigrations`](backend/src/diningos/MigrationRunner.java#L90)
  rejects destructive migrations by default. The opt-in approval must match
  the exact migration version and lowercase SHA-256 checksum. The approval is
  validated against the current file, applies to one migration only, and
  cannot authorize a different checksum/version or an already-applied
  migration. The existing apply-then-record ordering remains: a rejected or
  failed migration is not recorded as applied.
- [`migrate.sh`](backend/migrate.sh) validates and forwards the explicit
  `apply --approve-destructive V<version> <sha256>` form. No global
  destructive-migration switch was added.
- [`MigrationRunnerTests.java`](backend/tests/diningos/MigrationRunnerTests.java)
  covers destructive and safe statements, case/whitespace/multiline and
  comments, executable comments, exact approval matching, and non-destructive
  `ALTER`/`UPDATE` cases.

The SQL analysis is intentionally a focused migration guard, not a complete
MariaDB parser. Migrations still require review and testing against a
disposable schema. MariaDB DDL may auto-commit; a failed migration can leave
partial DDL even though it is not recorded.

### Production configuration and startup diagnostics — remediated

**Root cause:** Production previously accepted `sslMode=disable` and inherited
localhost CORS defaults when no origin list was supplied. Startup database
errors could also surface driver exception details.

**Changes:**

- [`AppConfig.fromEnvironment`](backend/src/diningos/AppConfig.java#L74)
  still resolves development to `diningos_dev` and test mode still rejects
  both `diningos` and `diningos_dev`.
- Production requires an explicit URL targeting `diningos`, non-empty
  explicit database credentials, exactly one `sslMode=verify-ca` or
  `sslMode=verify-full` setting, and explicit CORS origins.
- Production CORS origins must be HTTPS origins with a non-loopback,
  non-localhost host. Wildcards, paths, query/fragment/userinfo, and implicit
  localhost defaults are rejected. The existing credentialed CORS behavior is
  retained.
- [`Database.getConnection`](backend/src/diningos/Database.java#L12) confirms
  the selected schema and checks the MariaDB session `Ssl_cipher` for a
  negotiated TLS cipher in production.
- [`Main.main`](backend/src/diningos/Main.java#L11) reports configuration
  errors without printing configured values and uses a generic database
  startup failure message. [`AppLog.startupError`](backend/src/diningos/AppLog.java#L46)
  records exception type, SQL state, and vendor code but not the exception
  message or connection details.

Configuration validation is covered by the isolated configuration test group.
The runtime TLS-cipher check was not verified against a live MariaDB server.

### Authorization and tenant boundaries — reviewed, no regression found

The reviewed code was not changed in this remediation:

- [`Authorization.requireBusinessAccess`](backend/src/diningos/Authorization.java#L22)
  still enforces a valid session, mandatory password change, role,
  restaurant-context, and permission requirements.
- [`POSController.handle`](backend/src/diningos/POSController.java#L45)
  still requires Restaurant Admin authorization; its dispatch obtains tenant
  identity through `Authorization.restaurantId(user)` rather than trusting a
  request parameter.
- [`DashboardController.handle`](backend/src/diningos/DashboardController.java#L29)
  still requires Restaurant Admin and `reports.view`, and uses the
  authenticated restaurant identity.
- [`RestaurantController.handle`](backend/src/diningos/RestaurantController.java#L31)
  still requires Super Admin and `platform.manage`.
- [`AuthController`](backend/src/diningos/AuthController.java) retains its
  existing session checks for identity/password operations and logout
  behavior.

This is a source review only. Existing database-backed role, cross-restaurant
read/write, session, and password-change integration tests were not rerun
because the isolated test database was unavailable.

## Files changed

Application and migration tooling:

- `backend/src/diningos/AppConfig.java`
- `backend/src/diningos/Database.java`
- `backend/src/diningos/AppLog.java`
- `backend/src/diningos/Main.java`
- `backend/src/diningos/MigrationRunner.java`
- `backend/migrate.sh`

Tests:

- `backend/tests/diningos/MigrationRunnerTests.java` (new)
- `backend/tests/diningos/Phase0IntegrationTests.java`
- `backend/test.sh`

Documentation:

- `MIGRATIONS.md`
- `DATABASE_ENVIRONMENTS.md`
- `SECURITY_ARCHITECTURE.md`
- `BACKEND_TESTING.md`

Deliverable:

- `PHASE_0_2_REMEDIATION_REPORT.md`

No frontend, schema, seed, or database files were changed.

## Commands and actual results

| Command/check | Result |
|---|---|
| `javac -Xlint:all -cp backend/lib/mariadb-java-client-4.0.0.jar -d <private-session-build> backend/src/diningos/*.java backend/tests/diningos/*.java` | **PASS.** Final compile succeeded with 8 warnings in existing POS sources: one text-block whitespace warning and seven missing `serialVersionUID` warnings. No build output was written under the project. |
| `java -ea -cp <private-session-build>:backend/lib/mariadb-java-client-4.0.0.jar diningos.MigrationRunnerTests` | **PASS.** Four groups passed: safe statements, destructive variants, executable-comment rejection, and exact migration approval. |
| `java -ea -cp <private-session-build>:backend/lib/mariadb-java-client-4.0.0.jar diningos.Phase0IntegrationTests --configuration-only` | **PASS.** One database-independent configuration-isolation group passed. It covered development default, production credentials/TLS/origins, unsafe origins, and test-schema rejection. |
| `bash -n backend/migrate.sh` | **PASS.** Shell syntax valid. |
| Malformed `migrate.sh apply --approve-destructive ...` invocation | **PASS.** Invalid version was rejected with usage status 2 before database access. |
| First compile during editing | **FAIL, corrected.** Two misplaced method-closing braces in the in-progress `Database.java` and `MigrationRunner.java` edits caused compiler errors. Both were corrected; the final full compile above passed. |
| First configuration-only test attempt | **FAIL, corrected.** A test intended to verify production rejection of `diningos_dev` mistakenly supplied a `diningos` URL. The fixture was corrected, then the full configuration-only group passed. |
| `backend/test.sh` / database-backed Phase 0 integration suite | **BLOCKED / NOT RUN.** MariaDB was unavailable and no isolated migrated test schema could be used. The suite was not pointed at either protected database. |
| Live `/api/health`, auth, tenant-isolation, or TLS checks | **BLOCKED / NOT RUN.** API port 8080 and MariaDB port 3307 were unavailable at the initial environment check. No service was started. |
| Protected-database comparison or migration application | **NOT RUN.** No database connection or SQL was issued during this remediation. |

## API compatibility and remaining risks

- No API controller request/response contract, cookie name/attributes, session
  lifetime, route, or role grant was intentionally changed. Production
  configuration is deliberately stricter and may require deployment
  environment updates.
- Login throttling remains process-local, resets on restart, and is not shared
  across multiple application instances.
- Password changes do not currently revoke all other active sessions.
- Production still requires a separately configured TLS-terminating proxy for
  the loopback-bound HTTP listener and a least-privilege MariaDB account.
- The new secure-transport check is source-verified but awaits confirmation
  against the deployed MariaDB Connector/J/server combination.
- No live baseline/schema/count/grant comparison was possible. Historical
  Phase 0 snapshots do not establish the current state of either database.
- The migration lexer is narrower than a full MariaDB parser; review remains
  mandatory, and DDL failure can leave partial changes.

## Recommendation

**Ready for another independent Phase 0 verification: yes.** Re-run source
checks and database-independent tests, then repeat the read-only protected
database comparisons and the full integration suite against a disposable test
schema when the required services are available. Do not begin Phase 1 until
that independent verification confirms the live database invariants and
production TLS behavior.
