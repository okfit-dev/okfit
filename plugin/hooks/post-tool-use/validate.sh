#!/usr/bin/env bash
# hooks/post-tool-use/validate.sh — PostToolUse hook on Write|Edit|Bash (M-20,
# contract section 6.2). Fires AFTER the write has landed on disk
# (DOCS/hook-events.md:539), so this hook validates the real bytes rather
# than trusting tool_response, which it never reads.
#
# This hook keeps exactly two jobs now that the registered language server
# delivers core.lint and profile findings with precise ranges directly in
# the editor (LSP phase 4, decision 8): it runs one cheap
# `okfit context --format json` call to learn bundle_root and project_root,
# then — only when the edited file is under bundle_root — one whole-bundle
# `okfit validate --root <project_root> <file> --format json` call: the bundle
# still loads whole, but the edited file as a target scopes the reported
# diagnostics to it; the bundle-relative posix path filter below is kept
# (D-32, CLI/render/sort.ts:8-10). A core.conformance hit on that file
# blocks (decision: "block", top-level per DOCS/hooks.md:416); everything
# else `okfit validate` reports for the file is silent here, since the LSP
# already surfaced it with a range, except non-concept-unlisted (okfit #476):
# a typeless .md the config does not list blocks a Write and warns an Edit.
# A core.lint secret-detected at `error` for that file blocks too, a Write and
# an Edit alike (okfit #434): the value is in a file about to be committed.
# The second job reads the written file
# itself: a concept the agent wrote without generated.by blocks on Write
# and warns on Edit (okfit #74, see below).
#
# A Bash call gets that second job only (okfit #223): a heredoc or tee that
# writes a bundle concept would otherwise dodge the check and leave one
# bundle with two shapes. The command is read for write targets with the
# access guard's shell parser (shell_write_targets, okfit #548) BEFORE
# `okfit context` is spawned, so a command with no .md write target costs
# nothing. Each target is checked in the bundle that holds it: the own
# bundle, else the deepest present declared bundle. Unreadable writes slip
# through, which is acceptable because `okfit sync` backfills `generated`
# from actors.agent. The conformance pass does not run for Bash; a typeless
# authoring write gets one scoped validate per bundle for the
# non-concept-unlisted lint (okfit #476), whose secrets that same call reports
# (okfit #434), and edit-like writes are never validated. #74's split carries over: authoring writes (>, >|, tee,
# cp/install destination) block; edit-like writes (>>, tee -a, sed -i, mv)
# only warn, so a human concept touched by sed -i is never force-attributed.
#
# IMPORTANT: nothing in this script may write to stdout except the single
# hook_noop / hook_context / okfit_stop call that ends each branch.

set -euo pipefail

# The pluginfinity hook library: reads the event, writes each host's
# response shape, and fails open (logged) on any non-zero exit. It needs jq
# and is a silent no-op without it.
# shellcheck source=/dev/null
. "$(dirname "$0")/../lib/pluginfinity/hook.sh"
# shellcheck source=../lib/okfit/okfit-cli.sh
. "$(dirname "$0")/../lib/okfit/okfit-cli.sh"

# Kill switches (C-1.1, C-1.3, M-18).
case "${OKFIT_HOOKS:-}" in off) hook_noop; exit 0 ;; esac
case "${OKFIT_VALIDATE_HOOK:-}" in off) hook_noop; exit 0 ;; esac

export NO_COLOR=1

# The input fields this hook reads. tool_input.file_path also reads
# Copilot's `path`. .tool_response is deliberately never read.
tool_name=$(hook_input tool_name)
file_path=$(hook_input tool_input.file_path)
bash_command=""
bash_targets=""

# okfit_stop reason — a stop-and-fix signal. A top-level PostToolUse block
# where the host honours one (Claude Code); Copilot honours no PostToolUse
# block, so there the same reason goes in as additionalContext instead of
# being dropped.
okfit_stop() {
	if hook_supports block; then
		hook_block "$1"
	else
		hook_context "$1"
	fi
}

# has_generated_by file — succeeds when the file's frontmatter block holds a
# `generated:` mapping with a `by:` key (okfit #74). Shared by the Write/Edit
# branch and the Bash branch. Both awk helpers run under LC_ALL=C and strip a
# trailing CR from every record and a UTF-8 BOM (passed in as bytes from the
# shell, never an awk escape, for mawk) from record 1, so CRLF and BOM
# frontmatter reads like LF (okfit #483).
has_generated_by() {
	LC_ALL=C awk -v bom="$(printf '\357\273\277')" '
		{ sub(/\r$/, "") }
		NR == 1 && index($0, bom) == 1 { $0 = substr($0, 4) }
		NR == 1 && $0 != "---" { exit 1 }
		NR > 1 && $0 == "---" { exit (found ? 0 : 1) }
		NR > 1 && /^generated:[[:space:]]*$/ { in_generated = 1; next }
		NR > 1 && in_generated && /^[[:space:]]+by:[[:space:]]*[^[:space:]]/ { found = 1 }
		NR > 1 && in_generated && /^[^[:space:]]/ { in_generated = 0 }
		END { if (NR == 0) exit 1 }
	' "$1"
}

# has_type file — succeeds when the file opens with a frontmatter block that
# holds a top-level `type:` key (a concept, OKF 0.3 section 3.2). A file with
# no frontmatter, or none with a type, is not a concept (okfit #476).
has_type() {
	LC_ALL=C awk -v bom="$(printf '\357\273\277')" '
		{ sub(/\r$/, "") }
		NR == 1 && index($0, bom) == 1 { $0 = substr($0, 4) }
		NR == 1 && $0 != "---" { exit 1 }
		NR > 1 && $0 == "---" { exit (found ? 0 : 1) }
		NR > 1 && /^type:[[:space:]]*[^[:space:]]/ { found = 1 }
		END { if (NR == 0) exit 1 }
	' "$1"
}

# physical_dir dir — prints the directory's physical form (`cd … && pwd -P`
# in a subshell), or the argument unchanged when it does not exist (okfit #486).
physical_dir() {
	local d
	if d=$(CDPATH= cd -- "$1" >/dev/null 2>&1 && pwd -P); then
		printf '%s' "$d"
	else
		printf '%s' "$1"
	fi
}

# physical_path path — prints <physical dir>/<basename> for an absolute path,
# or the path unchanged when its directory does not exist (okfit #486). The
# file itself is never resolved: a symlinked file is the symlink-escape lint's
# business. Parameter expansion only, so no subprocess beyond the subshell.
physical_path() {
	local dir="${1%/*}"
	[ -n "$dir" ] || dir="/"
	if [ ! -d "$dir" ]; then
		printf '%s' "$1"
		return 0
	fi
	dir=$(physical_dir "$dir")
	case "$dir" in
		/) printf '/%s' "${1##*/}" ;;
		*) printf '%s/%s' "$dir" "${1##*/}" ;;
	esac
}

# unlisted_line rel message — the one line the agent sees for a file the
# non-concept-unlisted lint flagged. The glob list comes from the lint's own
# message (`... matches no [bundle] non_concepts glob (<globs>); add ...`), so
# the hook never parses the config.
unlisted_line() {
	local globs globs_text
	globs=$(printf '%s' "$2" | sed -n 's/.*non_concepts glob (\(.*\)); add frontmatter.*/\1/p')
	if [ -z "$globs" ]; then
		globs_text="allows it"
	else
		globs_text="says ($globs)"
	fi
	printf '%s: not a concept: it has no frontmatter type, and this bundle allows non-concept Markdown only where [bundle] non_concepts %s. Give it frontmatter with a type (okf-authoring), move it out of the bundle, or ask the human to add it to non_concepts.' "$1" "$globs_text"
}

# secret_text validate_json rel — what the agent is told of the secrets
# `okfit validate` found in the file at `error` (okfit #434), or nothing. It
# gives okfit's own message and the line, never the file's text; the message is
# made one bounded line. A finding with no place (a scan that did not finish)
# names no line. A third argument is the name to print, when it is not `rel`.
secret_text() {
	local lines
	lines=$(printf '%s' "$1" | jq -r --arg f "$2" '
		.diagnostics[]
		| select(.source == "core.lint" and .code == "secret-detected" and .severity == "error" and .file == $f)
		| (if (.range.line | type) == "number" then "line \(.range.line + 1): " else "" end) as $at
		| "  " + $at + (.message | tostring | gsub("[\\p{Cc}\\p{Cf}\\s\\x{2028}\\x{2029}]+"; " ") | .[:300])' 2>/dev/null) || return 0
	[ -n "$lines" ] || return 0
	printf '%s: holds what looks like a secret, or was not fully checked for one — fix before continuing:\n%s\n  Write where the secret is kept and its name instead (okf-security). Do not repeat the value anywhere. If it was there before your edit, or the finding is wrong, tell the user the file and line; do not allow it yourself.' "${3:-$2}" "$lines"
}

# shell_write_targets command cwd project_dir — prints the command's .md write
# targets, one per line as `write<TAB>path` (authoring) or `edit<TAB>path`
# (edit-like), each path absolute. It reads the command with the access
# guard's shell parser (write-targets.mjs, built from src/validate/ with the
# guard's own targets.ts), so cd is followed, heredoc bodies and quoted text
# are not commands, and $CLAUDE_PROJECT_DIR is the one variable expanded
# (okfit #548). Without node, or on any failure, it prints nothing: the hook
# then checks nothing.
shell_write_targets() {
	command -v node >/dev/null 2>&1 || return 0
	jq -nc --arg command "$1" --arg cwd "$2" --arg project "$3" \
		'{command: $command, cwd: $cwd, vars: {CLAUDE_PROJECT_DIR: $project}}' 2>/dev/null |
		node "$(dirname "$0")/write-targets.mjs" 2>/dev/null | grep -E '\.md$' || true
}

# Defence in depth: the config's matcher already restricts to
# Write|Edit|Bash, but a hand-crafted or future dispatch is cheap to guard
# against too (VA/hooks/pre-tool-use/test-location.sh:41-45 does the same
# re-check). Copilot's own shell tool is `bash`; accept both spellings.
case "$tool_name" in
	Write | Edit)
		if [ -z "$file_path" ]; then
			hook_noop
			exit 0
		fi
		;;
	Bash | bash)
		bash_command=$(hook_input tool_input.command)
		# Cheap pre-filter BEFORE any subprocess: a command that never
		# mentions a .md file cannot write a concept.
		case "$bash_command" in
			*.md*) ;;
			*)
				hook_noop
				exit 0
				;;
		esac
		# Before the CLI is spawned: no .md write target, nothing to check
		# (`cat README.md`, `git log -- x.md`). Relative targets resolve
		# against the command's cwd, else the project. write targets sort
		# first so a file both written and edited is reported once, as a write.
		bash_project=$(hook_project_dir)
		bash_cwd=$(hook_input cwd)
		case "$bash_cwd" in /*) ;; *) bash_cwd="$bash_project" ;; esac
		bash_targets=$(shell_write_targets "$bash_command" "$bash_cwd" "$bash_project" | sort -r)
		if [ -z "$bash_targets" ]; then
			hook_noop
			exit 0
		fi
		;;
	*)
		hook_noop
		exit 0
		;;
esac

# CLAUDE_PROJECT_DIR on Claude Code; on Copilot the closest .git above the
# input's cwd, else the cwd. CLI resolution (M-17) as in orientation.sh.
project_dir=$(hook_project_dir)

# Run the CLI from the project: `okfit context` resolves the project from
# its working directory, and Copilot runs hooks from the plugin root.
hook_cd_project || { hook_noop; exit 0; }

if ! cli_cmd=$(okfit_cli "$project_dir"); then
	hook_noop
	echo "okfit: CLI not found; validate hook allowing silently." >&2
	exit 0
fi

# Cheap call #1: learn bundle_root and project_root. Cached in shell
# variables for the rest of THIS invocation only — never across invocations
# (M-20's "cached per invocation, not across").
set +e
# shellcheck disable=SC2086
context_json=$($cli_cmd context --format json 2>/dev/null)
context_rc=$?
set -e

if [ "$context_rc" -ne 0 ] || ! printf '%s' "$context_json" | jq -e . >/dev/null 2>&1; then
	hook_noop
	echo "okfit: context exited $context_rc; validate hook allowing silently." >&2
	exit 0
fi

bundle_root=$(printf '%s' "$context_json" | jq -r '.bundle_root // empty')
project_root=$(printf '%s' "$context_json" | jq -r '.project_root')
# A read-only bundle's note, appended to every message this hook sends for a file in it ("" otherwise).
ro_suffix=""
# A file outside the project's own bundle, or any file when the set has no bundle of its own: the edited file is
# validated against the declared, present bundle that holds it (`okfit validate <file>` resolves the holder itself).
# A file inside the own bundle takes the single-bundle path below untouched. A file in no present bundle, a Bash
# write with no own bundle, or an envelope with no `bundles` key (an older CLI) is a silent no-op.
in_set=0
if [ -n "$bash_command" ]; then
	# A Bash command's targets each find their own bundle in the Bash branch below.
	:
elif [ -z "$bundle_root" ]; then
	in_set=1
elif [ -z "$bash_command" ]; then
	case "$file_path" in
		/*)
			own_dir=$(physical_dir "$bundle_root")
			own_file=$(physical_path "$file_path")
			case "$own_file" in
				"$own_dir"/*) ;;
				*) in_set=1 ;;
			esac
			;;
	esac
fi
if [ "$in_set" -eq 1 ]; then
	case "$file_path" in
		/*) set_file=$(physical_path "$file_path") ;;
		*) hook_noop; exit 0 ;;
	esac
	set_bundle=""
	set_access=""
	while IFS=$'\t' read -r b_path b_access; do
		[ -n "$b_path" ] || continue
		case "$b_path" in
			/*) b_dir="$b_path" ;;
			.) b_dir="$project_root" ;;
			*) b_dir="$project_root/$b_path" ;;
		esac
		b_dir=$(physical_dir "$b_dir")
		case "$set_file" in
			"$b_dir"/*)
				# The deepest holder wins, so a bundle nested in another is judged by its own access.
				if [ "${#b_dir}" -gt "${#set_bundle}" ]; then
					set_bundle="$b_dir"
					set_access="$b_access"
				fi
				;;
		esac
	done < <(printf '%s' "$context_json" | jq -r '(.bundles // [])[] | select(.state == "present") | [.path, .access] | @tsv')
	if [ -z "$set_bundle" ]; then
		hook_noop
		exit 0
	fi
	bundle_root="$set_bundle"
	if [ "$set_access" = "read" ]; then
		ro_suffix=$'\n'"  This bundle is read-only here (access = read): this edit should not have been made in this repository."
	fi
fi
# Compare physical forms: the host may pass a symlinked path form while the
# context reports the other (okfit #486).
[ -z "$bundle_root" ] || bundle_root=$(physical_dir "$bundle_root")
agent_actor=$(printf '%s' "$context_json" | jq -r '.actors.agent // ""')
generated_line="generated.by is missing: add \`generated:\` with \`by: ${agent_actor}\` to the frontmatter (okf-authoring rule 3); okfit sync fills in at and x-okfit-integrity.generated.body later"

# The Bash branch (okfit #223, #476, #548): the generated.by check, plus one
# validate call per bundle for typeless authoring writes. Each target (already
# absolute) belongs to the own bundle when it lies under bundle_root, else to
# the deepest present declared bundle that holds it, so a write into a mounted
# bundle, or into any bundle of a set with no bundle of its own, is checked
# too. Existing, non-reserved files only; authoring writes block like a Write,
# edit-like writes warn like an Edit; a read-only bundle adds its note once.
if [ -n "$bash_command" ]; then
	# The present declared bundles, as `<physical dir><TAB><access>` lines.
	present_bundles=""
	while IFS=$'\t' read -r b_path b_access; do
		[ -n "$b_path" ] || continue
		case "$b_path" in
			/*) b_dir="$b_path" ;;
			.) b_dir="$project_root" ;;
			*) b_dir="$project_root/$b_path" ;;
		esac
		present_bundles="${present_bundles}$(physical_dir "$b_dir")"$'\t'"${b_access}"$'\n'
	done < <(printf '%s' "$context_json" | jq -r '(.bundles // [])[] | select(.state == "present") | [.path, .access] | @tsv')

	gen_offenders=""
	# Typeless authoring writes, as `<holder><TAB><file><TAB><rel>` lines.
	typeless=""
	ro_rels=""
	seen=$'\n'
	while IFS=$'\t' read -r kind target; do
		[ -n "$target" ] || continue
		target=$(physical_path "$target")
		holder=""
		holder_access=""
		if [ -n "$bundle_root" ]; then
			case "$target" in "$bundle_root"/*) holder="$bundle_root" ;; esac
		fi
		if [ -z "$holder" ]; then
			while IFS=$'\t' read -r b_dir b_access; do
				[ -n "$b_dir" ] || continue
				case "$target" in
					"$b_dir"/*)
						# The deepest holder wins, so a bundle nested in another is judged by its own access.
						if [ "${#b_dir}" -gt "${#holder}" ]; then
							holder="$b_dir"
							holder_access="$b_access"
						fi
						;;
				esac
			done <<<"$present_bundles"
		fi
		[ -n "$holder" ] || continue
		rel="${target#"$holder"/}"
		case "$rel" in
			index.md | */index.md | log.md | */log.md) continue ;;
		esac
		[ -f "$target" ] || continue
		case "$seen" in *$'\n'"$target"$'\n'*) continue ;; esac
		seen="$seen$target"$'\n'
		[ "$holder_access" != read ] || ro_rels="${ro_rels}${rel}"$'\n'
		# A typeless authoring write is validated below (okfit #476); an
		# edit-like write never is.
		if [ "$kind" = write ] && ! has_type "$target"; then
			typeless="${typeless}${holder}"$'\t'"${target}"$'\t'"${rel}"$'\n'
		fi
		# Only a concept (frontmatter with a top-level `type:`) carries generated.by;
		# a typeless file is judged by the non-concept-unlisted lint alone.
		if [ -n "$agent_actor" ] && has_type "$target" && ! has_generated_by "$target"; then
			gen_offenders="${gen_offenders}${kind}"$'\t'"${rel}"$'\n'
		fi
	done <<<"$bash_targets"

	# One validate call per bundle holding a typeless authoring write; a hit on
	# a file blocks. A CLI without the lint, or any failure, yields no hit.
	unlisted_rels=" "
	unlisted_lines=""
	secret_blocks=""
	holders=$(printf '%s' "$typeless" | cut -f1 | awk 'NF && !seen[$0]++')
	while IFS= read -r holder; do
		[ -n "$holder" ] || continue
		files=()
		rels=" "
		while IFS=$'\t' read -r t_holder t_file t_rel; do
			[ "$t_holder" = "$holder" ] || continue
			files+=("$t_file")
			rels="$rels$t_rel "
		done <<<"$typeless"
		set +e
		# shellcheck disable=SC2086
		bash_validate_json=$($cli_cmd validate --root "$project_root" "${files[@]}" --format json --skip-provenance 2>/dev/null)
		set -e
		if printf '%s' "$bash_validate_json" | jq -e '.diagnostics | type == "array"' >/dev/null 2>&1; then
			while IFS=$'\t' read -r hit_file hit_message; do
				[ -n "$hit_file" ] || continue
				case "$rels" in *" $hit_file "*) ;; *) continue ;; esac
				case "$unlisted_rels" in *" $hit_file "*) continue ;; esac
				unlisted_rels="$unlisted_rels$hit_file "
				unlisted_lines="${unlisted_lines}$(unlisted_line "$hit_file" "$hit_message")"$'\n'
			done < <(printf '%s' "$bash_validate_json" | jq -r '.diagnostics[] | select(.source == "core.lint" and .code == "non-concept-unlisted") | [.file, .message] | @tsv')
			while IFS=$'\t' read -r t_holder t_file t_rel; do
				[ "$t_holder" = "$holder" ] || continue
				secret_block=$(secret_text "$bash_validate_json" "$t_rel")
				[ -z "$secret_block" ] || secret_blocks="${secret_blocks}${secret_block}"$'\n'
			done <<<"$typeless"
		fi
	done <<<"$holders"

	if [ -n "$ro_rels" ]; then
		ro_suffix=$'\n'"  This bundle is read-only here (access = read): this edit should not have been made in this repository."
	fi

	# Any authoring offender blocks, and the reason lists every offender. A
	# file the lint flagged is not a concept, so it carries no generated.by line.
	block_offenders="${secret_blocks}${unlisted_lines}"
	warn_offenders=""
	while IFS=$'\t' read -r kind rel; do
		[ -n "$rel" ] || continue
		case "$unlisted_rels" in *" $rel "*) continue ;; esac
		if [ "$kind" = write ]; then
			block_offenders="${block_offenders}${rel}: ${generated_line}"$'\n'
		else
			warn_offenders="${warn_offenders}${rel}: ${generated_line}"$'\n'
		fi
	done <<<"$gen_offenders"
	all_offenders="${block_offenders}${warn_offenders}"
	if [ -n "$block_offenders" ]; then
		okfit_stop "${all_offenders%$'\n'}${ro_suffix}"
	elif [ -n "$warn_offenders" ]; then
		hook_context "${warn_offenders%$'\n'}${ro_suffix}"
	elif [ -n "$ro_rels" ]; then
		# A clean write into a read-only bundle still says so: the edit itself is the finding.
		hook_context "$(printf '%s' "$ro_rels" | awk 'NF { print $0 ":"; exit }')${ro_suffix}"
	else
		hook_noop
	fi
	exit 0
fi

# An absolute path is compared in physical form (okfit #486); validate below
# gets the physical path too.
# A relative file_path is compared as given: it never matched the absolute
# bundle root, so it stays a no-op.
case "$file_path" in
	/*) file_path=$(physical_path "$file_path") ;;
esac

# The outside-the-bundle fast path (branch 7): a prefix test on physical forms, run
# BEFORE the expensive `okfit validate` subprocess is ever spawned. Quoted
# throughout so a path containing a space still compares correctly.
case "$file_path" in
	"$bundle_root"/*) ;;
	*)
		hook_noop
		exit 0
		;;
esac

# Bundle-relative path computation (D-32): strip "<bundle_root>/" once. Both
# sides of every later comparison are this same posix, bundle-root-relative
# string — no further normalisation.
bundle_relative="${file_path#"$bundle_root"/}"

# Expensive call #2: the scoped validate pass. The bundle still loads whole
# (so link lints stay right); "$file_path" as a target scopes the reported
# diagnostics to the edited file. A target error (exit 64, e.g. the file
# vanished) falls into the "validate could not run" branch below. `--root` is the
# PROJECT root, never the bundle root (K-2) — okfit_cli's caller never
# reimplements resolveBundleRoot; it asks the CLI once and reuses the
# answer, which is what project_root (from the envelope, C-7) already is.
# --skip-provenance (S-31/F-3): this hook fires on every Write/Edit inside
# the bundle, so the generated-at-drift lint's git tier (a repoRoot + show
# HEAD + log --follow + N show subprocess burst per concept) would run on
# every single edit; the flag keeps this call git-free without touching the
# project's own `[lint]` table, which CI and `validate_bundle` still honor.
set +e
# shellcheck disable=SC2086
validate_json=$($cli_cmd validate --root "$project_root" "$file_path" --format json --skip-provenance 2>/dev/null)
validate_rc=$?
validate_scoped=1
# Version skew: a CLI from before `--root` (and file targets) rejects the call above with
# exit 64. Retry once with the pre-phase-4 form (the project root as the positional path,
# whole bundle); the bundle_relative filter below still scopes the findings to this file.
if [ "$validate_rc" -eq 64 ]; then
	validate_scoped=0
	validate_json=$($cli_cmd validate "$project_root" --format json --skip-provenance 2>/dev/null)
	validate_rc=$?
fi
set -e

validate_parses=0
if printf '%s' "$validate_json" | jq -e . >/dev/null 2>&1; then
	validate_parses=1
fi

is_error_envelope=0
if [ "$validate_parses" -eq 1 ] && printf '%s' "$validate_json" | jq -e '.error != null' >/dev/null 2>&1; then
	is_error_envelope=1
fi

# Branch 8 (C-6.10, judge note A-10): a JsonErrorEnvelope (.error present —
# the only shape exit_code: 3 can ever carry, CLI/render/json.ts:52-59), an
# exit code of 3/64/130, or stdout that fails to parse at all are the same
# fact from this hook's point of view — okfit validate could not check this
# file this time — and all three produce the identical single warning,
# never a block (M-20's "Exit code 3 ... becomes a single warning"). When
# stdout does not parse (e.g. an interrupt with no output at all), there is
# no error.message to quote, so the fallback names the raw exit code instead
# — a defensive extension beyond C-6.10's literal template, which assumes a
# JsonErrorEnvelope is always present.
if [ "$is_error_envelope" -eq 1 ] || [ "$validate_rc" -eq 3 ] || [ "$validate_rc" -eq 64 ] || [ "$validate_rc" -eq 130 ] || [ "$validate_parses" -eq 0 ]; then
	if [ "$is_error_envelope" -eq 1 ]; then
		error_message=$(printf '%s' "$validate_json" | jq -r '.error.message')
	else
		error_message="exited ${validate_rc} with no parseable output"
	fi
	hook_context "okfit validate could not run for ${bundle_relative}: ${error_message}. The file was not checked this time.${ro_suffix}"
	exit 0
fi

# A name that holds a character a reader cannot see (okfit #711): the finding
# names no file, and a run scoped to one file keeps only those of its own path.
# It is a warning at the end of whatever this hook says, and never a block. The
# message shows the character as a marker, so once there is one, nothing below
# prints the path itself.
shown="$bundle_relative"
if [ "$validate_scoped" -eq 1 ]; then
	hidden_text=$(printf '%s' "$validate_json" | jq -r '
		.diagnostics[]
		| select(.source == "core.lint" and .code == "path-hidden-character" and .file == "")
		| "  " + (.message | tostring | gsub("[\\p{Cc}\\p{Cf}\\s\\x{2028}\\x{2029}]+"; " ") | .[:500])' 2>/dev/null) || hidden_text=""
	if [ -n "$hidden_text" ]; then
		shown="the file just written"
		ro_suffix="${ro_suffix}"$'\n'"${hidden_text}"
	fi
fi

# Filter diagnostics[] to this one file's bundle-relative path. Any other
# bundle-level finding (.file == "") never matches a concrete file_path, so
# it is silently excluded by construction — it is not a fact about the file
# just written (contract section 6.2, "Edge cases").
conformance_hits=$(printf '%s' "$validate_json" | jq --arg f "$bundle_relative" \
	'[.diagnostics[] | select(.source == "core.conformance" and .file == $f)]')

conformance_count=$(printf '%s' "$conformance_hits" | jq 'length')

# The non-concept-unlisted lint (okfit #476, R8): a typeless .md the config
# does not list. The lint's message carries the glob list.
unlisted_message=$(printf '%s' "$validate_json" | jq -r --arg f "$bundle_relative" \
	'[.diagnostics[] | select(.source == "core.lint" and .code == "non-concept-unlisted" and .file == $f)][0].message // ""')
unlisted_text=""
if [ -n "$unlisted_message" ]; then
	unlisted_text=$(unlisted_line "$shown" "$unlisted_message")
fi

# The secrets okfit found in the file (okfit #434).
secrets_text=$(secret_text "$validate_json" "$bundle_relative" "$shown")

# The generated.by check (okfit #74). okf-authoring rule 3 asks the agent
# to stamp `generated.by: <actors.agent>` on every concept it writes, and
# under one twelve-agent brief 109 of 268 concepts carried it: the rule in
# the prompt is not enough. This hook is the one place that knows a write
# came from the agent, so it reads the bytes on disk and checks the
# frontmatter block for a `generated:` mapping with a `by:` key. Only when
# the config sets actors.agent (an unset agent means the repo has not asked
# for attribution), only for a concept file (index.md and log.md are
# reserved and never carry generated; a file with no frontmatter `type:` is
# not a concept), and only when the file exists (the
# fixtures dispatch paths that were never written). The verdict joins the
# validate branches below: a Write authored the whole file and blocks
# until stamped; an Edit warns, since rule 3 says "meaningful changes" and
# a typo fix to a human-authored concept must not be force-attributed.
missing_generated_by=0
case "$bundle_relative" in
	index.md | */index.md | log.md | */log.md) ;;
	*.md)
		# A typeless file is not a concept (a listed README.md, an unlisted
		# stray): it is judged by the non-concept-unlisted lint, never here.
		if [ -n "$agent_actor" ] && [ -f "$file_path" ] && has_type "$file_path"; then
			if ! has_generated_by "$file_path"; then
				missing_generated_by=1
			fi
		fi
		;;
esac
# A file the lint flagged is not a concept: its line replaces generated.by.
if [ -n "$unlisted_text" ]; then
	missing_generated_by=0
fi

# Branch 9: every core.conformance diagnostic is severity error by
# construction (D-33/D-34), so this collapses to "block on any
# core.conformance hit for this file". Top-level {decision, reason} — never
# wrapped in hookSpecificOutput (C-8).
if [ "$conformance_count" -gt 0 ]; then
	lines=$(printf '%s' "$conformance_hits" | jq -r '.[] | "  " + .code + ": " + .message')
	reason="${shown}: ${conformance_count} conformance error(s) — fix before continuing:
${lines}"
	if [ "$missing_generated_by" -eq 1 ]; then
		reason="${reason}
  ${generated_line}"
	fi
	if [ -n "$unlisted_text" ]; then
		reason="${reason}
  ${unlisted_text}"
	fi
	if [ -n "$secrets_text" ]; then
		reason="${reason}
${secrets_text}"
	fi
	okfit_stop "${reason}${ro_suffix}"
	exit 0
fi

# Branch 9c (okfit #434): a secret blocks a Write and an Edit, with whatever
# else the file needs in the same message.
if [ -n "$secrets_text" ]; then
	reason="$secrets_text"
	if [ "$missing_generated_by" -eq 1 ]; then
		reason="${reason}
${shown}: ${generated_line}"
	fi
	if [ -n "$unlisted_text" ]; then
		reason="${reason}
${unlisted_text}"
	fi
	okfit_stop "${reason}${ro_suffix}"
	exit 0
fi

# Branch 9a (okfit #476): a Write of a non-concept the config does not list
# blocks; an Edit warns.
if [ -n "$unlisted_text" ]; then
	if [ "$tool_name" = "Write" ]; then
		okfit_stop "${unlisted_text}${ro_suffix}"
	else
		hook_context "${unlisted_text}${ro_suffix}"
	fi
	exit 0
fi

# Branch 9b (okfit #74): a Write that authored a whole concept without
# generated.by blocks on its own, with the exact line to add as the reason.
if [ "$missing_generated_by" -eq 1 ] && [ "$tool_name" = "Write" ]; then
	okfit_stop "${shown}: ${generated_line}${ro_suffix}"
	exit 0
fi

# Branch 10 (okfit #74): an Edit of a concept with no generated.by warns.
# core.lint and profile diagnostics for this file are never surfaced here —
# the registered language server already delivered them with a precise
# range (LSP phase 4, decision 8).
if [ "$missing_generated_by" -eq 1 ]; then
	hook_context "${shown}: ${generated_line}${ro_suffix}"
	exit 0
fi

# Branch 11: clean, but for a read-only bundle (the edit itself is the finding) or a hidden character in the name.
if [ -n "$ro_suffix" ]; then
	hook_context "${shown}:${ro_suffix}"
	exit 0
fi
hook_noop
