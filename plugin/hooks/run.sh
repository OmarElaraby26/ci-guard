#!/bin/sh
# ci-guard hook wrapper. Checks for node, then runs the bundled entrypoint as a
# child (never exec) so the entrypoint can verify its spawn chain.
# usage: run.sh <mode>
if ! command -v node >/dev/null 2>&1; then
  echo "ci-guard: node is required and was not found. Blocking." >&2
  exit 2
fi
here=$(dirname "$0")
CI_GUARD_RUNSH_PID=$$ node "$here/../dist/index.cjs" "$@"
rc=$?
exit $rc
