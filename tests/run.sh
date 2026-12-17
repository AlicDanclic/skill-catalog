#!/usr/bin/env bash
# Standalone test runner for the skill-catalog extension.
#
# Requirements:
#   - Node >= 22.6 (for --experimental-strip-types / type stripping)
#   - the `pi` CLI installed, so @earendil-works/pi-tui can be resolved
#
# Usage:
#   bash tests/run.sh            # all suites
#   bash tests/run.sh select     # one suite by name
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
if [ "${1:-}" = "typecheck" ]; then
	node "$ROOT/tests/typecheck.mjs"
	exit $?
fi
PI_BIN=$(command -v pi || true)
if [ -z "$PI_BIN" ]; then
	echo "pi CLI not found in PATH; install it or set PI_BIN" >&2
	exit 1
fi

# /usr/bin/pi -> .../pi-coding-agent/dist/bundle/cli.js, so the package root is
# two levels above dist/bundle.
PI_PKG=$(cd "$(dirname "$(readlink -f "$PI_BIN")")/../.." && pwd)
PI_TUI_ENTRY=$(node -e "console.log(require.resolve('@earendil-works/pi-tui', { paths: ['$PI_PKG'] }))")
export PI_TUI_ENTRY

case "${1:-all}" in
	all) SUITES=("select.test.ts" "disable.test.ts" "lock.test.ts" "fetch.e2e.ts" "index.integration.ts") ;;
	select) SUITES=("select.test.ts") ;;
	disable) SUITES=("disable.test.ts") ;;
	lock) SUITES=("lock.test.ts") ;;
	fetch) SUITES=("fetch.e2e.ts") ;;
	offline)
		export SKIP_NETWORK=1
		SUITES=("select.test.ts" "disable.test.ts" "lock.test.ts" "fetch.e2e.ts" "index.integration.ts")
		;;
	index) SUITES=("index.integration.ts") ;;
	*)
		echo "Unknown suite: $1 (all|offline|select|disable|lock|fetch|index)" >&2
		exit 2
		;;
esac

cd "$ROOT"
STATUS=0
for suite in "${SUITES[@]}"; do
	[ -f "tests/$suite" ] || continue
	echo "── $suite"
	if ! node --experimental-strip-types --no-warnings \
		--import "$ROOT/tests/register.mjs" "tests/$suite"; then
		STATUS=1
	fi
done
exit "$STATUS"
