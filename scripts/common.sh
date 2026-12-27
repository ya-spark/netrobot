# Shared by run.sh, stop.sh and restart.sh. Linux only: it uses /proc, ss and setsid.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# Private to this user, unlike /tmp.
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/netrobot"

# Sets PORT, PID_FILE and LOG_FILE from: nothing, PORT, or --port PORT.
parse_port() {
  local usage="Usage: ${0##*/} [--port PORT]"
  PORT="${PORT:-4310}"
  if [[ "${1:-}" == "--port" ]]; then
    [[ $# -eq 2 ]] || { echo "$usage" >&2; exit 2; }
    PORT="$2"
  elif [[ $# -eq 1 ]]; then
    PORT="$1"
  elif [[ $# -gt 1 ]]; then
    echo "$usage" >&2
    exit 2
  fi
  if [[ ! "$PORT" =~ ^[1-9][0-9]{0,4}$ ]] || ((PORT > 65535)); then
    echo "Invalid port: $PORT" >&2
    exit 2
  fi
  URL="http://127.0.0.1:$PORT"
  PID_FILE="$STATE_DIR/$PORT.pid"
  LOG_FILE="$STATE_DIR/$PORT.log"
}

is_netrobot() {
  curl -fsS --max-time 2 "$URL/api/status" 2>/dev/null | grep -q '"name":"NetroBot"'
}

port_in_use() {
  [[ -n "$(ss -H -ltn "sport = :$PORT")" ]]
}

# The processes listening on the port that this user is allowed to see.
listeners() {
  ss -H -ltnp "sport = :$PORT" | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u || true
}

# True if the process runs from this folder and its command line matches.
runs_here() {
  local pid="$1" pattern="$2"
  [[ "$(readlink "/proc/$pid/cwd" 2>/dev/null)" == "$ROOT" ]] &&
    { tr '\0' ' ' <"/proc/$pid/cmdline"; } 2>/dev/null | grep -Eq -- "$pattern"
}

# Prints the process run.sh started for this port, if it is still that process.
started_pid() {
  local pid
  [[ -f "$PID_FILE" ]] || return 1
  pid="$(<"$PID_FILE")"
  [[ "$pid" =~ ^[0-9]+$ ]] &&
    runs_here "$pid" "(npm start|scripts/start\.mjs).*--port $PORT( |\$)" &&
    echo "$pid"
}
