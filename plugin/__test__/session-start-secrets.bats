#!/usr/bin/env bats
# session-start-secrets.bats — the one line the SessionStart hook adds when `okfit context` lists the `secrets` check as
# `unavailable` (okfit #434): not checked must never read as clean. Run on both hosts.

load lib/common

SCRIPT=hooks/session-start/orientation.sh

setup() {
	STUB_DIR="$BATS_TEST_TMPDIR/stub"
	PROJECT_DIR="$BATS_TEST_TMPDIR/proj"
	mkdir -p "$STUB_DIR" "$PROJECT_DIR/okf"
}

# _stub_checks checks_json — an envelope whose checks are the given JSON array (null for an older CLI with no such key).
_stub_checks() {
	jq -nc --arg root "$PROJECT_DIR" --argjson checks "$1" \
		'{schema:1,cli_version:"99.0.0",project_root:$root,bundle_root:($root+"/okf"),config_path:($root+"/okfit.toml"),profile:null,profile_requested:"none",index_path:($root+"/okf/index.md"),index_exists:false,actors:{agent:"agent:claude"},types:[],tags:[],trust:null} + (if $checks == null then {} else {checks:$checks} end)' >"$STUB_DIR/context.json"
	cat >"$STUB_DIR/okfit" <<STUB
#!/bin/bash
cat "$STUB_DIR/context.json"
STUB
	chmod +x "$STUB_DIR/okfit"
}

_check() { # status [reason]
	jq -nc --arg s "$1" --arg r "${2:-}" '[{id:"links",status:"implemented"},{id:"secrets",status:$s} + (if $r == "" then {} else {reason:$r} end)]'
}

_run() {
	HOOK_PROJECT_DIR="$PROJECT_DIR" run_hook "$1" "$SCRIPT" "$(hook_fixture SessionStart "{\"source\":\"startup\",\"cwd\":\"$PROJECT_DIR\"}")" \
		OKFIT_CLI_CMD="$STUB_DIR/okfit"
}

@test "an unavailable secrets check adds one line with the reason, on both hosts" {
	_stub_checks "$(_check unavailable "Betterleaks has no build for this platform")"
	for target in $TARGETS; do
		_run "$target"
		assert_hook_exit 0
		one_object
		[[ "$(context_text)" == *"okfit: secrets are not checked here (Betterleaks has no build for this platform), so a file with no finding is not known to be clean; see okf-security."* ]]
		[ "$(context_text | grep -c "secrets are not checked here")" = 1 ]
	done
}

@test "a reason is printed as one bounded line" {
	_stub_checks "$(_check unavailable "one"$'\n'"two $(printf 'z%.0s' {1..400})")"
	_run claude
	[[ "$(context_text)" == *"secrets are not checked here (one two zzz"* ]]
	[ "$(context_text | grep "secrets are not checked here" | wc -c)" -lt 400 ]
}

@test "no line when the check runs, is off, is not listed, or the CLI lists no checks" {
	local json
	for json in "$(_check implemented)" "$(_check disabled-by-config)" '[]' 'null'; do
		_stub_checks "$json"
		for target in $TARGETS; do
			_run "$target"
			assert_hook_exit 0
			[[ "$(context_text)" == *"okfit bundle:"* ]]
			[[ "$(context_text)" != *"secrets are not checked"* ]]
		done
	done
}
