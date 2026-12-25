#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js is required." >&2
  exit 1
fi

if ! command -v javac >/dev/null 2>&1 || ! command -v java >/dev/null 2>&1; then
  echo "Error: JDK 17+ (javac and java) is required for the JDBC connector." >&2
  exit 1
fi

JAR="$(ls -1 lib/mariadb-java-client-*.jar 2>/dev/null | head -n 1 || true)"
if [ -z "$JAR" ]; then
  echo "Error: MariaDB JDBC driver missing in backend/lib/." >&2
  exit 1
fi

rm -rf out
mkdir -p out

javac -Xlint:all -d out java/JdbcConnector.java

for file in src/*.js tests/*.js; do
  node --check "$file"
done

echo "Build succeeded (Node.js backend + Java JDBC connector)."
