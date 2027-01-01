# @okfit/cli

The `okfit` command line for [Open Knowledge Format (OKF)](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md) v0.3 bundles: `okfit validate`, `okfit init`, `okfit context`, `okfit verify`, `okfit query`, `okfit mv`, `okfit new`, `okfit bundles`, `okfit plugins install`, `okfit style`, and `okfit sync`. The full subcommand list is [`interfaces/cli-commands`](https://github.com/okfit-dev/okf/blob/main/tooling/interfaces/cli-commands.md)'s to keep, not this sentence's to count.

> **Part of the okfit kit.** Most users want **[@okfit/plugin](https://www.npmjs.com/package/@okfit/plugin)**, which pulls this package in automatically.

## Usage

```text
okfit [--help] [--version]
okfit validate [targets...] [--root <dir>] [--config <file>] [--format human|json] [--skip-provenance] [--require-secrets] [--document <bundle-path>] [--target 0.3 [--fix [--only okf-version|root-relative-path]... [--dry-run]]] [--help]
okfit lint [targets...] [--root <dir>] [--config <file>] [--format human|json] [--skip-provenance] [--require-secrets] [--fix [--code <code>]... [--dry-run]] [--help]
okfit init [--root <dir>] [--profile <name>] [--bundle <dir>] [--config-location <name>] [--knowledge-repo | --add-bundle <name>] [--config <file>] [--help]
okfit context [--root <dir>] [--type <Type>]... [--bundle <name>] [--trust] [--index-text] [--config <file>] [--format human|json] [--help]
okfit verify [<target>...] [--root <dir>] [--all] [--type <Type>]... [--stable|--draft] [--revoke] [--no-diff] [--config <file>] [--at <iso>] [--dry-run] [--format human|json] [--help]
okfit query list [--root <dir>] [--type <Type>]... [--tag <tag>]... [--status draft|stable|deprecated]... [--verified|--unverified] [--drifted] [--code-changed] [--stale] [--config <file>] [--format human|json]
okfit query get <targets...> [--root <dir>] [--config <file>] [--format human|json]
okfit query neighbors <id> [--root <dir>] [--config <file>] [--format human|json]
okfit sync [--root <dir>] [--config <file>] [--only generated|index|log]... [--since <YYYY-MM-DD>] [--staged] [--publication <id>] [--dry-run] [--yes] [--format human|json] [--help]
okfit mv <from> <to> [--root <dir>] [--config <file>] [--dry-run] [--format human|json]
okfit new <type> [--set <name=value>]... [--bundle <name>] [--root <dir>] [--config <file>] [--dry-run] [--format human|json]
okfit bundles [<name>...] [--fetch] [--root <dir>] [--config <file>] [--no-local] [--format human|json]
okfit bundles mount [<name>...] [--root <dir>] [--config <file>] [--no-local] [--format human|json]
okfit bundles update [<name>...] [--root <dir>] [--config <file>] [--no-local] [--format human|json]
okfit plugins install [<name>...] [--force] [--root <dir>] [--config <file>] [--no-local] [--format human|json]
okfit style [<name>] [--word <text>] [--check] [--graph mermaid|dot] [--bundle <name>] [--root <dir>] [--config <file>] [--no-local] [--format human|json]
```

`okfit --version` prints `okfit <cli> (engine <engine>, okf <okf>,
config-schema <schema>)` — for example `okfit 0.5.4 (engine 0.6.0, okf 0.3,
config-schema 1.0)`, or `okfit 0.5.4 (engine 0.6.0, okf 0.3, config-schema
1.0) via @okfit/plugin 0.3.7` when installed through the meta-package. The
engine, OKF, and config-schema versions decide what a report says and what
a config may contain; the CLI version is packaging.

`--root <dir>` is the **project root** on every subcommand — the directory discovery
starts from, and, for `init`, where `.config/okfit.toml` is written.
It is never the bundle root; the bundle root is `<project root>/<bundle.path>`
(`okf` by default). Default `--root` is the current directory. It replaced the
`[path]` positional, so positionals are concept targets everywhere.

### `okfit validate`

Loads the config, loads the bundle, runs conformance and lint checks against
it, runs the resolved profile's own checks, and renders every diagnostic.

```console
$ cd my-repo && okfit validate
0 errors, 0 warnings, 0 info in 1 concepts (okf)
$ echo $?
0
```

A run that finds diagnostics prints one line per diagnostic to stdout, then
the summary to stderr:

```console
$ okfit validate --config ./ci-config.toml
warning: unknown profile "legacy-project"; continuing with defaults
(bundle) warning config-unknown-key unknown top-level key "extra_section"
modules/router.md:12:1 error required-key-missing missing required key "description"
1 errors, 1 warnings, 0 info in 4 concepts (okf)
$ echo $?
1
```

Each diagnostic line is `<file>:<line>:<col> <severity> <code> <message>`
(one-based line and column) when the diagnostic carries a range, or
`<file> <severity> <code> <message>` when it does not; a bundle-level
diagnostic (no file at all) prints `(bundle)` in place of `<file>`.
Diagnostics sort by file (so `(bundle)` leads), then range-less before
ranged, then by offset, then by code.

`--skip-provenance` skips the `generated-at-drift` lint's git tier for
this one invocation, without touching the project's `[lint]` table. That
is the `generated-at-drift` lint's tier 2 only — the git-derived date comparison used
for a concept stamped before `x-okfit-integrity.generated.body` existed. The digest
tier still runs: it compares the recorded digest against the body already
in memory, so it spawns nothing and still reports a body edited without a
re-stamp. The Claude Code plugin's PostToolUse hook passes the flag on
every edit-time `validate` call so a git spawn per concept never runs on
keystroke-level edits; CI and the MCP `validate_bundle` tool omit it and
keep both tiers.

When a bundle still uses okfit's old frontmatter key names, `validate` prints one `hint:` line on stderr (human format only). The line points at `okfit sync`, which renames them. It counts the whole bundle, even when positional targets narrow the report. It is not a finding and never changes the exit code.

`--document <bundle-path>` validates one unsaved document: its text is
read from stdin and stands in for that file (bundle-relative, posix, a
`.md` path; a file not yet written under an existing directory is walked
like any other), and nothing is written. A path that is absolute, escapes
the bundle, is not `.md`, or sits under a directory that does not exist,
and a terminal stdin, are usage errors (exit `64`). The MCP
`validate_bundle` tool's `documents` input is the same overlay.

`--target 0.3` reports, as `migrate` diagnostics with ranges, everything in
the bundle that reads differently under OKF 0.3: an undeclared, older or
unparsable `okf_version`, references that resolve only from the bundle root, in any Markdown file of
the bundle (`root-relative-path`) and a Computation section read by a different rule
(`computation-locator`). Only `"0.3"`, the version this okfit implements, is
accepted; any other value is a usage error (exit `64`). The findings print in
the normal per-file list. They never change the exit code, not even after a refused `--fix`.
The human counts line leaves them out, and `summary.migration_findings` carries their count.
Stderr ends with `OKF 0.3: <n> finding(s), <k> fixable with --fix`.
When an un-narrowed `--fix` would refuse a finding that has a fix, that finding is not counted in `<k>`.
The line then ends with `, <r> refused by --fix (run with --fix --dry-run to see why)`.

`--fix` (requires `--target`; refused with `--document`) writes the two safe
fixes: it declares `okf_version` and roots a reference that resolves only from
the bundle root (`/path`). `--only okf-version` or `--only root-relative-path`
(repeatable; requires `--fix`) narrows by kind, positional targets narrow by
file, and `--dry-run` (requires `--fix`) writes nothing. The version fix is
refused while any root-only reference remains unfixed, while any
Attested Computation would have no computation under 0.3 (a `warning`
`computation-locator`), and while a Markdown file has unclosed or unparseable
frontmatter, so its links could not be checked, and while the root `index.md`
frontmatter never closes or does not parse (one `refused:` line per cause), and a concept still
using okfit's old key names is refused until `okfit sync` renames them.
An empty `Computation` section is not a finding, so it never holds the version fix back.
To keep a prose-only `Computation` section, set `okf_version: "0.3"` in `index.md` by hand. Output opens with
`Fixed <n> finding(s) in <m> file(s)` (`Would fix` under `--dry-run`), one
indented `<file>: <fix kinds>` line per changed file (a kind that repeats reads `root-relative-path (2)`), a
`refused: <file>: <reason>` line per refused fix, and `Integrity drifted
(re-verify with okfit verify): <ids>` when a fix changed content whose human
verification was current; then the diagnostics that remain, from a reload.
The exit code is the exit code of what remains.

#### Markdown outside the bundle

Set `files` under `[markdown]` in your config, for example `files = ["*.md", "docs/**"]`, and `okfit lint` also judges those files
by the `markdown/*` rules, and `--fix` fixes them. Without it okfit reads no Markdown outside the bundle.

`hard_wrapped_paragraph = "warn"` under `[lint]` reports paragraphs broken over several source lines, in the bundle and in those files, and `--fix` joins the lines of each paragraph where nothing it knows of would read them otherwise; the rest are only reported. It is off by default. A verified concept whose lines are joined reads as changed until you verify it again.

#### Secrets

With `@betterleaks/sdk` installed in your project, `okfit validate` and `okfit lint` also check the bundle for secrets with
[Betterleaks](https://github.com/betterleaks/betterleaks), by your `.config/betterleaks.toml` or `betterleaks.toml` or its built-in
rules, and report each as `secret-detected`. Without it, or on macOS, where Betterleaks has no build yet, they print
`secrets: not checked (<reason>)` on stderr. Add `--require-secrets` in CI to make that exit `1`. To turn the check and the line off,
set `secret_detected = "off"` in `[lint]`.

`okfit sync --staged` looks at the staged Markdown files too. When one holds a secret it exits `1` and writes nothing, so a
pre-commit hook that runs it stops the commit.

### `okfit init`

Scaffolds a fresh OKF bundle: a thin `.config/okfit.toml`, the
bundle's root and per-directory `index.md` files, a `project.md` stub, and an
initial `log.md` entry — then self-validates the result and exits with
`validate`'s own exit code, so a scaffold that does not validate clean is a
defect.

```console
$ mkdir my-repo && cd my-repo && okfit init
Initialized okf with the software-project profile
0 errors, 0 warnings, 0 info in 1 concepts (okf)
$ echo $?
0
$ find . -type f | sort
./.config/okfit.toml
./okf/conventions/index.md
./okf/decisions/index.md
./okf/index.md
./okf/interfaces/index.md
./okf/log.md
./okf/modules/index.md
./okf/project.md
./okf/references/index.md
```

`init` never overwrites. If any target path already exists, nothing is
written:

```console
$ okfit init
error: refusing to overwrite existing files:
  .config/okfit.toml
  okf/index.md
  okf/log.md
  okf/project.md
  okf/modules/index.md
  okf/decisions/index.md
  okf/conventions/index.md
  okf/interfaces/index.md
  okf/references/index.md
Nothing was written.
$ echo $?
64
```

`init` also refuses when any of the other two project-level names --
`.okfit.toml` or `okfit.toml` -- already exists in the target directory,
and names every colliding file in one error. An ancestor directory's config
is not a collision, but it is not ignored either. Run without `--root` (and
without `--config`) in a directory below an existing project's config -- a
`okfit.toml`, `.okfit.toml` or `.config/okfit.toml` an upward walk finds; a
personal or system config does not count -- `init` and `init --knowledge-repo`
refuse (exit 64, nothing written, before any prompt), naming that config:
the config they would write would shadow it for every command run there. Run
`init` from that project's root, or pass `--root <dir>` to create a separate
nested project deliberately; it then proceeds. A directory that is its own git
repository (a `.git` directory or file at it, or between it and the project's
root) is not refused either: the search for a config stops at the repository
root. Whenever the config `init` writes shadows a
project config above it, a line on stderr after the success lines names that
config. `--config` is as deliberate as `--root`, so it never refuses but still
notes what it shadows; `--add-bundle` is unaffected.

For a repository that holds several bundles and none of its own,
`okfit init --knowledge-repo` writes only a root `okfit.toml`
(`[bundle_set] discover = ["*/okfit.toml"]` and a commented `[contribute]`
block). It is exclusive with `--profile`, `--bundle`, `--config-location`,
`--add-bundle` and `--config` (exit 64, naming both flags).
`okfit init --add-bundle <name>` then adds a bundle in the top-level directory
`<name>` with its own `<name>/okfit.toml`. It works only in a knowledge
repository: it refuses (exit 64, nothing written) without a root config, with a
root config that describes a bundle of its own, when no `bundle_set.discover`
pattern matches `<name>/okfit.toml`, for a name that starts with a dot or is
not one directory name, and when `<name>` exists and is not a directory. It is
exclusive with `--bundle` and `--config-location`; `--config` may name the
root config.

If the repository lints markdown, the bundle needs two exemptions from
markdownlint's defaults, and neither can be satisfied at the source: MD025
(one top-level heading) counts a concept's frontmatter `title:` as its H1,
so the body H1 the spec requires reads as a second one, and the spec shapes
every `index.md` as `# Section` groups, one H1 per concept type. `log.md`
is fine: `init` and `sync` both start it with `# Log`. Add this to a
`.markdownlint-cli2.jsonc` at the repository root, adjusting the bundle
path if `bundle.path` is not `okf`:

```jsonc
"overrides": [
 {
  "combine": "merge",
  "config": { "MD025": { "front_matter_title": "" } },
  "filter": ["okf/**/*.md", "!okf/**/index.md"]
 },
 {
  "combine": "merge",
  "config": { "MD025": false },
  "filter": ["okf/**/index.md"]
 }
]
```

A repository whose lint config cannot express overrides can drop a nested
`okf/.markdownlint-cli2.jsonc` carrying `{ "config": { "MD025": false } }`
instead; the bundle loader ignores non-markdown files.

Or let okfit lint the bundle's markdown: `okfit lint` has markdownlint's rules under `[lint.markdown]`, and rules of its own such as
`hard_wrapped_paragraph`, which markdownlint does not have. In okfit the two exemptions are settings of `single_title`.

`--profile <name>` picks the profile `init` scaffolds for (default: the
config's `bundle.profile`, itself defaulting to `software-project`); an
unrecognised name is a warning, not a failure — `init` continues with the
default profile.

`--bundle <dir>` sets the bundle directory, relative to the project root
(default: the config's `bundle.path`, itself defaulting to `okf`). It is
written to the config's `bundle.path` and is where the scaffold goes. An
empty, absolute, or root-escaping value (`..`) is a usage error (exit `64`).

`--config-location <.config/okfit.toml|okfit.toml|.okfit.toml>` sets where
the config file is written (default `.config/okfit.toml`); all three are
locations discovery already reads.

When the run is interactive, `init` asks for each of the profile, the bundle
directory, and the config location that was not given as a flag, in that
order, with the default pre-selected. Esc or Ctrl-C at any prompt exits `130`
with `cancelled; nothing written`; every prompt happens before the first
write. Piped or scripted runs never prompt and behave exactly as before.

### `okfit context`

Prints the resolved project root, bundle root, config path, profile, and
vocabulary (`types` and `tags` from the merged config) without loading the
bundle. Useful for a script or a Claude Code hook that needs to know where
the bundle lives before deciding whether to run `okfit validate`.

```console
$ okfit context
project root: /abs/path/to/my-repo
bundle root: /abs/path/to/my-repo/okf
config: (none)
profile: software-project
index.md: /abs/path/to/my-repo/okf/index.md (exists)
agent: (unset)

types:
  Convention  A rule contributors and agents must follow.
  Decision  A choice made, the alternatives rejected, and why.
  Interface  A contract others depend on.
  Module  A unit of code with an owner and a boundary.
  Project  The repository's root concept: its purpose, boundaries, and non-goals.
  Reference  Mirrored external material kept under the references directory.

tags:
  architecture  Concerns the shape of the system rather than one module.
  performance  Concerns speed, memory, or resource cost and the trade-offs made for them.
  release  Concerns how changes ship: versioning, changelogs, publishing, and tagging.
  security  Concerns trust boundaries, secrets, permissions, or attack surface.
  testing  Concerns how the system is verified: strategy, fixtures, and coverage policy.
```

`okfit context --type <Type>` prints that type alone and in full, which is what you need before you write a concept of it: its guidance, the keys it requires, each field with its description and allowed values, how `okfit new` makes one, and the sections of its body. Repeat the flag for more types. With `--format json` the output holds `types`, with the same entries as the whole context, beside `schema`, `cli_version`, `bundle_root` and `config_path`. It exits `64` for a type that the config does not declare, and names the ones it does. It cannot be combined with `--trust` or `--index-text`.

`okfit context --trust` also loads the bundle and adds a trust summary:
how many concepts are drifted (edited since a human verified them), stale
(past `stale_after`) or without a current verification (tier `unverified`), plus the first five drifted and
stale ids, sorted. In human output it is a `trust:` line; in JSON it is the
`trust` object (`concepts`, `drifted`, `stale`, `unverified`, `drifted_ids`,
`stale_ids`, `code_changed`, `code_not_recorded`). Without the flag `context` never loads the bundle and `trust`
is `null`. The Claude Code session-start hook passes `--trust`.

`okfit context --index-text` also reads the root `index.md`, confined to the
bundle root, and adds its text (`index_text`, the first 2,000,000 bytes) and
size (`index_bytes`) to the JSON. An index that exists but cannot be read keeps
`index_exists: true` and adds `index_unreadable: true` instead of the text. The
session-start hook passes it, so the index it prints into an agent's context is
read once, by the CLI.

All paths `humanContext` prints are absolute, exactly as the resolved envelope carries them
(never relativized to the current directory the way `validate`'s summary line is) — the
example above reflects that, not a shortened path for readability.

`--format json` uses its own envelope, `ContextEnvelope` (schema 1),
documented in `## --format json` below — never `validate`'s `JsonEnvelope`.
There is no `--profile` flag on `context`; that one belongs to `init`
alone. Config discovery, the `--config` pre-flight, and the K-4
warning all behave exactly as `## Config discovery` describes below.

### `okfit verify`

Appends one attestation, `{ by: human:<id>, at: <now> }`, to a concept's
`verified` list and writes the file back. It also binds the attestation in
`x-okfit-integrity.verified` (`{ by, at, content }`), where `content` is a 16-hex
digest of the body plus the authored frontmatter. A later edit to the concept
reports as the `verified-drift` lint (default `warn`): a signal that a human
should look again, not a gate. A verification also stops counting when the
concept changes after it: under OKF 0.3 §5.3 only a `verified` entry whose
`at` is equal to or later than `generated.at` is current, and the
`verified-before-change` lint (default `warn`) reports a concept whose trust
tier dropped for that reason. The two lints do not overlap: `verified-drift`
does not repeat a before-change verification. The binding also holds a digest of each file
the concept cites, so the `resource-changed` lint (default `info`) can say when that code
changed. A file that could not be recorded is a `not recorded: <value> (<reason>)` line. `<id>` is a concept id with or
without a leading slash or trailing `.md`. The actor is always your own git
identity, resolved from `git config okfit.actor` first, then `[actors].humans`,
`user.email` and `user.name`; there is no `--by`. When `[actors].humans` is non-empty it is
an allow-list (exact ids or `*`/`?` globs, case-insensitive): an unlisted
identity fails with `HumanActorNotAllowedError` (exit `64`), and so does
`--revoke`. Existing entries are never touched or replaced — every
run appends, including a repeat by the same person. `--at <iso>` records a
different instant. An `--at` that is not a timestamp (the message names the expected form) and one more than
5 minutes later than now are both usage errors (exit `64`, also with `--dry-run` and `--format json`), refused
before the config is read (only an explicit `--config` that does not exist is checked first, exit `3`) and before any picker opens; exactly 5 minutes ahead is accepted. okfit refuses (exit `64`, with `--dry-run` too) a verification
whose instant, `--at` or now, is earlier than the concept's `generated.at`, so a
`generated.at` in the future also refuses (commit any change to the concept's body, then run `okfit sync`, which re-stamps a stamp more than 5 minutes ahead, unless a verification dated between now and the stamp would then count: that refusal says sync will not re-stamp it and names the verification, and a human must correct `generated.at` or that verification); an instant
equal to `generated.at` is accepted. A batch (`--all`, `--type`) and a list of several targets skip such a concept
(`skipped <id>: generated.at <stamp> is later than ...`, ending in the step to take) and verify the rest; both pickers leave it out and print one
`left out <id>: ...` line per concept with the same step: run `okfit sync` (after committing any edits to it), check the clock, a human must correct `generated.at` or a verification, or verify at or after `generated.at` or omit `--at`. A `generated.at` later than now by less than 5 minutes is refused with a message to check
the clock, or verify at or after the stamp (`okfit sync` re-stamps only one more than 5 minutes ahead). `--dry-run` runs the same splice and prints the exact
fragment it would write, under a `would write:` line, without touching the
file. Exit `0` on success (a dry run included), `64` on a usage error or a refusal (an unknown target, a contradictory
selection, an `--at` that is not a timestamp or is more than 5 minutes ahead, a concept okfit will not verify), `3` when a
file, the config or your git identity cannot be read, or the write fails.

The write goes through a temp file and an atomic rename, and the target's
mode is preserved on the replacement. A concept without write permission is
refused and left untouched, exiting `3`.

A batch (`--all`, `--type`) skips a `draft` concept (`skipped <id>: status draft, so a batch leaves it out; verify it on its own with okfit verify <id> --stable to settle it, or --draft to keep it a draft`), a `deprecated` one (`status deprecated, so a batch leaves it out, ...; if it is current again, set its status, or verify it with okfit verify <id> --stable`) and one whose current verification by you already covers its content (`already verified by <actor>, and that verification still covers its content; nothing to do; if code it cites changed, read that code and verify it by its id; if it is past stale_after, okfit stale --verify rolls that date forward`); a list of ids attests drafts and deprecated concepts instead of skipping them. The suggested `--stable` or `--draft` command works unless the concept is also not current, in which case that command's refusal says what to do.

A concept whose `status` is outside `draft`, `stable` and `deprecated` cannot be attested as it stands. `okfit verify <id>` with one id refuses it (exit `64`) unless `--stable` or `--draft` is given, which sets the status and verifies in the same write. A list of several ids, and an `--all`/`--type` batch, skip it, before the not-current check, with `skipped <id>: status "<raw>" is not draft, stable or deprecated, so it cannot be verified; set its status in the frontmatter, or verify it on its own with okfit verify <id> --stable or --draft`, and verify the rest; a skipped concept is never written, and a list where every id is skipped writes nothing and exits `0`. The suggested `--stable` command works unless the concept is also not current, in which case that command says what to do.

`verify` also refuses, exiting `64`, a concept that still carries the old
`integrity` block from an older okfit and says to run `okfit sync` first. The
editor's verify action does the same.

`--stable` or `--draft` sets the concept's `status` in the same write as the
attestation, so settling a reviewed draft is one command:
`okfit verify <id> --stable`. Passing both is a usage error (exit `64`), as
is passing either with `--all`, `--type`, no target, or targets that name
more than one concept: promotion is a per-concept decision. One concept named
twice (by id and by path) counts once. A concept already at the requested status gets no status edit. The
human line ends `; status <from> -> <to>`, `; status already <to>` or
`; status (absent) -> <to>`, and a dry run adds a `would set status:` line
with the exact fragment.

Verifying a concept that has drifted since its last verification first
prints the git diff since that verification, then asks to confirm; answering
no writes nothing. The same happens when code the concept cites has changed: the diff of each changed file is printed, up to 200 lines each. If the concept or that code changed or was removed while the question was
on screen, nothing is written and the exit code is `64`; run it again. `--no-diff` skips the diffs and the question. Without a terminal the confirm
cannot be asked, so the verification proceeds as it always did.

`okfit verify --revoke <id>` removes the current actor's own `verified`
entries and clears the `x-okfit-integrity.verified` binding when that actor held it.
It never touches another person's entries. Exit `64` when the actor has
nothing to revoke on that concept; passing `--revoke` with `--all`, `--type`,
`--stable` or `--draft` is a usage error (exit `64`).

`--all` and `--type <Type>` (repeatable) attest in batch: every concept whose
type sets `require_verified`, plus every drifted concept of any type (or, with
`--type`, only the named types) whose verification by you is not already held.
A verification is held when your entry is the latest human entry and is bound
(`x-okfit-integrity.verified`), you pass `[actors].humans`, the entry is current under
OKF 0.3 §5.3, and the binding covers the current content (okfit's own integrity
rule); one made before the concept's last change is not, so the concept is
selected again. A batch skips a
concept and reports why: `draft`, `deprecated`, `unknown-status`, `already-verified` or
`not-current` (its `generated.at` is later than the verification time), or that it changed, was removed or
became a link while the batch ran. A batch never re-attests a
`deprecated` concept; verifying one by id is still allowed.

Bare `okfit verify` in a terminal opens a picker: every concept of a
`require_verified` type whose verification by you is not held (see above), plus every drifted concept of
any type, drafts included and deprecated and unknown-status excluded, grouped by type (↑/↓ move, space toggles, `a` toggles a
section, Enter continues). A confirm step follows, with a "promote K drafts
to stable" toggle that is on by default. With several bundles the confirm lists each bundle it
will write; on a short terminal that list scrolls (`u`/`d`) and yes is unavailable until its last line has been shown. The picked concepts are attested in
one all-or-nothing write; a concept whose `generated.at` is later than the verification time is left out, and one `left out <id>: ...` line per concept names it and the next step. A picked concept whose content changed, or that was removed, since the list showed it is skipped, and the others are verified. When a candidate is drifted, the picker shows a
two-pane screen that previews its diff since the last verification (or why
there is no baseline to diff against). Esc, `q`, Ctrl-C or answering no exits `130` with
nothing written. Without a terminal (a pipe, an agent or CI audience, or
`--format json`) bare `verify` is a usage error (exit `64`).

This is a human-run command: it records **your** attestation that you
reviewed the concept, so no agent, hook, or MCP tool ever invokes it.

### `okfit query`

Read-only lookups over the bundle, backed by the engine's `ConceptQuery`
layer (the same one the MCP `list_concepts`, `get_concept` and
`concept_neighbors` tools use). Bare `okfit query` prints help.

- `okfit query list [--root <dir>]` lists concepts as summaries (id, type, title,
  description, status, tags, path, tier, integrity, stale, staleness). Filters: `--type <Type>` and
  `--tag <tag>` (repeatable, each must be declared by a bundle of the run),
  `--status draft|stable|deprecated` (repeatable), `--verified` (a human's
  verification is current), `--unverified` (no current verification, tier `unverified`), `--drifted`
  (edited since a human verified it), `--code-changed` (a file it cites changed since then) and `--stale` (`stale_after` passed).
  Each line reads `id  status  trust  type  title`, where `trust` is
  `drifted` or the concept's trust tier, followed by `,code-changed` when a cited file changed, then `,stale` when stale or
  `,malformed-stale_after` when `stale_after` cannot be read.
- `okfit query get <id> [--root <dir>]` prints one concept: the summary fields, plus
  `tier:`, `integrity:` (`current`, `none`, or `drifted (<reason>[; edited by
  X at T])`) and `staleness:` (`fresh`, `stale`, `unknown` or `malformed`) lines, and its
  outgoing links. `--format json` also
  includes the raw frontmatter.
- `okfit query neighbors <id> [--root <dir>]` prints a concept's outgoing and
  incoming links.

Exit `0` on success, `3` for an unknown id, `64` for an undeclared type or
tag or for `--verified` together with `--unverified`.

### `okfit sync`

A bundle written by an older okfit keeps its old key names until `okfit sync`
runs: `integrity` is now `x-okfit-integrity`, and each `software-project` field
is now `x-okfit-<field>` (`links_to` is `x-okfit-links-to`). Until then okfit does not see the old
block, so earlier verifications report as no longer current (`verified-drift`),
and a `software-project` bundle also reports `required-key-missing` errors for
the prefixed fields. One plain `okfit sync` renames the keys in
place and reports the ids as `migrated`.

`okfit sync --staged` (the pre-commit hook) only migrates the concepts being
committed, so run a plain `okfit sync` once to move the whole bundle. A concept
sync cannot stamp (uncommitted edits, untracked, no `generated` block) still has
its keys renamed and is reported as both migrated and skipped. The `untracked` and
`dirty` skip lines name their step: add the file to git and commit it, or commit the
change, then run `okfit sync` again (git's index alone is not enough for a plain sync). On a `--staged`
run, a rename that is the only write to a concept restages the whole file, so
the first commit that touches an unmigrated concept also commits any unstaged
edits to it. Run a plain `okfit sync` once and commit the key move on its own
before other work. A project whose own config names a built-in field by its bare
name, in a `[types.<T>.fields.<k>]` table or in that type's `required` list, keeps
`<k>` unrenamed for that type: update that config by hand, then run `okfit sync`
to rename the key.

Sync skips a concept and renames nothing in two cases: `legacy-key-conflict`
(it holds both the old and the new spelling of a key; remove one by hand and run
sync again) and `legacy-key-unsupported` (sync cannot rename the key in that
shape; rename it by hand).

After the move, concepts that carry a profile field and were verified show
`verified-drift`, and a human re-runs `okfit verify` on them. Renaming
`integrity` alone does not affect any verification.

A `generated.at` more than five minutes later than now (a skewed author clock,
a hand edit) makes a verification unable to count (OKF 0.3 §5.3), and
`okfit validate` reports it as the lint `generated-at-future` (default `warn`).
`okfit sync` repairs it unless that would make a verification count: it re-stamps such a concept to now (whole seconds) even
when the recorded body digest matches, and clamps a drifted concept's new stamp to now.
A stamp within five minutes of now, or earlier, is never re-stamped.
When a verification dated between now and the stamp would then count, sync skips the re-stamp and says so, and the lint names that verification instead of promising a repair.
The repair leaves `verified`, `x-okfit-integrity.verified` and `status` alone,
so a human verification made before it stays not current until the human runs
`okfit verify` again.

Sync guards two paths against making a verification count that did not before.
A re-stamp of a future `generated.at` to now is skipped (`verified-after-now`,
with the stamp and the verification's date) when a verification dated between now
and the stamp would then count. A changed concept's new stamp (the author date,
or the staged instant under `--staged`) is capped at now unless a verification
dated between now and it would then count, and is never moved back below the
stamp it replaces when a verification falls between the two: the existing
`generated.at` stays and the body digest is still re-recorded. A kept stamp more
than five minutes ahead is reported `verified-after-now` on that run, so a changed
concept can be in both `written` (or `migrated`) and `skipped`. A kept future
stamp that guards no verification dated after now is re-stamped to now on the
first run. A stamp lowered to the verification of the content being
stamped (the edit, verify, commit sequence) is unaffected. A human has to
correct `generated.at` or that verification; a skip does not change the exit
code. Under `--staged` only staged concepts are re-stamped; run a plain
`okfit sync` for the rest.

When a run that selects the generated mode sees a `generated.at`, or the author
date of a concept whose body changed, more than five minutes later than now, the
local clock may be behind. A human run prints one `warning:` line on stderr, once
per run (an interactive run shows it on the confirm screen, below the plan, instead), naming how many concepts and the latest time; sync keeps acting and the
exit code is unchanged. Under `--format json` stderr stays empty and the envelope
carries an optional `clock_behind` object (`now`, `latest`, `concepts`).

### `okfit bundles`

`okfit bundles` lists the checkouts the project declares and where each stands; it changes nothing and
runs no network command unless `--fetch` is given. `okfit bundles mount` makes declared checkouts present
(clones a missing clone, adds a missing submodule) and never moves a submodule off its pinned commit.
`okfit bundles update` fast-forwards each checkout and, for a submodule, stages the new pin without
committing it. Both skip a checkout with local work (uncommitted changes, local commits, another branch)
and never discard anything; only checkouts declaring `kind = "submodule"` or `"clone"` are managed.
Exit `0` includes a skipped or unavailable checkout; `64` is an unknown checkout name or a config error;
`1` is a git failure on a checkout or a named checkout that is invalid. The full contract is
[`interfaces/cli-commands`](https://github.com/okfit-dev/okf/blob/main/tooling/interfaces/cli-commands.md)'s.

### `okfit mv`

`okfit mv <from> <to>` moves a concept to a new path inside the bundle and
rewrites every reference to it (body links, path fields, `x-okfit-supersedes`,
Publication `x-okfit-renders`), keeping each reference's spelling. `<to>` is an id or a
path; `.md` is added when missing. `--dry-run` prints the plan and writes
nothing. A rewritten concept that a human had verified drifts and needs re-verifying (`okfit verify`); run `okfit sync` afterwards to regenerate index.md and the generated stamps. `mv` keeps a file's UTF-8 byte-order mark and,
when a concept's recorded `x-okfit-integrity.generated.body` matched its body before the move,
re-records it, so `sync` keeps that concept's `generated.at`; a concept whose digest was
already stale, was never recorded, or is still on okfit's old key names is re-linked
but not re-recorded; once the move is committed, the next `okfit sync` re-stamps its `generated.at`, or reports the concept when it cannot edit
its frontmatter (both key spellings present, an old key that `sync` cannot rename in place, or an integrity block in a layout okfit does not edit). Refusals (destination exists, outside the
bundle, a reserved file, an unlocatable link, a file that changed since it was read) are exit `64` with nothing
written.

In a project with several bundles, `mv` also rewrites the named references and relative body links to the
concept that the other writable bundles hold, and lists each one it left with the reason (a read-only bundle, for
example). Those never stop the move. Bundles that are not mounted get one note on stderr. If a write fails part way, the exit
code is `3` and the error names the files already written and how to finish. The exception is a symbolic link found at a
file `mv` is about to write: that is `write-refused`, exit `64`, even after other files were written, and the error names
those files. A link found at the destination directory after the writes is exit `3`.

`mv` does not change the globs in `[overrides.<id>] files`, so an override that named the old path stops applying to the
moved concept. `override-unmatched` warns only when the glob then matches no file.

### `okfit new`

`okfit new <type> --set name=value ...` makes one concept through its type's scaffold: the
frontmatter, body and file name `okfit context` lists under the type's `scaffold` (a type with no
`[types.<Name>.scaffold]` gets a derived one, whose body holds the heading of each section the type's
shape requires). Give one `--set` per option; a value is one line of text. The
file goes into the project's own bundle, or the one `--bundle` names, and is written whole, never over an
existing file, through a link, or as `index.md` or `log.md`. When the config sets `[actors] agent`, the
`generated` block names that actor and the clock; `verified` is never written. A key the type requires that the
scaffold cannot write (a list such as `sources`) is listed as "still to add by hand". `--dry-run` prints the file
it would make and writes nothing. Every refusal (an undeclared type, a missing or unknown option, a bad value, a
link, an existing file or one that differs from it only in letter case or Unicode form, a path the file system cannot hold, a
read-only bundle) is exit `64` and writes no file; run `okfit sync` and
`okfit validate` afterwards. Example:

```bash
okfit new Decision --set title="Use Effect v4" --set description="Why the engine is on Effect v4."
```

```text
created okf/decisions/use-effect-v4.md (Decision)
next: write the body, then okfit sync and okfit validate
```

`--format json` prints one schema-1 envelope (`bundle`, `type`, `file`, `path`, `dry_run`, `pending`,
`generated_by`, `exit_code`). The full contract is [`interfaces/cli-commands`](https://github.com/okfit-dev/okf/blob/main/tooling/interfaces/cli-commands.md)'s.

### `okfit style`

Looks up the writing rules of a bundle. The rules come from plugins, and `[bundle] style` selects a style: `plain`, which okfit ships, or one of a plugin you declare.

```toml
[bundle]
style = "plain"
```

A finding of `okfit validate` ends with the name of its rule, as in `"in order to": write "to" (okfit/to)`. Ask for that rule, or for a word before you choose it:

```console
$ okfit style --word "in order to"
"in order to": write "to" (okfit/to)
  particle: Gives the purpose of an action.
  Write "to" alone before the verb.
```

- `okfit style` lists the rules of the selected style by group.
- `okfit style <name>` prints one rule, group or style, such as `okfit/to`.
- `okfit style --check` runs the rules on their own examples and exits `1` when one is wrong. Run it after you write a rule.
- `okfit style --graph mermaid` (or `dot`) prints the rules and how they are connected as a diagram.

The command loads no bundle and writes nothing. A word that no rule knows is an answer and exits `0`; an unknown name exits `64`. To write rules of your own, see [`@okfit/sdk`](../sdk/README.md#write-style-rules).

## Several bundles

A project whose config describes several bundles (a bundle set, with bundles of its own
or mounted from another repository) takes `--bundle <name>` on every command that reads
config, plus `--no-local` and `--verbose`. A command with no target acts on every present
bundle it may act on, and `--bundle <name>` narrows it to one; a command with a target acts
on the bundle that holds the target. A project with one bundle behaves as it always did,
down to the JSON bytes.

- `validate`, `lint`, `stale` and `query list` report every bundle under a `bundle <name>
  (<path>)` heading.
- `verify` (bare and `--all`/`--type`) and `stale --verify` act on every bundle you may
  write. The picker lists them in one screen grouped by bundle, each heading naming the
  identity that bundle will attest as; a bundle that refuses you (read-only, no usable
  git identity, an identity its `[actors].humans` does not list, or one that cannot be
  read) appears in the footer, never as a row. The drift preview shows invisible, bidi and
  control characters as `<U+XXXX>` markers instead of hiding them. A read-only bundle you
  name with `--bundle`, or the only one, is a usage error (exit `64`) before the picker
  opens; among several, `--all` and `--type` skip it with a note on stderr, and the picker
  shows it as a footer line (only the footer lines the screen had to cut are printed to stderr
  when it closes). With `--type`, a bundle that does not declare the type is skipped with
  `note: skipped bundle "<name>": type "<T>" is not declared`, and it is exit `64` only when none
  declares it. A lone read-only bundle is `64`; several read-only bundles are skipped with exit
  `0`. Ctrl-C between bundles leaves the earlier bundles written and the later ones untouched
  (exit `130`), and the picker skips a concept whose file changed since it was shown. With `--format json`, one
  bundle prints the usual `VerifyBatchEnvelope`; several print an array with one envelope
  per bundle, each naming its `bundle`, and a bundle that refused or failed carries
  `refused` (`reason`, `message`) in place of `verified_by` and `verified_at`, with its own
  `exit_code`.
- `validate --target 0.3 --fix` fixes every bundle in scope (positional targets scope it);
  a read-only bundle is skipped with a note, and `--dry-run` plans it too. Under
  `--format json` the `fixes` object gains `by_bundle`, one entry per bundle with its own
  `applied`, `refused`, `drifts` and `dry_run`, and `failed` or `skipped: "read-only"`
  where it applies; read `by_bundle`, because the top-level `drifts` is empty.
- `validate --document <path>` overlays the bundle `--bundle` names, else the only bundle,
  else the one bundle where the file exists, else the one where its directory exists;
  otherwise it is exit `64` asking for `--bundle`.
- `query browse` opens one browser over every bundle; a neighbour in another bundle shows
  as `<bundle>: <id>` and Enter follows it when that bundle is browsed; otherwise it is drawn dim
  and nothing happens.
- `sync --publication <id>` acts on the bundle that holds the id as a Publication, and
  restamps a render source written `name:path` from the mounted bundle it names. A source that is
  not mounted keeps its digest, with a note on stderr; an undeclared, missing or non-concept source
  is exit `64`. Several holders are exit `64` asking for `--bundle`.
- An id several bundles hold (`verify <ids>`, `query get`, `query neighbors`) is exit `64`
  asking for `--bundle`; `mv` acts on the bundle its target lies in, and rewrites the
  references to it in the other writable bundles.

The exit code is the highest across bundles. Stdout holds results; in text output a skipped
or refused bundle is one line on stderr (`--format json` carries a refused bundle as an
envelope on stdout).

## Using a plugin

A plugin adds concept types, tags, writing styles, checks and profiles. It is a file of your project or an npm package. Declare it in `okfit.toml`, and choose one of its profiles if you want one:

```toml
[plugins.recipes]
path = "tools/recipes.ts"

[bundle]
profile = "recipes/cookbook"
```

`okfit context` lists each plugin with what became of it. One that does not load gives a `plugin-unloadable` finding in `okfit validate`, with the reason.

### `okfit plugins install`

A plugin that is an npm package can come from your project's `node_modules`, or okfit can download it for you:

```toml
[plugins.recipes]
package = "@acme/okfit-recipes"
version = "1.2.0"
```

```console
$ okfit plugins install
installed     recipes  @acme/okfit-recipes 1.2.0
```

The package goes into okfit's own cache, not into your project, and every project of yours that declares the same version uses it. A copy in `node_modules` comes first. No other command downloads a plugin, so run this one in CI before `okfit validate`. It needs an exact `version`, and it exits `1` when a package could not be downloaded.

okfit downloads from the registry your own npm settings name, with your own credentials. It does not read the project's `.npmrc`, because a repository you cloned could use one to send your token to another host. For a package in another registry, add `registry = "https://npm.example.com/"` to the plugin's table and keep the credentials in your own `.npmrc`.

The archive must match the hash the registry gives. The command runs no script of the package and no plugin, not even one you already have, so it can also replace a plugin that crashes okfit. A package that has `dependencies` is refused: add that one with your project's package manager. `--force` downloads again a package that okfit already has. okfit does that by itself when your npm settings now name another registry than the copy came from.

### Trust

Declaring a plugin is trusting it: every okfit command that reads the config, except `okfit plugins install`, runs its code with your permissions. Read `[plugins]` before you run okfit in a repository you do not know. `load_plugins = false` at the top of a config keeps every plugin off, and in your user-level config it does so in every project. A repository your config mounts runs its own plugins only when its `[checkouts.<name>]` says `trusted = true`, or when your project declares the same package at the same version. Outside any git repository, a config found in a directory above runs no plugin, unless you name it with `--root` or `--config`.

To write a plugin, see the README of [`@okfit/sdk`](https://github.com/okfit-dev/okfit/tree/main/packages/sdk#readme).

## Config discovery

With no `--config` flag, `okfit` walks upward from `--root` (default:
the current directory). In each directory it checks `<dir>/.okfit.toml`,
then `<dir>/okfit.toml`, then `<dir>/.config/okfit.toml` before moving
up one level, so a child directory's `okfit.toml` always beats a
parent's `.okfit.toml`. The walk stops at the root of the git repository
that holds the directory, so a config above the repository is never
found. Past the project it falls back to
`$XDG_CONFIG_HOME/okfit/config.toml` (and `$XDG_CONFIG_DIRS`), then the
OS-native config directory
(`~/Library/Application Support/okfit/config.toml` on macOS,
`%APPDATA%\okfit\config.toml` on Windows), then `/etc/okfit/config.toml`
on Linux and macOS. First match wins; nothing merges across levels. The
repository root is the nearest directory with a `.git` directory or file;
`okfit` looks for the entry and does not run git to find it.

The project root anchors on the matched file's own directory -- except
for `.config/okfit.toml`, which anchors on the parent of `.config`. An
XDG, native, system-tier or absent config anchors on the current
directory instead.

Outside a git repository the walk goes on to the filesystem root, and so
reaches `$HOME`. There `~/.config/okfit.toml` and `~/okfit.toml` are
**project-tier** files, not the personal defaults they look like: they win
over the XDG tier and anchor the project root at `$HOME`. From inside a
repository they are not found. Personal defaults belong at
`$XDG_CONFIG_HOME/okfit/config.toml` (note the extra `okfit` directory),
not directly under `~/.config/`.

`--config <file>` bypasses discovery entirely — no upward walk, no XDG probe
— and anchors the project root the same way. An explicit path inside a
`.config` directory anchors on that directory's parent, exactly as a
discovered one does. A path that does not exist is a hard failure:

```console
$ okfit validate --config ./missing.toml
error: config path not found: /abs/missing.toml
$ echo $?
3
```

A config's `okf_version` is only what `okfit init` and `okfit sync` write into a
bundle-root `index.md` that declares none. The bundle's own declaration decides
how it is read, and `--format json` reports it (`null` when the bundle declares none).

## Exit codes

| Code | Meaning |
| --- | --- |
| `130` | Interrupted (Ctrl-C) |
| `64` | Usage error (an unknown flag, subcommand, or flag value) or a refused request: a file `init` or `new` would overwrite, a link okfit will not write through, a concept `verify` will not verify |
| `3` | Infrastructure failure: bad `--config` path, malformed or unreadable config, unset `HOME`, unreadable bundle root, or a write that failed |
| `2` | One or more conformance diagnostics of severity error |
| `1` | One or more lint or profile diagnostics of severity error; for `okfit style --check`, a wrong example or a style that cannot be used |
| `0` | Otherwise |

Higher wins when several apply. Warnings and info never change the exit
code.

A usage error the argument parser rejects (`okfit validate --only bogus`) prints
help and the error on stderr and leaves stdout empty. When the command takes
`--format` and the arguments ask for `--format json` (a `--format json` pair or a
`--format=json` token), stdout carries one error envelope instead: `exit_code`
`64`, `error.tag` the first parse error's tag (`InvalidValue`,
`UnrecognizedOption`, ...), and `error.message` the errors' messages joined with
a semicolon and a space. A command without `--format` (`okfit init`, the bare
`okfit query` group) prints no envelope: `--format json` there is an ordinary
usage error. An explicit `--help` prints help on stdout and no envelope.

`okfit context` never produces `1` or `2`: it prints orientation data and
never runs conformance or lint checks.

## `--format json`

`okfit validate --format json` prints exactly one JSON document to stdout and
nothing else (no summary line, no warnings — those still go to stderr):

```json
{
 "schema": 1,
 "okfit_version": "0.5.4",
 "engine_version": "0.6.0",
 "producer": "okfit",
 "distribution": null,
 "okf_version": "0.3",
 "root": "/abs/path/to/my-repo/okf",
 "profile": "software-project",
 "exit_code": 1,
 "summary": {
  "conformance_errors": 0,
  "lint_errors": 1,
  "lint_warnings": 1,
  "lint_info": 0,
  "profile_errors": 0,
  "migration_findings": 0,
  "concepts": 4
 },
 "diagnostics": [
  {
   "source": "core.lint",
   "file": "",
   "code": "config-unknown-key",
   "severity": "warning",
   "message": "unknown top-level key \"extra_section\""
  },
  {
   "source": "core.lint",
   "file": "modules/router.md",
   "code": "required-key-missing",
   "severity": "error",
   "message": "missing required key \"description\"",
   "range": { "offset": 87, "length": 9, "line": 11, "character": 0 }
  }
 ]
}
```

A comment in a file suppresses a lint finding there. Name at least one code, as
the report spells it, or a namespace such as `markdown/*`:

```markdown
<!-- okfit-disable-next-line broken-links, markdown/line-length -- why -->
<!-- okfit-disable markdown/no-inline-html -->
<!-- okfit-enable markdown/no-inline-html -->
<!-- okfit-disable-file stale -->
```

A conformance error cannot be suppressed. A named code that suppressed nothing is
`suppression-unused`, and a code that does not exist or cannot be suppressed is
`suppression-invalid`. To silence a code for a path or a kind of file, set it to
`off` in an `[overrides.<id>.lint]` table instead.

A diagnostic's `source` says where the finding comes from. It is an open string:
its values today are `core.conformance`, `core.lint`, `profile`, `migrate` and
`markdown`, and a script that reads the report
must accept a value it does not know.

With `--target 0.3` the envelope also carries `target` and each `migrate`
diagnostic may carry `fix` (`okf-version` or `root-relative-path`); with
`--fix` it adds `fixes` (the engine's `JsonFixes`): `{ applied: [{ path, fixes }],
refused: [{ file, code, reason }], drifts: [id], dry_run }`.

`engine_version` and `okf_version` are the pair to compare across reports:
the MCP server's `validate_bundle` tool returns this same envelope with the
same two values over one bundle, and differs only in `okfit_version` (its own
version) and `producer` (`@okfit/mcp`). `distribution` names the
meta-package the bin was installed through (`{ "name": "@okfit/plugin",
"version": "0.3.7" }`) and is `null` for a direct install. `profile` is
`null` when the config sets `bundle.profile = "none"` or names a profile
`okfit` does not recognise. `range` is zero-based, exactly as
`@okfit/core` computed it, and omitted for a range-less diagnostic.

An infrastructure failure under `--format json` prints a different, smaller
envelope to stdout and exits `3`:

```json
{ "schema": 1, "okfit_version": "0.5.4", "engine_version": "0.6.0", "distribution": null, "exit_code": 3, "error": { "tag": "ConfigPathNotFoundError", "message": "config path not found: /abs/ci-config.toml" } }
```

`init` has no `--format`; it is human output only.

`okfit verify --format json` prints `VerifyEnvelope` (`schema`, `okfit_version`,
`engine_version`, `distribution`, `id`, `path`, `verified`, `status`,
`dry_run`, `exit_code`, and `prior_integrity` when the concept was drifted and the diff was shown), where `status` is `{ "from": ..., "to": ... }` when
`--stable` or `--draft` was given and `null` otherwise. With `--all` or
`--type` it prints `VerifyBatchEnvelope`, whose `skipped[].reason` is one of
`draft`, `deprecated`, `unknown-status`, `already-verified`, `not-current`,
`changed-during-read`, `symlinked` or `symlink-escape`.
With `--revoke` it prints a revoke envelope carrying `removed` (how many of the
actor's entries were removed), `binding_cleared` (whether `x-okfit-integrity.verified`
was cleared) and `revoked_by` (the actor).

`okfit query list --format json` prints `QueryListEnvelope` (`total`, `items`);
`query get` prints `QueryGetEnvelope` (`concept`: the summary fields plus
`frontmatter` and `links`, and a `drift` object (`reason`, `edited_by`,
`edited_at`) or `null`); every summary carries `tier`, `integrity` and
`stale`; `query neighbors` prints `QueryNeighborsEnvelope`
(`id`, `outgoing`, `incoming`). Each carries `schema`, `okfit_version`,
`engine_version` and `distribution`.

`okfit context --format json` prints its own envelope, distinct from the
one above:

```json
{
 "schema": 1,
 "config_schema_version": "1.0",
 "cli_version": "0.17.0",
 "project_root": "/abs/path/to/my-repo",
 "bundle_root": "/abs/path/to/my-repo/okf",
 "config_path": null,
 "profile": "software-project",
 "profile_requested": null,
 "profile_plugin": "okfit",
 "profile_description": "...",
 "plugins": [{ "name": "okfit", "origin": "builtin", "declared_as": null, "version": null, "description": "What okfit ships: the software-project profile, with its types, tags, writing style and checks.", "state": "loaded", "reason": null }],
 "index_path": "/abs/path/to/my-repo/okf/index.md",
 "index_exists": true,
 "actors": { "agent": null },
 "types": [
  { "name": "Project", "description": "The repository's root concept: its purpose, boundaries, and non-goals.", "guidance": "..." }
 ],
 "tags": [
  { "name": "architecture", "description": "Concerns the shape of the system rather than one module." }
 ],
 "trust": null
}
```

Every top-level field is present, even when unset (`config_path`, `profile`, `profile_requested` and `actors.agent` are `null`, never an omitted key), except `style`: it is omitted when the bundle selects no writing style or one that cannot be used.

`profile_requested` is the profile name the config asked for after the
default rule, and is `null` only when no config file was found at all.
`profile` keeps its original meaning: the resolved profile's name, or
`null` when the requested name is unknown (or the config sets
`bundle.profile = "none"`). The two differ only when a config names a
profile `okfit` does not recognise — `profile` is `null` but
`profile_requested` still names what was asked for, so `okfit context
--format human` prints `profile: (none) (requested <name>, unknown)` in
that one case.

`plugins` lists the plugin okfit ships that the profile is of, then every plugin the config declares, loaded or not. `origin` is `builtin`, `path` or `package`, `declared_as` is that path or package as the config writes it, `description` is what the plugin says it is (`null` when it does not say or did not load), and `state` is `loaded`, `retained` (an earlier version runs, because the current one does not load) or `refused` (it did not load), with the `reason` for the last two. `profile_plugin` names the plugin the profile is of, and `profile_description` is what the profile says it is; both are `null` when `profile` is. The human format names the plugin on the `profile:` line and prints a `plugins:` block, where a refused plugin reads `NOT LOADED` with a `why:` line under it.

`codes` lists okfit's own codes and those the plugins declare (`{ code, owner, source, default, severity, description }`, sorted by code), and
each entry of `types` carries `origin` (`plugin`, `project` or `both`), `plugin` (the plugin it is from, `null` for the project's own), `scaffold`
(`{ file, options }`, how `okfit new` makes the type; `null` with `scaffold_error` saying why
when it does not fit) and `shape` (`{ lead, extra_sections, order, sections, notes }`, the sections a
body of the type holds with every default filled in and what of the declaration has no effect; `null`
for a type with no shape), and each entry of `tags` an `origin` and a `plugin`. A plugin's own text in these
(`version`, `description`, a code's and a scaffold option's description, a section's heading and
aliases) is one plain line of at most 500 characters; the human format adds a `profile description:` line,
a `codes:` block, and a `scaffold:` and a `shape:` line under each type.

Each entry of `types` also has `pending`: the required keys `okfit new` leaves out when it is given only the options `scaffold` marks required, such as a Reference's `sources`. The list is empty when there are none. The human format ends the `scaffold:` line with them (`; add by hand: sources`).

`markdown_rules` lists each Markdown rule that reports somewhere in the bundle, with its `code`, its `key` in `[lint.markdown]`, markdownlint's `name` for it (`MD013`, or `null`), its `description` and its `severity`. `settings` and `overrides` are there when the config sets some. A rule that is off everywhere is left out. The human format prints them as a `markdown rules:` block, and nothing when only okfit's own rule is on.

`style` (`{ name, description, limits, groups, rules, lookup, origin, plugin }`) is there only when the bundle selects a writing style with `[bundle] style` and that style can be used. `limits` has one line for the smallest limit of each kind, sentences and paragraphs, `groups` the groups with the number of rules in each, and `rules` the number in all. `lookup` says how to read a rule: `okfit style <rule> or okfit style --word <text>`. The human format prints them as a `style:` block at the end.

## Message conventions

Every message `okfit` prints is lowercase, starts `error:` or `warning:`,
never ends with a trailing period, and renders a path relative to the
current directory when the path is under it, absolute otherwise. Colour,
when stdout is a TTY and `NO_COLOR` is unset or empty (the
[no-color.org](https://no-color.org) rule: any non-empty `NO_COLOR` value
disables colour), wraps only the severity word — never the code, the
path, or the message text.

## License

[MIT](LICENSE)
