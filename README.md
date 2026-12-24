# DiningOS Java Connector

DiningOS uses a **Node.js (JavaScript)** backend server (`backend/src/`) paired
with a minimal **Java 17 MariaDB JDBC Connector** (`backend/java/JdbcConnector.java`)
for MariaDB access. The frontend remains HTML, Bootstrap, CSS, and vanilla
JavaScript; this architecture keeps all application, routing, auth, billing,
migration, and test logic in JavaScript while using Java solely for JDBC connectivity.

## Requirements

- Node.js 18+ (tested on Node 26)
- JDK 17
- XAMPP MariaDB on port 3307
- MariaDB Connector/J in `backend/lib/`
- A verified `diningos_dev` database for local development

## Database safety

The application defaults to `DININGOS_ENV=development`, which connects only to
`diningos_dev`. It will not use the original `diningos` schema in development.
Production requires explicit connection variables and targets `diningos`;
tests require an explicit isolated database name other than `diningos` or
`diningos_dev`.

Configure credentials in the process environment. Do not put database
passwords in source files or command history. See
[DATABASE_ENVIRONMENTS.md](./DATABASE_ENVIRONMENTS.md).

## Start the API

From `backend/`:

```sh
./run.sh
```

The API listens on port 8080 by default. Check
`http://127.0.0.1:8080/api/health`; the health response does not return database
credentials or schema details.

## Migrations

Migration commands are restricted to development or test databases. V1 is a
baseline for the verified existing schema and does not contain live restaurant
or user records. Follow [MIGRATIONS.md](./MIGRATIONS.md) before applying or
baseline-stamping a database.

## Tests

The integration suite runs against an isolated, already migrated test schema.
It does not create or drop databases. See [BACKEND_TESTING.md](./BACKEND_TESTING.md).

## Security notes

Authentication uses PBKDF2-HMAC-SHA256 password hashes, random server-side
sessions, and an HttpOnly `DININGOS_SESSION` cookie. Authorization is enforced
in the Java API. Review [SECURITY_ARCHITECTURE.md](./SECURITY_ARCHITECTURE.md)
before deployment.
