#!/usr/bin/env bats
# pre-tool-use-guard.bats — covers hooks/pre-tool-use/guard.sh, the PreToolUse
# hook that denies a write into a read-only checkout before it lands, run from
# builds/<target>/ through pluginfinity's run_hook on Claude Code and Copilot.
# The bundled guard.mjs does the deciding; these tests prove the wrapper maps
# each host's tool names onto it and answers in each host's deny shape.

load lib/common

SCRIPT=hooks/pre-tool-use/guard.sh

setup() {
	STUB_DIR="$BATS_TEST_TMPDIR/stub"
	RO="$(mkdir -p "$BATS_TEST_TMPDIR/ro" && cd "$BATS_TEST_TMPDIR/ro" && pwd -P)"
	RW="$(mkdir -p "$BATS_TEST_TMPDIR/rw" && cd "$BATS_TEST_TMPDIR/rw" && pwd -P)"
	PROJECT="$(_pf_project_dir)"
	mkdir -p "$STUB_DIR" "$BATS_TEST_TMPDIR/tmp"
	# The guard caches under the OS temp directory; give each test its own.
	export TMPDIR="$BATS_TEST_TMPDIR/tmp"
	_stub_cli
}

# _stub_cli — a CLI whose `context` prints one read-only and one read-write
# checkout and counts its own invocations.
_stub_cli() {
	cat >"$STUB_DIR/okfit" <<STUB
#!/bin/bash
echo x >>"$STUB_DIR/calls"
printf '%s\n' '{"project_root":"$PROJECT","cli_version":"1.0.0","config_sources":[],"checkouts":[{"name":"shared","path":"$RO","access":"read"},{"name":"mine","path":"$RW","access":"read-write"}],"bundles":[]}'
STUB
	chmod +x "$STUB_DIR/okfit"
}

# _calls — how many times the stub ran.
_calls() {
	if [ -f "$STUB_DIR/calls" ]; then wc -l <"$STUB_DIR/calls" | tr -d ' '; else echo 0; fi
}

# _claude_input tool tool_input_json — a Claude-shaped PreToolUse input.
_claude_input() {
	hook_fixture PreToolUse "$(jq -nc --arg t "$1" --argjson i "$2" '{tool_name: $t, tool_input: $i, cwd: "'"$PROJECT"'"}')"
}

# _copilot_input tool tool_args_json — Copilot's own spelling: toolName and toolArgs.
_copilot_input() {
	local file="$BATS_TEST_TMPDIR/copilot-$RANDOM.json"
	jq -nc --arg t "$1" --argjson a "$2" '{sessionId: "test-session", cwd: "'"$PROJECT"'", toolName: $t, toolArgs: ($a | tojson)}' >"$file"
	printf '%s\n' "$file"
}

# _run target fixture [VAR=value...]
_run() {
	local target="$1" fixture="$2"
	shift 2
	HOOK_PROJECT_DIR="$PROJECT" run_hook "$target" "$SCRIPT" "$fixture" OKFIT_CLI_CMD="$STUB_DIR/okfit" TMPDIR="$TMPDIR" "$@"
}

# assert_denied target path — the last run denied in the host's shape, and
# the reason opens with the exact first line.
assert_denied() {
	local target="$1" path="$2" reason
	if [ "$target" = claude ]; then
		assert_hook_json '.hookSpecificOutput.permissionDecision' deny
		reason=$(printf '%s' "$output" | jq -r '.hookSpecificOutput.permissionDecisionReason')
	else
		assert_hook_json '.permissionDecision' deny
		reason=$(printf '%s' "$output" | jq -r '.permissionDecisionReason')
	fi
	[ "$(printf '%s\n' "$reason" | head -n 1)" = "okfit: refusing to write ${path}." ] || {
		echo "reason: $reason" >&2
		return 1
	}
}

@test "denies a Write into a read-only checkout" {
	for target in $TARGETS; do
		_run "$target" "$(_claude_input Write "$(jq -nc --arg p "$RO/a.md" '{file_path: $p, content: "x"}')")"
		assert_hook_exit 0
		assert_denied "$target" "$RO/a.md"
	done
}

@test "denies an Edit into a read-only checkout" {
	for target in $TARGETS; do
		_run "$target" "$(_claude_input Edit "$(jq -nc --arg p "$RO/a.md" '{file_path: $p, old_string: "a", new_string: "b"}')")"
		assert_denied "$target" "$RO/a.md"
	done
}

@test "denies a MultiEdit into a read-only checkout" {
	for target in $TARGETS; do
		_run "$target" "$(_claude_input MultiEdit "$(jq -nc --arg p "$RO/a.md" '{file_path: $p, edits: []}')")"
		assert_denied "$target" "$RO/a.md"
	done
}

@test "denies a NotebookEdit into a read-only checkout (Claude)" {
	_run claude "$(_claude_input NotebookEdit "$(jq -nc --arg p "$RO/n.ipynb" '{notebook_path: $p, new_source: "x"}')")"
	assert_denied claude "$RO/n.ipynb"
}

@test "denies a Bash redirect into a read-only checkout" {
	for target in $TARGETS; do
		_run "$target" "$(_claude_input Bash "$(jq -nc --arg c "echo hi > $RO/a.md" '{command: $c}')")"
		assert_denied "$target" "$RO/a.md"
	done
}

@test "denies Copilot's own tool names: create, edit and bash with a path key" {
	_run copilot "$(_copilot_input create "$(jq -nc --arg p "$RO/a.md" '{path: $p, file_text: "x"}')")"
	assert_denied copilot "$RO/a.md"
	_run copilot "$(_copilot_input edit "$(jq -nc --arg p "$RO/a.md" '{path: $p, old_str: "a", new_str: "b"}')")"
	assert_denied copilot "$RO/a.md"
	_run copilot "$(_copilot_input bash "$(jq -nc --arg c "echo hi > $RO/a.md" '{command: $c}')")"
	assert_denied copilot "$RO/a.md"
}

@test "denies Copilot's apply_patch and str_replace_editor writes, and allows a view (#548)" {
	local patch
	patch=$(printf '*** Begin Patch\n*** Add File: %s\n+x\n*** End Patch\n' "$RO/a.md")
	_run copilot "$(_copilot_input apply_patch "$(jq -nc --arg p "$patch" '{input: $p}')")"
	assert_denied copilot "$RO/a.md"
	_run copilot "$(_copilot_input apply_patch "$(jq -nc --arg p "$patch" '{patch: $p}')")"
	assert_denied copilot "$RO/a.md"
	_run copilot "$(_copilot_input apply_patch "$(jq -nc --arg p "$patch" '$p')")"
	assert_denied copilot "$RO/a.md"
	for command in create str_replace insert; do
		_run copilot "$(_copilot_input str_replace_editor "$(jq -nc --arg p "$RO/a.md" --arg c "$command" '{command: $c, path: $p}')")"
		assert_denied copilot "$RO/a.md"
	done
	_run copilot "$(_copilot_input str_replace_editor "$(jq -nc --arg p "$RO/a.md" '{command: "view", path: $p}')")"
	assert_hook_noop
}

@test "the matcher covers Copilot's apply_patch and str_replace_editor (#548)" {
	local target
	for target in $TARGETS; do
		find "$PLUGIN_DIR/builds/$target" -name hooks.json -exec grep -l 'apply_patch|str_replace_editor' {} + | grep -q .
	done
}

@test "allows a Write into a read-write checkout and a Bash read of a read-only one" {
	for target in $TARGETS; do
		_run "$target" "$(_claude_input Write "$(jq -nc --arg p "$RW/a.md" '{file_path: $p, content: "x"}')")"
		assert_hook_noop
		_run "$target" "$(_claude_input Bash "$(jq -nc --arg c "cat $RO/a.md" '{command: $c}')")"
		assert_hook_noop
	done
}

@test "ignores a tool it does not handle without calling the CLI" {
	for target in $TARGETS; do
		_run "$target" "$(_claude_input Read "$(jq -nc --arg p "$RO/a.md" '{file_path: $p}')")"
		assert_hook_noop
	done
	[ "$(_calls)" = 0 ]
}

@test "allows with a stderr line when the CLI exits 1" {
	printf '#!/bin/bash\nexit 1\n' >"$STUB_DIR/okfit"
	for target in $TARGETS; do
		rm -rf "$TMPDIR" && mkdir -p "$TMPDIR"
		_run "$target" "$(_claude_input Write "$(jq -nc --arg p "$RO/a.md" '{file_path: $p, content: "x"}')")"
		assert_hook_noop
		[[ "$stderr" == "okfit: "* ]]
	done
}

@test "allows with a stderr line when node is missing" {
	local bin="$BATS_TEST_TMPDIR/bin"
	mkdir -p "$bin"
	barebin "$bin" jq
	for target in $TARGETS; do
		_run "$target" "$(_claude_input Write "$(jq -nc --arg p "$RO/a.md" '{file_path: $p, content: "x"}')")" PATH="$bin"
		assert_hook_noop
		[ "$stderr" = "okfit: Node.js not found; the access guard is allowing this call." ]
	done
}

@test "a second call is answered from the cache without running the CLI again" {
	for target in $TARGETS; do
		rm -rf "$STUB_DIR/calls" "$BATS_TEST_TMPDIR/tmp"
		mkdir -p "$BATS_TEST_TMPDIR/tmp"
		_run "$target" "$(_claude_input Write "$(jq -nc --arg p "$RO/a.md" '{file_path: $p, content: "x"}')")"
		assert_denied "$target" "$RO/a.md"
		[ "$(_calls)" = 1 ]
		_run "$target" "$(_claude_input Write "$(jq -nc --arg p "$RO/b.md" '{file_path: $p, content: "x"}')")"
		assert_denied "$target" "$RO/b.md"
		[ "$(_calls)" = 1 ]
	done
}

# _big_bash_fixture size tail — a PreToolUse Bash input whose command is `: ` +
# size filler characters + tail. Built with printf and head so no value ever
# travels as a process argument, even in the test.
_big_bash_fixture() {
	local file="$BATS_TEST_TMPDIR/big-$RANDOM.json"
	{
		printf '{"session_id":"test-session","hook_event_name":"PreToolUse","cwd":"%s","tool_name":"Bash","tool_input":{"command":": ' "$PROJECT"
		head -c "$1" /dev/zero | tr '\0' a
		printf '%s"}}' "$2"
	} >"$file"
	printf '%s\n' "$file"
}

# 300000 is the brief's size; 1500000 is over macOS's whole 1 MB argument limit, so a
# value passed as a process argument fails here as it does on Linux from 128 KB.
@test "a 300000- and a 1500000-character Bash command are denied as too complex before the CLI runs, without aborting (over the parse limit)" {
	local reason
	for target in $TARGETS; do
		for size in 300000 1500000; do
			rm -rf "$STUB_DIR/calls" "$TMPDIR" && mkdir -p "$TMPDIR"
			_run "$target" "$(_big_bash_fixture "$size" "; echo hi > $RW/a.md")"
			assert_hook_exit 0
			if [ "$target" = claude ]; then
				assert_hook_json '.hookSpecificOutput.permissionDecision' deny
				reason=$(printf '%s' "$output" | jq -r '.hookSpecificOutput.permissionDecisionReason')
			else
				assert_hook_json '.permissionDecision' deny
				reason=$(printf '%s' "$output" | jq -r '.permissionDecisionReason')
			fi
			[ "$(printf '%s\n' "$reason" | head -n 1)" = "okfit: refusing to run this command unchecked." ]
			# refused before the CLI is asked, so a slow CLI cannot push the answer past the hook's timeout
			[ "$(_calls)" = 0 ]
		done
	done
}

@test "a 200000-character Bash command ending in a write into a read-only root is denied" {
	for target in $TARGETS; do
		_run "$target" "$(_big_bash_fixture 200000 "; echo hi > $RO/a.md")"
		assert_hook_exit 0
		assert_denied "$target" "$RO/a.md"
	done
}

@test "a path with a space, a quote, a command substitution and a leading dash is denied and never expanded" {
	local sentinel="$BATS_TEST_TMPDIR/sentinel" name
	name="$RO/-a b \"q\" \$(touch $sentinel).md"
	for target in $TARGETS; do
		_run "$target" "$(_claude_input Write "$(jq -nc --arg p "$name" '{file_path: $p, content: "x"}')")"
		assert_denied "$target" "$name"
		[ ! -e "$sentinel" ]
	done
}

@test "an unreadable input (empty stdin) allows with one okfit line" {
	: >"$BATS_TEST_TMPDIR/empty.json"
	for target in $TARGETS; do
		_run "$target" "$BATS_TEST_TMPDIR/empty.json"
		assert_hook_exit 0
		assert_hook_noop
		[[ "$stderr" == "okfit: "* ]]
		[ "$(printf '%s\n' "$stderr" | wc -l | tr -d ' ')" = 1 ]
	done
}

@test "OKFIT_HOOKS=off makes a Write into a read-only checkout a noop and never calls the CLI" {
	for target in $TARGETS; do
		rm -rf "$STUB_DIR/calls"
		_run "$target" "$(_claude_input Write "$(jq -nc --arg p "$RO/a.md" '{file_path: $p, content: "x"}')")" OKFIT_HOOKS=off
		assert_hook_exit 0
		assert_hook_noop
		[ -z "$stderr" ]
		[ "$(_calls)" = 0 ]
	done
}

@test "run as 'bash guard.sh' from its own directory (no slash in \$0) it still finds its siblings and denies" {
	local dir="$PLUGIN_DIR/builds/claude/hooks/pre-tool-use"
	local fixture
	fixture="$(_claude_input Write "$(jq -nc --arg p "$RO/a.md" '{file_path: $p, content: "x"}')")"
	run --separate-stderr env -i PATH="$PATH" HOME="$BATS_TEST_TMPDIR/home" \
		XDG_STATE_HOME="$BATS_TEST_TMPDIR/state" CLAUDE_PLUGIN_ROOT="$PLUGIN_DIR/builds/claude" \
		CLAUDE_PROJECT_DIR="$PROJECT" OKFIT_CLI_CMD="$STUB_DIR/okfit" TMPDIR="$TMPDIR" \
		bash -c 'cd "$1" && exec bash guard.sh <"$2"' _ "$dir" "$fixture"
	[ "$status" -eq 0 ]
	assert_denied claude "$RO/a.md"
}

# _assert_one_okfit_line — the last run left exactly one stderr line, and it opens with `okfit: `.
_assert_one_okfit_line() {
	[[ "$stderr" == "okfit: "* ]]
	[ "$(printf '%s\n' "$stderr" | wc -l | tr -d ' ')" = 1 ]
}

@test "passes the hook's own start time to the guard as started_ms (epoch ms)" {
	local bin="$BATS_TEST_TMPDIR/fakenode" before after started
	mkdir -p "$bin"
	# A node that keeps the request it was given and allows.
	printf '#!/bin/bash\ncat >"%s/request.json"\necho %s\n' "$BATS_TEST_TMPDIR" "'{\"decision\":\"allow\"}'" >"$bin/node"
	chmod +x "$bin/node"
	for target in $TARGETS; do
		before=$(($(date +%s) * 1000))
		_run "$target" "$(_claude_input Write "$(jq -nc --arg p "$RO/a.md" '{file_path: $p, content: "x"}')")" PATH="$bin:$PATH"
		after=$((($(date +%s) + 1) * 1000))
		assert_hook_exit 0
		started=$(jq -r '.started_ms | numbers' "$BATS_TEST_TMPDIR/request.json")
		[ -n "$started" ]
		[ "$started" -ge "$before" ]
		[ "$started" -le "$after" ]
	done
}

@test "allows with one stderr line when no okfit CLI can be found" {
	local bin="$BATS_TEST_TMPDIR/bin"
	mkdir -p "$bin"
	barebin "$bin" jq node
	# A project with no node_modules/.bin/okfit, and a PATH without okfit.
	PROJECT="$(mkdir -p "$BATS_TEST_TMPDIR/bare" && cd "$BATS_TEST_TMPDIR/bare" && pwd -P)"
	for target in $TARGETS; do
		rm -rf "$TMPDIR" && mkdir -p "$TMPDIR"
		_run "$target" "$(_claude_input Write "$(jq -nc --arg p "$RO/a.md" '{file_path: $p, content: "x"}')")" OKFIT_CLI_CMD= PATH="$bin"
		assert_hook_exit 0
		assert_hook_noop
		_assert_one_okfit_line
	done
}

@test "allows with one stderr line when the CLI prints text that is not JSON" {
	printf '#!/bin/bash\necho "not json at all"\n' >"$STUB_DIR/okfit"
	for target in $TARGETS; do
		rm -rf "$TMPDIR" && mkdir -p "$TMPDIR"
		_run "$target" "$(_claude_input Write "$(jq -nc --arg p "$RO/a.md" '{file_path: $p, content: "x"}')")"
		assert_hook_exit 0
		assert_hook_noop
		_assert_one_okfit_line
	done
}

# --- profile-code grants are the user's (okfit trust, OKFIT_TRUSTED_ROOTS) -------------------------------------------

# _bash_input target command — the host's own spelling of a shell call.
_bash_input() {
	if [ "$1" = claude ]; then
		_claude_input Bash "$(jq -nc --arg c "$2" '{command: $c}')"
	else
		_copilot_input bash "$(jq -nc --arg c "$2" '{command: $c}')"
	fi
}

# assert_grant_denied target first-line — the last run denied in the host's shape, with the exact first line, the
# instruction to give the user the command in a bash code block, and never a word about a read-only root.
assert_grant_denied() {
	local target="$1" first="$2" reason
	if [ "$target" = claude ]; then
		assert_hook_json '.hookSpecificOutput.permissionDecision' deny
		reason=$(printf '%s' "$output" | jq -r '.hookSpecificOutput.permissionDecisionReason')
	else
		assert_hook_json '.permissionDecision' deny
		reason=$(printf '%s' "$output" | jq -r '.permissionDecisionReason')
	fi
	[ "$(printf '%s\n' "$reason" | head -n 1)" = "$first" ] || {
		echo "reason: $reason" >&2
		return 1
	}
	[[ "$reason" == *"Give the user the command in a bash code block"* ]]
	[[ "$reason" == *"only the user"* ]]
	[[ "$reason" == *"write them to a file with your file tool"* ]]
}

@test "denies okfit trust in every spelling, on both hosts, and never asks the CLI" {
	local command
	for target in $TARGETS; do
		for command in 'okfit trust --yes' 'pnpm exec okfit trust' 'npx okfit trust --yes' 'cd /tmp && node ./node_modules/.bin/okfit trust --track --yes' "sh -c 'sudo okfit trust --foreign-owner --yes'" 'FOO=1 okfit trust'; do
			rm -f "$STUB_DIR/calls"
			_run "$target" "$(_bash_input "$target" "$command")"
			assert_hook_exit 0
			assert_grant_denied "$target" 'okfit: refusing to run `okfit trust`.'
			[ "$(_calls)" = 0 ]
		done
	done
}

@test "denies okfit trust whatever the project's config says and even when the CLI fails" {
	for target in $TARGETS; do
		# A CLI that exits non-zero: the access guard fails open, this part does not depend on it.
		printf '#!/bin/bash\nexit 3\n' >"$STUB_DIR/okfit"
		_run "$target" "$(_bash_input "$target" 'pnpm exec okfit trust --yes')"
		assert_grant_denied "$target" 'okfit: refusing to run `okfit trust`.'
		# No CLI at all.
		HOOK_PROJECT_DIR="$PROJECT" run_hook "$target" "$SCRIPT" "$(_bash_input "$target" 'okfit trust --yes')" OKFIT_CLI_CMD="$STUB_DIR/none" TMPDIR="$TMPDIR"
		assert_grant_denied "$target" 'okfit: refusing to run `okfit trust`.'
	done
}

@test "allows okfit trust --list, --dry-run and untrust" {
	local command
	for target in $TARGETS; do
		for command in 'okfit trust --list' 'pnpm exec okfit trust --dry-run --yes' 'okfit untrust --prune' 'okfit validate'; do
			_run "$target" "$(_bash_input "$target" "$command")"
			assert_hook_exit 0
			assert_hook_noop
		done
	done
}

@test "allows a command that starts no program beside a path named okfit, and names the words of one it refuses" {
	local command
	for target in $TARGETS; do
		for command in 'cp /w/okfit "$dest"' 'mkdir -p okfit "$x"' 'rm -r okfit "$x" && echo done' 'mv /w/okfit "$dest"'; do
			_run "$target" "$(_bash_input "$target" "$command")"
			assert_hook_exit 0
			assert_hook_noop
		done
		_run "$target" "$(_bash_input "$target" 'cp /w/okfit "$dest"; "$dest" "$x"')"
		assert_hook_exit 0
		[[ "$output" == *'Matched in the command (its own text, quoted): `/w/okfit`, then `\"$dest\"`.'* ]]
	done
}

@test "allows an interpreter that only prints the grant command, and denies one whose output a shell reads" {
	local print="python3 -c 'print(\"okfit trust\")'"
	for target in $TARGETS; do
		_run "$target" "$(_bash_input "$target" "$print")"
		assert_hook_exit 0
		assert_hook_noop
		_run "$target" "$(_bash_input "$target" "$print | sh")"
		assert_grant_denied "$target" 'okfit: refusing to run `okfit trust`.'
	done
}

@test "denies a command that assigns OKFIT_TRUSTED_ROOTS, and allows one that only reads it" {
	local command
	for target in $TARGETS; do
		for command in 'OKFIT_TRUSTED_ROOTS=* okfit validate' 'export OKFIT_TRUSTED_ROOTS=/a:/b' 'env OKFIT_TRUSTED_ROOTS=* okfit validate' 'declare -x OKFIT_TRUSTED_ROOTS=*' "bash -c 'OKFIT_TRUSTED_ROOTS=* okfit validate'"; do
			_run "$target" "$(_bash_input "$target" "$command")"
			assert_grant_denied "$target" 'okfit: refusing to set OKFIT_TRUSTED_ROOTS.'
		done
		for command in 'echo $OKFIT_TRUSTED_ROOTS' 'grep -rn OKFIT_TRUSTED_ROOTS packages'; do
			_run "$target" "$(_bash_input "$target" "$command")"
			assert_hook_noop
		done
	done
}

@test "OKFIT_HOOKS=off lets okfit trust through, as it does every other guard decision" {
	for target in $TARGETS; do
		_run "$target" "$(_bash_input "$target" 'okfit trust --yes')" OKFIT_HOOKS=off
		assert_hook_exit 0
		assert_hook_noop
	done
}

@test "a Write that mentions okfit trust is not this guard's: it is allowed" {
	for target in $TARGETS; do
		_run "$target" "$(_claude_input Write "$(jq -nc --arg p "$RW/notes.md" '{file_path: $p, content: "run okfit trust --yes"}')")"
		assert_hook_noop
	done
}
