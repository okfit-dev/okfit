#!/usr/bin/env bash
# monitors/settle.sh — the settle monitor. A long-lived process the host starts with the plugin: while okfit pull
# requests are in flight it polls `okfit bundles settle --remote-only --format json` and prints one fixed-text line when
# something changes that the agent should act on. settle.mjs does the work; this launcher finds node and the project,
# hands the user's NODE_OPTIONS to the CLI instead of to node, proves the script loads (`--probe`), then execs it.
#
# IMPORTANT: stdout is the notification channel, one line per notification. Nothing here may write to it, and the
# monitor's own diagnostics go nowhere a model reads. A missing node or the kill switch ends the script quietly; a
# script node cannot load ends it with one line on stderr.

case "$0" in
*/*) dir="${0%/*}" ;;
*) dir="." ;;
esac

# Kill switch, as in the hooks (exact string `off`).
[ "${OKFIT_HOOKS:-}" = off ] && exit 0
command -v node >/dev/null 2>&1 || exit 0
[ -f "$dir/settle.mjs" ] || exit 0

# The project directory as pluginfinity's monitor library resolves it (CLAUDE_PROJECT_DIR, else the git root, else the
# working directory); the monitor runs from there. A subshell keeps the library's trap and functions out of this process.
if [ -r "$dir/../lib/pluginfinity/monitor.sh" ]; then
	project=$(
		_pf_lib_dir="$dir/../lib/pluginfinity"
		# shellcheck source=/dev/null
		. "$_pf_lib_dir/monitor.sh" && monitor_project_dir
	) 2>/dev/null || project=""
	[ -z "$project" ] || cd "$project" 2>/dev/null || true
fi

# A user's NODE_OPTIONS may import a module this plugin does not ship (a loader, a preload), which ends node before the
# monitor starts and, with stderr discarded, leaves no monitor and no word why. The monitor needs none of it.
# The CLI the monitor runs still gets it, through OKFIT_HOST_NODE_OPTIONS (see childEnv in src/settle-monitor/main.ts).
# The carrier is this launcher's own: one inherited from the host is dropped first, so it can never stand in for a
# NODE_OPTIONS the user did not set.
unset OKFIT_HOST_NODE_OPTIONS
if [ -n "${NODE_OPTIONS+x}" ]; then
	OKFIT_HOST_NODE_OPTIONS=$NODE_OPTIONS
	export OKFIT_HOST_NODE_OPTIONS
	unset NODE_OPTIONS
fi

# Prove that node can load the script before it takes over this process: `--probe` loads the module and exits 0. A script
# it cannot load costs one line on stderr (never stdout, which is the notification channel) and the monitor ends.
node "$dir/settle.mjs" --probe >/dev/null 2>&1 || {
	rc=$?
	echo "okfit: the settle monitor could not start: node exited $rc loading monitors/settle.mjs" >&2
	exit "$rc"
}

# exec: node receives the host's SIGTERM itself and stops its child before it exits.
exec node "$dir/settle.mjs" 2>/dev/null
