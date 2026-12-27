#!/usr/bin/env bash
# Stops the NetroBot that runs from this folder. Other programs are left alone.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
parse_port "$@"

# What to signal: the whole group run.sh started, or else a NetroBot from this
# folder that was started another way. Looked up afresh before every signal.
targets() {
  local pid
  if pid="$(started_pid)"; then
    echo "-$pid"
    return
  fi
  for pid in $(listeners); do
    if runs_here "$pid" 'scripts/start\.mjs|apps/cli/dist/index\.js'; then echo "$pid"; fi
  done
}

found="$(targets)"
if [[ -z "$found" ]]; then
  if port_in_use; then
    echo "Port $PORT is used by something that was not started from $ROOT. Left it running." >&2
    exit 1
  fi
  rm -f "$PID_FILE"
  echo "NetroBot is not running on port $PORT."
  exit 0
fi

echo "Stopping NetroBot on port $PORT..."
for target in $found; do kill -TERM -- "$target" 2>/dev/null || true; done

for attempt in $(seq 1 60); do
  if [[ -z "$(targets)" ]] && ! port_in_use; then
    rm -f "$PID_FILE"
    echo "NetroBot is stopped."
    exit 0
  fi
  # Ten seconds to finish its work, then force it.
  if ((attempt == 40)); then
    for target in $(targets); do kill -KILL -- "$target" 2>/dev/null || true; done
  fi
  sleep 0.25
done

echo "Port $PORT is still in use." >&2
exit 1
