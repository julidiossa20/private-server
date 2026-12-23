#!/usr/bin/env bash
set -euo pipefail

[[ $EUID == 0 ]] || { echo 'Ejecuta con sudo.' >&2; exit 1; }
[[ $# == 1 && -r $1 ]] || { echo 'Indica el Compose de PostgreSQL de prueba.' >&2; exit 1; }
root=/srv/private-server/testing
install -d -m 0755 "$root"
test_dir=$(mktemp -d "$root/postgres.XXXXXXXX")
export PS_TEST_DATA="$test_dir/database"
export PS_TEST_PASSWORD_FILE="$test_dir/test_password"
install -d -m 0700 "$PS_TEST_DATA"
umask 077
openssl rand -base64 32 > "$PS_TEST_PASSWORD_FILE"
# The image reads the file again after dropping root. The path is scoped to this lab.
chmod 0444 "$PS_TEST_PASSWORD_FILE"
project="ps-pg-$(basename "$test_dir" | tr '[:upper:]' '[:lower:]' | tr . -)"
compose=(docker compose -p "$project" -f "$1")
trap '"${compose[@]}" down --timeout 5' EXIT
"${compose[@]}" pull --quiet
"${compose[@]}" up -d --wait --wait-timeout 90
"${compose[@]}" exec -T database psql -v ON_ERROR_STOP=1 -U lab -d lab -qc "CREATE TABLE synthetic (id integer PRIMARY KEY); INSERT INTO synthetic VALUES (42);"
"${compose[@]}" down --timeout 5
"${compose[@]}" up -d --wait --wait-timeout 90
value=$("${compose[@]}" exec -T database psql -v ON_ERROR_STOP=1 -U lab -d lab -Atqc "SELECT id FROM synthetic;")
[[ $value == 42 ]]
"${compose[@]}" exec -T database pg_dump -U lab -d lab -Fc > "$test_dir/lab.dump"
"${compose[@]}" exec -T database createdb -U lab lab_restored
"${compose[@]}" exec -T database pg_restore -e -U lab -d lab_restored < "$test_dir/lab.dump"
value=$("${compose[@]}" exec -T database psql -v ON_ERROR_STOP=1 -U lab -d lab_restored -Atqc "SELECT id FROM synthetic;")
[[ $value == 42 ]]
sha256sum "$test_dir/lab.dump"
printf 'Persistencia y restauración ficticias verificadas en %s\n' "$test_dir"
