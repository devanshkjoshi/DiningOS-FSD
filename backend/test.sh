#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

JAR=$(find lib -maxdepth 1 -name 'mariadb-java-client-*.jar' -print -quit)
if [ -z "$JAR" ]; then
  echo "MariaDB JDBC driver missing. Add mariadb-java-client-<version>.jar to backend/lib/" >&2
  exit 1
fi

mkdir -p out
javac -cp "$JAR" -d out src/diningos/*.java tests/diningos/*.java
java -ea -cp "out:$JAR" diningos.MigrationRunnerTests

if [ "${DININGOS_ENV:-}" != "test" ]; then
  echo "Set DININGOS_ENV=test before running the backend integration tests." >&2
  exit 2
fi
if [ -z "${DININGOS_DB_URL:-}" ]; then
  echo "Set DININGOS_DB_URL to an isolated, migrated test database." >&2
  exit 2
fi

java -ea -cp "out:$JAR" diningos.Phase0IntegrationTests
