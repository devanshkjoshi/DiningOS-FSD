#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [ -f "load-dev-env.sh" ]; then
  # shellcheck disable=SC1091
  . ./load-dev-env.sh
fi
mkdir -p out
JAR=$(find lib -maxdepth 1 -name 'mariadb-java-client-*.jar' -print -quit)
if [ -z "$JAR" ]; then
  echo "MariaDB JDBC driver missing. Add mariadb-java-client-<version>.jar to backend/lib/"
  exit 1
fi
javac -cp "$JAR" -d out src/diningos/*.java
java -cp "out:$JAR" diningos.Main
