#!/usr/bin/env bash
# Idempotent launcher for a throwaway Nextcloud used by the WebDAV sync tests (test/sync.test.mjs).
#
#   ./start.sh          start (or keep running) on http://127.0.0.1:9300 with PHP's built-in server
#   RESET=1 ./start.sh  wipe the install and data first
#
# Needs php 8.2+ with sqlite3, pdo_sqlite, gd, intl, mbstring, xml, zip, curl. Downloads Nextcloud once (~250 MB).
# Writes ./env (SHIORI_DAV_URL / USER / TOKEN / NAME); run the tests with SHIORI_DAV_ENV=test/nextcloud/env.
# PHP's built-in server never compresses, so this does NOT show what Nextcloud on Apache does to ETags
# (-gzip): test/fakedav.mjs gzipEtag covers that.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)" # -P: Nextcloud refuses a data path through a symlink
VERSION="${NC_VERSION:-35.0.4}"
PORT="${NC_PORT:-9300}"
BASE="http://127.0.0.1:$PORT"
APP="$DIR/server"
DATA="$DIR/data"
RUN="$DIR/run"
ENVFILE="$DIR/env"
PIDFILE="$RUN/php.pid"
log() { echo "[nextcloud/start.sh] $*"; }

if [ "${RESET:-}" = 1 ]; then "$DIR/stop.sh" || true; rm -rf "$APP" "$DATA" "$RUN" "$ENVFILE"; fi
mkdir -p "$RUN"

if [ ! -f "$APP/occ" ]; then
  log "downloading Nextcloud $VERSION"
  curl -fsSL -o "$RUN/nc.tar.bz2" "https://download.nextcloud.com/server/releases/nextcloud-$VERSION.tar.bz2"
  tar xjf "$RUN/nc.tar.bz2" -C "$RUN" && mv "$RUN/nextcloud" "$APP" && rm -f "$RUN/nc.tar.bz2"
fi
occ() { php -d memory_limit=1G "$APP/occ" "$@"; }

if ! occ status 2>/dev/null | grep -q 'installed: true'; then
  log "installing (SQLite)"
  occ maintenance:install --database=sqlite --admin-user=admin --admin-pass="admin-$RANDOM-$RANDOM" --data-dir="$DATA" >/dev/null
  occ config:system:set trusted_domains 1 --value="127.0.0.1:$PORT" >/dev/null
fi
# the tests log in with a wrong password on purpose: without this, Nextcloud soon answers 429 to every login
occ config:app:set bruteForce whitelist_1 --value=127.0.0.1/32 >/dev/null

is_running() { [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; }
if ! is_running; then
  setsid bash -c 'echo $$ > "$1"; shift; exec "$@"' _ "$PIDFILE" php -d memory_limit=1G -S "127.0.0.1:$PORT" -t "$APP" >>"$RUN/server.log" 2>&1 </dev/null &
fi

# --- test user + app password (reuse the one in ./env while it still works) ---
answers() { curl --noproxy '*' -s -o /dev/null -w '%{http_code}' -X PROPFIND -H 'Depth: 0' -u "shiori:$1" "$BASE/remote.php/dav/files/shiori/"; }
for i in $(seq 1 40); do code="$(curl --noproxy '*' -s -o /dev/null -w '%{http_code}' "$BASE/status.php" || true)"; [ "$code" = 200 ] && break; sleep 0.5; done
[ "$code" = 200 ] || { log "server did not come up (see $RUN/server.log)"; exit 1; }
tok=""
[ -f "$ENVFILE" ] && tok="$(sed -n 's/^SHIORI_DAV_TOKEN="\(.*\)"$/\1/p' "$ENVFILE")"
if [ -z "$tok" ] || [ "$(answers "$tok")" != 207 ]; then
  export OC_PASS="user-$RANDOM-$RANDOM-$RANDOM"
  occ user:info shiori >/dev/null 2>&1 || occ user:add --password-from-env shiori >/dev/null
  occ user:resetpassword --password-from-env shiori >/dev/null
  tok="$(occ user:add-app-password --password-from-env shiori | tail -n 1)"
fi
[ "$(answers "$tok")" = 207 ] || { log "the app password does not work"; exit 1; }
umask 077
printf 'SHIORI_DAV_NAME=nextcloud\nSHIORI_DAV_URL=%s/remote.php/dav/files/shiori/\nSHIORI_DAV_USER=shiori\nSHIORI_DAV_TOKEN="%s"\n' "$BASE" "$tok" > "$ENVFILE"
log "ready: $BASE (pid $(cat "$PIDFILE")); wrote $ENVFILE"
