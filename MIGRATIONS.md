# Database Migrations

`database/migrations/V1__baseline.sql` captures the verified existing 29-table
application schema and its role/permission seeds. It intentionally excludes
live restaurants, users, and other business data. `schema_migrations` is
created and owned by the runner, so a migrated database has that additional
tracking table.

## Commands

Run from `backend/`:

```sh
./migrate.sh apply
./migrate.sh apply --approve-destructive V7 <sha256>
./migrate.sh mark-baseline
```

`apply` is for an empty isolated development or test schema. It validates
version order, checksums, and existing baseline schemas; a database already
stamped with the same migration is safe to verify again.

`mark-baseline` is development-only. It verifies all expected table
definitions and the exact role/permission seed counts before recording V1. It
does not apply V1 DDL to an existing schema.

Migrations are refused in production and when the selected schema is
`diningos`. Do not edit an applied migration; add a new version instead.
MariaDB DDL may auto-commit, so after a partial migration failure, diagnose the
isolated schema and use a newly prepared disposable schema rather than trying
an ad hoc reset.

The baseline verifier ignores table-level `AUTO_INCREMENT` counters because
they change as rows are inserted; it still compares the table definition,
constraints, indexes, and character set/collation. Migration application uses
a MariaDB advisory lock and stores SHA-256 file checksums.

## Destructive migration approval

The runner tokenizes migration SQL, ignoring ordinary comments and quoted
strings, and rejects MariaDB executable comments. It detects destructive
operations including `DROP`, `TRUNCATE`, `DELETE`, `REPLACE`, `RENAME`, and
destructive `ALTER TABLE` clauses such as `DROP`, `MODIFY`, and `CHANGE`.
Formatting, case, and ordinary comments do not bypass the check. Safe
`ALTER TABLE ... ADD` operations, `UPDATE` transformations, and
`ALTER COLUMN ... DROP DEFAULT` do not require destructive approval.

Destructive migrations are rejected by default. To approve one, compute the
SHA-256 checksum of that exact migration file and supply both its version and
the lowercase checksum:

```sh
shasum -a 256 ../database/migrations/V7__example.sql
./migrate.sh apply --approve-destructive V7 <lowercase-sha256>
```

Approval applies only to that migration version and exact file contents. A
changed checksum, missing version, already-applied migration, or non-
destructive target is rejected. Approve each destructive migration separately.
Review and test migrations on a disposable schema before granting approval;
MariaDB DDL may auto-commit, and a failed multi-statement migration can leave
partial DDL even though it is not recorded as applied.
