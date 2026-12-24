#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

JAR=$(find lib -maxdepth 1 -name 'mariadb-java-client-*.jar' -print -quit)
if [ -z "$JAR" ]; then
  echo "MariaDB JDBC driver missing in backend/lib/" >&2
  exit 1
fi

mkdir -p out
javac -cp "$JAR" -d out java/JdbcConnector.java
exec node src/seed-super-admin.js
