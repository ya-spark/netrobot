#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
parse_port "$@"

"$ROOT/scripts/stop.sh" --port "$PORT"
exec "$ROOT/scripts/run.sh" --port "$PORT"
