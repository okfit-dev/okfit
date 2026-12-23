#!/usr/bin/env bats
# agent-skill-registration.bats — pins WHERE each skill is registered in
# okf-docs.md's YAML frontmatter, not merely that the name appears
# somewhere in it, and that every SKILL.md carries the frontmatter M-32
# requires.
#
# Adapted from
# effected/plugins/claude-code/__test__/agent-skill-registration.bats
# (_skills_block/_tools_block copied unchanged). This exists because a
# presence check cannot catch a key in the wrong array: a skill listed
# under tools: instead of skills: would satisfy `grep -q okf-spec` while
# never being preloaded by the agent (DOCS/subagents.md:184). The
# assertion has to discriminate the KEY, so these extractors pull the
# skills: block specifically and search only inside it.

PLUGIN_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/.." && pwd)"
AGENTS="$PLUGIN_ROOT/agents"

# _skills_block agent_file — prints the list items under the top-level
# `skills:` key, stopping at the next top-level key. Anything under
# `tools:` (or any other key) is excluded by construction.
_skills_block() {
	awk '
		/^skills:[[:space:]]*$/ { inblock = 1; next }
		/^[A-Za-z_-]+:/         { inblock = 0 }
		inblock && /^[[:space:]]*-[[:space:]]+/ {
			sub(/^[[:space:]]*-[[:space:]]+/, "")
			print
		}
	' "$1"
}

# _tools_block agent_file — same, for the `tools:` key.
_tools_block() {
	awk '
		/^tools:[[:space:]]*$/ { inblock = 1; next }
		/^[A-Za-z_-]+:/        { inblock = 0 }
		inblock && /^[[:space:]]*-[[:space:]]+/ {
			sub(/^[[:space:]]*-[[:space:]]+/, "")
			print
		}
	' "$1"
}

# _frontmatter file — prints the lines strictly between the two `---`
# fences that open a SKILL.md or an agent .md.
_frontmatter() {
	awk 'BEGIN { fences = 0 } /^---[[:space:]]*$/ { fences++; next } fences == 1 { print }' "$1"
}

# _field_value file field — prints a single scalar frontmatter field's
# value, folding a `>-` block scalar's continuation lines onto one
# space-joined line. Empty when the field is absent or its value is
# blank, so callers can test with `[ -n "$(_field_value ...)" ]`.
_field_value() {
	local file="$1" field="$2"
	awk -v key="^${field}:" '
		$0 ~ key {
			active = 1
			line = $0
			sub(key "[[:space:]]*", "", line)
			buf = line
			next
		}
		/^[A-Za-z_-]+:/ { active = 0 }
		active && /^[[:space:]]+/ {
			line = $0
			sub(/^[[:space:]]+/, "", line)
			buf = buf " " line
		}
		END { gsub(/^[[:space:]]+|[[:space:]]+$/, "", buf); print buf }
	' < <(_frontmatter "$file")
}

@test "okf-docs.md declares a non-empty skills block" {
	run _skills_block "$AGENTS/okf-docs.md"
	[ "$status" -eq 0 ]
	[ -n "$output" ] || {
		echo "okf-docs.md has an empty or missing skills: block" >&2
		return 1
	}
}

@test "all seven okf skill names are registered under skills:" {
	local expected="okf-spec okf-authoring okf-config okf-context okf-finalize okf-security okf-upgrade"
	for skill in $expected; do
		_skills_block "$AGENTS/okf-docs.md" | grep -qx -- "$skill" || {
			echo "okf-docs.md does not list $skill under skills:" >&2
			return 1
		}
	done
}

@test "no skill name leaks into okf-docs.md's tools: block" {
	# A skill in tools: is the exact bug this file exists to catch — it
	# would still satisfy a test that merely greps the file for the name.
	for skill in "$PLUGIN_ROOT"/skills/*/; do
		name="$(basename "$skill")"
		if _tools_block "$AGENTS/okf-docs.md" | grep -qx -- "$name"; then
			echo "okf-docs.md lists the skill '$name' under tools:" >&2
			return 1
		fi
	done
}

@test "every skill okf-docs.md names has a SKILL.md on disk" {
	local count=0
	while IFS= read -r name; do
		[ -n "$name" ] || continue
		count=$((count + 1))
		[ -f "$PLUGIN_ROOT/skills/$name/SKILL.md" ] || {
			echo "okf-docs.md names skill '$name', which has no SKILL.md" >&2
			return 1
		}
	done < <(_skills_block "$AGENTS/okf-docs.md")
	# Cross-checked against a fresh count so this assertion cannot pass
	# vacuously on an empty skills: block — that failure mode is already
	# caught above, but this test should fail for ITS OWN reason too.
	[ "$count" -gt 0 ] || {
		echo "okf-docs.md's skills: block yielded zero names" >&2
		return 1
	}
}

@test "the agent roster is exactly okf-docs and okf-publisher" {
	local found
	found="$(cd "$AGENTS" && ls -1 *.md | sed 's/\.md$//' | sort | tr '\n' ' ')"
	[ "$found" = "okf-docs okf-publisher " ] || {
		echo "agent roster is '$found', expected 'okf-docs okf-publisher'" >&2
		return 1
	}
}

@test "okf-publisher preloads the five docs skills under skills:" {
	for skill in docs-render docs-templates docs-badges docs-humanize docs-detect-shape; do
		_skills_block "$AGENTS/okf-publisher.md" | grep -qx -- "$skill" || {
			echo "okf-publisher.md does not list $skill under skills:" >&2
			return 1
		}
	done
}

@test "no skill name leaks into okf-publisher.md's tools: block" {
	for skill in "$PLUGIN_ROOT"/skills/*/; do
		name="$(basename "$skill")"
		if _tools_block "$AGENTS/okf-publisher.md" | grep -qx -- "$name"; then
			echo "okf-publisher.md lists the skill '$name' under tools:" >&2
			return 1
		fi
	done
}

@test "every skill okf-publisher.md names has a SKILL.md on disk" {
	local count=0
	while IFS= read -r name; do
		[ -n "$name" ] || continue
		count=$((count + 1))
		[ -f "$PLUGIN_ROOT/skills/$name/SKILL.md" ] || {
			echo "okf-publisher.md names skill '$name', which has no SKILL.md" >&2
			return 1
		}
	done < <(_skills_block "$AGENTS/okf-publisher.md")
	[ "$count" -gt 0 ]
}

@test "okf-publisher.md names the sync --publication restamp and a boundaries section" {
	grep -q 'okfit sync --publication' "$AGENTS/okf-publisher.md"
	grep -q 'What this agent does NOT do' "$AGENTS/okf-publisher.md"
}

@test "okf-docs.md points outside-bundle writes at okf-publisher" {
	grep -q 'okf-publisher' "$AGENTS/okf-docs.md"
}

@test "every skills/*/SKILL.md has non-empty name and description frontmatter" {
	for skill in "$PLUGIN_ROOT"/skills/*/SKILL.md; do
		name="$(_field_value "$skill" name)"
		desc="$(_field_value "$skill" description)"
		[ -n "$name" ] || {
			echo "$skill has empty or missing name: frontmatter" >&2
			return 1
		}
		[ -n "$desc" ] || {
			echo "$skill has empty or missing description: frontmatter" >&2
			return 1
		}
	done
}

@test "every skill's frontmatter name equals its directory name" {
	for skill in "$PLUGIN_ROOT"/skills/*/SKILL.md; do
		dir="$(basename "$(dirname "$skill")")"
		name="$(_field_value "$skill" name)"
		[ "$name" = "$dir" ] || {
			echo "$skill: frontmatter name '$name' does not match directory '$dir'" >&2
			return 1
		}
	done
}

@test "the skill roster is the seven okf skills plus the five docs skills, with no npm-readme" {
	local found expected
	found="$(cd "$PLUGIN_ROOT/skills" && ls -1 | sort | tr '\n' ' ')"
	expected="docs-badges docs-detect-shape docs-humanize docs-render docs-templates okf-authoring okf-config okf-context okf-finalize okf-security okf-spec okf-upgrade "
	[ "$found" = "$expected" ] || {
		echo "skill roster is '$found', expected '$expected'" >&2
		return 1
	}
}

@test "okf-upgrade exists, and nothing in the plugin is named for migrate" {
	[ -f "$PLUGIN_ROOT/skills/okf-upgrade/SKILL.md" ]
	_skills_block "$AGENTS/okf-docs.md" | grep -qx -- "okf-upgrade"
	# a user-level skill owns the "migrate" name and its triggers
	local named
	named="$(find "$PLUGIN_ROOT/skills" "$PLUGIN_ROOT/agents" -iname '*migrat*')"
	[ -z "$named" ] || {
		echo "a plugin skill or agent is named for migrate: $named" >&2
		return 1
	}
	! grep -qi '^name:.*migrat' "$PLUGIN_ROOT"/skills/*/SKILL.md "$AGENTS"/*.md
}

# _outside_changes file — the body with its frontmatter and its "Changes from v0.2" section removed.
_outside_changes() {
	awk '
		NR == 1 && /^---$/ { fm = 1; next }
		fm && /^---$/ { fm = 0; next }
		fm { next }
		/^## / { skip = ($0 ~ /^## Changes from v0\.2/) }
		!skip { print }
	' "$1"
}

@test "no skill or agent describes OKF v0.2 outside a Changes from v0.2 section" {
	local checked=0 file
	for file in "$PLUGIN_ROOT"/skills/*/SKILL.md "$AGENTS"/*.md; do
		checked=$((checked + 1))
		if _outside_changes "$file" | grep -q 'v0\.2'; then
			echo "$file mentions v0.2 outside a 'Changes from v0.2' section" >&2
			return 1
		fi
	done
	[ "$checked" -gt 0 ]
	# control: the section filter removes what it claims to, so the guard can fail
	_outside_changes "$PLUGIN_ROOT/skills/okf-spec/SKILL.md" | grep -q 'Changes from v0.2' && return 1
	grep -q '^## Changes from v0\.2' "$PLUGIN_ROOT/skills/okf-spec/SKILL.md"
}
