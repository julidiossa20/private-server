#!/usr/bin/env bash
# Builds the Linux platform bundle used by install.sh and by the independent updater.
# Usage: build-bundle.sh OUTPUT_DIRECTORY   (run from any directory; requires Node 24 and npm)
# Optional environment: RELEASE_REPOSITORY, RELEASE_BRANCH, RELEASE_COMMIT, RELEASE_SOURCE (ci|manual|server).
set -euo pipefail
umask 022

fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# == 1 ]] || fail 'Uso: build-bundle.sh DIRECTORIO_DE_SALIDA'
root=$(cd "$(dirname "$0")/../.." && pwd)
mkdir -p "$1"
output=$(cd "$1" && pwd)
commit=${RELEASE_COMMIT:-$(git -C "$root" rev-parse HEAD)}
repository=${RELEASE_REPOSITORY:-julidiossa20/private-server}
branch=${RELEASE_BRANCH:-$(git -C "$root" rev-parse --abbrev-ref HEAD)}
source=${RELEASE_SOURCE:-manual}
[[ $commit =~ ^[a-f0-9]{40}$ ]] || fail 'Revisión no válida.'
[[ $source == ci || $source == manual || $source == server ]] || fail 'Origen de la versión no válido.'
[[ $(node -p 'process.versions.node.split(".")[0]') == 24 ]] || fail 'Usa Node 24.'

stage=$(mktemp -d "$output/.stage.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
(cd "$root" && npm run build)
cp "$root/package.json" "$root/package-lock.json" "$stage/"
(cd "$stage" && npm ci --omit=dev --ignore-scripts --no-fund --no-audit)
cp -R "$root/apps/admin-api/dist" "$stage/api"
cp -R "$root/apps/admin-web/dist" "$stage/web"
cp -R "$root/infrastructure" "$stage/infrastructure"
install -d "$stage/guide"
cp "$root/PRIVATE-SERVER.md" "$stage/guide/"
cp -R "$root/templates" "$stage/guide/templates"
install -d "$stage/scripts"
install -m 0755 "$root/scripts/install/install.sh" "$stage/scripts/install.sh"
version=$(node -p 'require(process.argv[1]).version' "$root/package.json")
built=$(date -u +%Y-%m-%dT%H:%M:%SZ)
cat > "$stage/release.json" <<JSON
{
  "repository": "$repository",
  "branch": "$branch",
  "commit": "$commit",
  "version": "$version",
  "builtAt": "$built",
  "source": "$source"
}
JSON
# Symbolic links are rejected by the updater; npm may create them under node_modules/.bin.
find "$stage" -type l -delete
name="private-server-$commit.tar.gz"
tar --create --gzip --owner=0 --group=0 --numeric-owner --sort=name --mtime="$built" \
    --file "$output/$name" --directory "$stage" .
sha=$(sha256sum "$output/$name" | cut -d' ' -f1)
size=$(stat -c %s "$output/$name")
cat > "$output/release-manifest.json" <<JSON
{
  "schema": 1,
  "repository": "$repository",
  "branch": "$branch",
  "commit": "$commit",
  "version": "$version",
  "builtAt": "$built",
  "node": "$(node -p 'process.versions.node')",
  "artifact": { "name": "$name", "sha256": "$sha", "size": $size }
}
JSON
printf '%s  %s\n' "$sha" "$name" > "$output/$name.sha256"
printf '%s\n' "$output/$name"
