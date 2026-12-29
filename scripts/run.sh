#!/usr/bin/env bash
# Starts NetroBot from this folder in the background.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
parse_port "$@"

# The first start installs and builds, which can take minutes.
START_TIMEOUT="${START_TIMEOUT:-300}"

if is_netrobot; then
  echo "NetroBot is already running at $URL"
  exit 0
fi
if port_in_use; then
  echo "Port $PORT is used by something else. Choose another one with --port." >&2
  exit 1
fi
if PID="$(started_pid)"; then
  echo "NetroBot is still starting (PID $PID). Log: $LOG_FILE" >&2
  exit 1
fi

umask_before="$(umask)"
umask 077
mkdir -p "$STATE_DIR"
: >"$LOG_FILE"
umask "$umask_before"

cd "$ROOT"
setsid npm start -- --port "$PORT" >"$LOG_FILE" 2>&1 </dev/null &
PID=$!
echo "$PID" >"$PID_FILE"

deadline=$((SECONDS + START_TIMEOUT))
while ((SECONDS < deadline)); do
  if ! kill -0 "$PID" 2>/dev/null; then
    echo "NetroBot exited during startup. Log:" >&2
    tail -n 40 "$LOG_FILE" >&2
    rm -f "$PID_FILE"
    exit 1
  fi
  if is_netrobot; then
    echo "NetroBot is running at $URL (PID $PID). Log: $LOG_FILE"
    exit 0
  fi
  sleep 0.25
done

echo "NetroBot did not start within $START_TIMEOUT seconds, so it was stopped. Log:" >&2
tail -n 40 "$LOG_FILE" >&2
kill -TERM -- "-$PID" 2>/dev/null || true
rm -f "$PID_FILE"
exit 1
