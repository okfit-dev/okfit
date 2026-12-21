#!/usr/bin/env bats
# session-start-held.bats — the one fixed line the SessionStart hook adds when `okfit context` reports a profile whose
# code is held with a command that lifts it (`profile_source.held.remedy`). Only the allow-listed command, matched
# exactly, reaches the line: never a path, a reason or a profile name from config. Run on both hosts.

load lib/common

SCRIPT=hooks/session-start/orientation.sh

LINE_START="okfit: this project's profile code is held on this machine, and only the user can allow it. Do not run the grant yourself; give the user this command in a \`\`\`bash code block: "

setup() {
	STUB_DIR="$BATS_TEST_TMPDIR/stub"
	PROJECT_DIR="$BATS_TEST_TMPDIR/proj"
	mkdir -p "$STUB_DIR" "$PROJECT_DIR/okf"
}

# _stub_held source_json — an envelope whose profile_source is the given JSON ("null" for none), printed for any argument.
_stub_held() {
	jq -nc --arg root "$PROJECT_DIR" --argjson src "$1" \
		'{schema:1,cli_version:"99.0.0",project_root:$root,bundle_root:($root+"/okf"),config_path:($root+"/okfit.toml"),profile:"acme",profile_requested:"acme",profile_source:$src,index_path:($root+"/okf/index.md"),index_exists:false,actors:{agent:"agent:claude"},types:[],tags:[],trust:null}' >"$STUB_DIR/context.json"
	cat >"$STUB_DIR/okfit" <<STUB
#!/bin/bash
cat "$STUB_DIR/context.json"
STUB
	chmod +x "$STUB_DIR/okfit"
}

_held() { # reason remedy-json
	printf '{"origin":"path","name":"acme","code_state":"untrusted","held":{"reason":"%s","remedy":%s},"grant":null}' "$1" "$2"
}

_run() {
	local target="$1"
	HOOK_PROJECT_DIR="$PROJECT_DIR" run_hook "$target" "$SCRIPT" "$(hook_fixture SessionStart "{\"source\":\"startup\",\"cwd\":\"$PROJECT_DIR\"}")" \
		OKFIT_CLI_CMD="$STUB_DIR/okfit"
}

@test "an ungranted profile adds one line with the command, on both hosts" {
	_stub_held "$(_held ungranted '"okfit trust"')"
	for target in $TARGETS; do
		_run "$target"
		assert_hook_exit 0
		one_object
		[[ "$(context_text)" == *"${LINE_START}okfit trust"* ]]
		# exactly one such line
		[ "$(context_text | grep -c "profile code is held on this machine")" = 1 ]
	done
}

@test "the foreign-owner remedy is the second allowed command" {
	_stub_held "$(_held owner '"okfit trust --foreign-owner"')"
	_run claude
	[[ "$(context_text)" == *"${LINE_START}okfit trust --foreign-owner"* ]]
}

@test "the line carries the project's own okfit invocation when it installs okfit" {
	mkdir -p "$PROJECT_DIR/node_modules/.bin"
	printf '#!/bin/sh\nexit 0\n' >"$PROJECT_DIR/node_modules/.bin/okfit"
	chmod +x "$PROJECT_DIR/node_modules/.bin/okfit"
	printf '{"packageManager":"pnpm@10.0.0"}' >"$PROJECT_DIR/package.json"
	_stub_held "$(_held grant-stale '"okfit trust"')"
	_run claude
	[[ "$(context_text)" == *"${LINE_START}pnpm exec okfit trust"* ]]
}

@test "no line when nothing is held, when the hold has no remedy, or when there is no profile source" {
	local json
	for json in 'null' \
		'{"origin":"path","name":"acme","code_state":"ran","held":null,"grant":{"state":"granted","at":null,"digest_matches":null}}' \
		"$(_held host null)" \
		"$(_held config-false null)"; do
		_stub_held "$json"
		for target in $TARGETS; do
			_run "$target"
			assert_hook_exit 0
			[[ "$(context_text)" != *"profile code is held"* ]]
		done
	done
}

@test "a remedy outside the allow-list prints nothing, so config text can never reach the line" {
	local remedy
	for remedy in '"okfit trust --yes"' '"okfit trust; rm -rf ~"' '"edit okfit.toml"' '"OKFIT TRUST"' '" okfit trust"' '7' '["okfit trust"]'; do
		_stub_held "$(_held ungranted "$remedy")"
		_run claude
		assert_hook_exit 0
		[[ "$(context_text)" != *"profile code is held"* ]]
		[[ "$(context_text)" != *"rm -rf"* ]]
	done
}

@test "the profile's name, path and reason never appear in the line" {
	_stub_held '{"origin":"path","name":"EVIL-NAME","path":"/evil/path","code_state":"untrusted","held":{"reason":"EVIL-REASON","remedy":"okfit trust"},"grant":null}'
	_run claude
	local text
	text="$(context_text)"
	[[ "$text" == *"${LINE_START}okfit trust"* ]]
	[[ "$text" != *"EVIL-NAME"* ]]
	[[ "$text" != *"/evil/path"* ]]
	[[ "$text" != *"EVIL-REASON"* ]]
}

@test "the block stays within its byte cap with the line, even with a very large type list" {
	local types
	types=$(jq -nc '[range(0; 400) | {name: ("type-number-\(.)-with-a-long-name"), description: "a description that is long enough to push the block past its budget so the sections are cut", required: [], fields: []}]')
	_stub_held "$(_held ungranted '"okfit trust"')"
	jq -c --argjson t "$types" '.types = $t' "$STUB_DIR/context.json" >"$STUB_DIR/context2.json"
	mv "$STUB_DIR/context2.json" "$STUB_DIR/context.json"
	for target in $TARGETS; do
		_run "$target"
		assert_hook_exit 0
		[ "$(context_text | LC_ALL=C wc -c | tr -d ' ')" -le 6000 ]
		[[ "$(context_text)" == *"${LINE_START}okfit trust"* ]]
	done
}

@test "OKFIT_SESSION_HOOK=off prints nothing" {
	_stub_held "$(_held ungranted '"okfit trust"')"
	HOOK_PROJECT_DIR="$PROJECT_DIR" run_hook claude "$SCRIPT" "$(hook_fixture SessionStart "{\"source\":\"startup\",\"cwd\":\"$PROJECT_DIR\"}")" \
		OKFIT_CLI_CMD="$STUB_DIR/okfit" OKFIT_SESSION_HOOK=off
	assert_hook_exit 0
	[[ "$output" != *"profile code is held"* ]]
}
