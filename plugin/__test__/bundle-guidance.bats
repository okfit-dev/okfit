#!/usr/bin/env bats
# bundle-guidance.bats — what the skills tell an agent in a repository with
# several bundles stays true: the flags they name exist in the CLI, the
# pointer search they print finds every spelling, and the two writers choose
# a bundle before they write.

PLUGIN_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/.." && pwd)"
SKILLS="$PLUGIN_ROOT/skills"
AGENTS="$PLUGIN_ROOT/agents"
BUNDLES_COMMAND="$PLUGIN_ROOT/../packages/cli/src/commands/bundles.ts"
CONTEXT_COMMAND="$PLUGIN_ROOT/../packages/cli/src/commands/context.ts"

# _pointer_command — the shell block okf-context prints for finding pointers.
_pointer_command() {
	awk '
		/^[[:space:]]*```sh$/ { inblock = 1; next }
		inblock && /^[[:space:]]*```$/ { exit }
		inblock { sub(/^[[:space:]]+/, ""); print }
	' "$SKILLS/okf-context/SKILL.md"
}

@test "every flag the skills give okfit bundles is one the command declares" {
	local flags flag checked=0
	# an allowed-tools line lists package-manager flags, not okfit's
	flags="$(cat "$SKILLS"/*/SKILL.md "$AGENTS"/*.md | grep -v 'allowed-tools:' | tr '\n' ' ' |
		grep -oE 'okfit>? bundles[[:space:]]+(submit|settle|mount|update)[^`]*' |
		grep -oE -- '--[a-z][a-z-]*' | sort -u)"
	for flag in $flags; do
		checked=$((checked + 1))
		[ "$flag" = "--format" ] && continue
		grep -qE "Flag\.[a-zA-Z]+\(\"${flag#--}\"" "$BUNDLES_COMMAND" || {
			echo "the skills name $flag, which bundles.ts does not declare" >&2
			return 1
		}
	done
	[ "$checked" -gt 2 ]
}

@test "the skills and agents read one type with okfit context --type, a flag the command declares" {
	local text named
	text="$(cat "$SKILLS/okf-authoring/SKILL.md" "$AGENTS/okf-docs.md" | tr '\n' ' ' | tr -s ' ')"
	# the whole JSON is far longer than the one type an author needs
	[[ "$text" != *'context --format json'* ]]
	named="$(grep -oiE '(okfit|<okfit>) context --type <type>' <<<"$text" | wc -l)"
	[ "$named" -eq 5 ]
	grep -qE 'Flag\.[a-zA-Z]+\("type"' "$CONTEXT_COMMAND"
}

@test "okf-context's pointer search finds each spelling in CLAUDE.md and AGENTS.md, and no URL" {
	local repo="$BATS_TEST_TMPDIR/repo" command
	mkdir -p "$repo/pkg"
	git -C "$repo" init -q
	# shellcheck disable=SC2016
	printf '%s\n' '`okf/a.md`' '@okf/b.md' '@./okf/c.md' '[d](okf/d.md)' './okf/e.md' \
		'[spec](https://example.com/okf/no.md)' >"$repo/CLAUDE.md"
	printf '%s\n' '[f](../okf/f.md)' >"$repo/pkg/AGENTS.md"
	printf '%s\n' '`okf/readme.md`' >"$repo/README.md"
	command="$(_pointer_command)"
	[ -n "$command" ]
	run bash -c "cd '$repo' && $command"
	[ "$status" -eq 0 ]
	for id in a b c d e f; do
		[[ "$output" == *"okf/$id.md"* ]] || {
			echo "missed okf/$id.md in: $output" >&2
			return 1
		}
	done
	[[ "$output" != *"no.md"* ]]
	[[ "$output" != *"readme.md"* ]]
}

@test "okf-authoring chooses the bundle before it creates the concept" {
	local choose create
	choose="$(grep -n '^## Choose the bundle' "$SKILLS/okf-authoring/SKILL.md" | cut -d: -f1)"
	create="$(grep -n '^## Create a concept with okfit new' "$SKILLS/okf-authoring/SKILL.md" | cut -d: -f1)"
	[ -n "$choose" ] && [ -n "$create" ] && [ "$choose" -lt "$create" ]
}

@test "both agents say which bundle they act on" {
	grep -q 'Choose the bundle' "$AGENTS/okf-docs.md"
	grep -q 'which bundle' "$AGENTS/okf-publisher.md"
}
