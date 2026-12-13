#!/usr/bin/env bash
# Stop the throwaway Nextcloud started by start.sh. The install, data and env are kept (RESET=1 ./start.sh wipes them).
set -uo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
PIDFILE="$DIR/run/php.pid"
pid="$(cat "$PIDFILE" 2>/dev/null || true)"
if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then kill "$pid"; echo "[nextcloud/stop.sh] stopped"; else echo "[nextcloud/stop.sh] not running"; fi
rm -f "$PIDFILE"
