# okfit agent plugin (pluginfinity source)

The pluginfinity source of the okfit plugin. `pluginfinity build` turns it
into a Claude Code plugin (`builds/claude/`) and a GitHub Copilot plugin
(`builds/copilot/`). It is the private workspace package
`@okfit/ai-plugins`, which exists only for changesets versioning: its
version is every built manifest's version, and `.changeset/config.json`
mirrors a bump into both built `plugin.json` files. Releases are tagged
`@okfit/ai-plugins@<version>`. The `pluginfinity` CLI and bats helper come
from the repository root's `node_modules`.

Never edit a file under `builds/`: edit the source, run `pnpm plugin:build`
from the repo root, and commit `builds/` with it. `pnpm plugin:check`
fails when `builds/` differs from a fresh build. Never write a
`hooks.json`, a manifest, or a server file by hand (Claude servers are
written inline into `plugin.json`; never ship a root `.mcp.json` or
`.lsp.json`, which the build rejects), and never
create `hooks/lib/pluginfinity/` — the build writes all of them. Biome and
the Markdown lint (`exclude` in `.config/okfit.toml`) ignore `plugin/builds/**` so commit-time formatting never
drifts the build.

## Layout

```text
plugin/
  pluginfinity.config.ts               -- name, metadata, hooks, MCP + LSP servers, targets
  min-cli.ts                           -- MIN_CLI_VERSION, injected as OKFIT_MIN_CLI_VERSION (bump only when a hook or skill needs a newer CLI)
  package.json                         -- its version is every built manifest's version
  CHANGELOG.md, README.md, CLAUDE.md   -- not shipped
  skills/<name>/SKILL.md               -- twelve skills; a `targets.copilot` block only where `Bash(...)` rules must collapse to `Bash`
  agents/okf-docs.md, okf-publisher.md -- tool names and `{{tool …}}`/`{{agent …}}` body tokens render per host
  hooks/
    lib/okfit/okfit-cli.sh             -- okfit_cli (the plugin's own helper)
    session-start/orientation.sh       -- one `okfit context` call, builds additionalContext
    post-tool-use/validate.sh          -- bundle-scoped; context then validate <file>
    post-tool-use/write-targets.mjs    -- built from src/validate/ by `pnpm build:hooks`; git-ignored
    pre-tool-use/guard.sh              -- bash wrapper: maps each host's tool call onto guard.mjs and emits the deny
    pre-tool-use/guard.mjs             -- built from src/guard/ by `pnpm build:hooks`; git-ignored
    stop/remind.sh                     -- bash wrapper: maps the Stop event onto remind.mjs and emits the block
    stop/remind.mjs                    -- built from src/stop/; reminds once per distinct set of unsubmitted edits; git-ignored
  src/guard/                           -- main, roots, path, targets, patch, deadline, cache: the access guard's TypeScript; trust, inert: the profile-code grant guard (see below)
  src/validate/write-targets.ts        -- the validate hook's shell reader, on src/guard/targets.ts
  src/stop/                            -- main, fingerprint, record: the Stop reminder's TypeScript (runs the CLI through guard/cache.ts; record.ts reads a checkout's in-flight record, version 2, and is shared with the monitor)
  src/settle-monitor/                  -- main, lines: the settle monitor (`linesFor` is pure; main polls `okfit bundles settle --remote-only`)
  monitors/settle.sh                   -- launcher of the Claude-only settle monitor; execs settle.mjs
  monitors/settle.mjs                  -- built from src/settle-monitor/; git-ignored; shipped to the Claude build only (`claude.files`)
  bin/
    start-mcp.sh, start-lsp.sh         -- launchers on the pluginfinity server library
  builds/{claude,copilot}/             -- generated, committed, never edited
  __test__/
    lib/common.bash                    -- loads pluginfinity's bats helper; render, context_text, assert_stop
    lib/render-fixture.sh              -- __REPO_ROOT__ substitution
    fixtures/                          -- hook stdin envelopes, plus bundles/clean/ for the real-CLI smoke test
    manifest.bats, launchers.bats, session-start-orientation.bats, session-start-settle.bats,
    session-start-submit.bats, session-start-held.bats, session-start-secrets.bats, post-tool-use-validate.bats, pre-tool-use-guard.bats, stop-remind.bats,
    settle-monitor.bats, agent-skill-registration.bats, bundle-guidance.bats
```

The hook and launcher suites run against `builds/<target>/`, once per host,
so build before running them.

Kill switches: `OKFIT_HOOKS=off` disables all four hooks; `OKFIT_SESSION_HOOK=off`
and `OKFIT_VALIDATE_HOOK=off` disable one each. Comparison is exact-string
`off` only — no `0`/`false` widening. `hooks/lib/okfit/okfit-cli.sh#okfit_cli`
resolves the CLI in exactly this order: `$OKFIT_CLI_CMD` (a command string,
word-split, unquoted at the call site so a multi-word override works — the
BATS stubbing seam) → `<project_dir>/node_modules/.bin/okfit` → `okfit` on
`PATH`. If none resolves, the function returns `1` and prints nothing; hooks
never fall back to `npx`.

`orientation.sh` gets the root index's text from `okfit context --index-text` (read once, confined to the bundle
root, #524) and reads `index_path` itself only for a CLI that rejected `--index-text` as an unknown flag (exit `64` with an
empty stdout or the `UnrecognizedOption` tag). A newer CLI that fails, or reports `index_unreadable`, gets the "could not be read" line and the
path is never opened. It prints instructions and a compact map, never a dump: the
header, a "how to work" block naming the MCP tools (or the `okfit` CLI commands
when the project has no usable bundle of its own, so a call names one: `bundle_root` null, or an own bundle
whose directory is missing, not a directory or unreadable), the checkouts and
declared bundles (printed first so a cut never drops their warnings), one line per type (name and a one-line description
of at most 100 characters cut at a word boundary, shortened to 60 and then dropped
when the list passes 2,000 bytes), the root index's title, description
and body (whole under 1,500 bytes, else all its headings and then its links), then
the tags and the closing notes. The index body is fenced: every line carries
a `|` prefix and the section ends with `[end of index.md]`, so a bundle's file
cannot forge the hook's own blocks. A type's required fields and guidance are
`describe_vocabulary`'s job. The whole block is at most 6,000 bytes, and every
section is capped and says so when cut: each cut goes through `cap_bytes`, a
character-boundary, line-boundary cut that never pipes into `head -c` (a SIGPIPE
there, under `pipefail`, ended the whole hook) and reads bytes unsigned for
macOS `/bin/bash` 3.2. Every string printed from config or from a bundle's files
is untrusted and goes through the one jq library `JQ_LIB` (`clean`, `cline`);
the contract is `okf/interfaces/plugin-hooks-contract.md`. The tool spelling
comes from the hook library's `hook_tool_prefix`, so it is right on both builds.

`pluginfinity.config.ts` declares `SessionStart` orientation (no matcher)
and `PostToolUse` validate on `Write|Edit|Bash` — **not** `PreToolUse`:
`PreToolUse` fires before the edited file exists on disk, and `okfit
validate` has nothing to read at that point. The write has already landed by
the time `PostToolUse` fires, so a block from that hook is a stop-and-fix
signal, not a prevention. The hook keeps four jobs (LSP phase 4,
decision 8, plus #476 and #434): it blocks on a `core.conformance` diagnostic for the edited
file, and on a `secret-detected` one at `error` (`secret_text`: okfit's own message and the line, never the file's text), and it reads the written file to block a `Write` (warn an `Edit`) of a
concept with no `generated.by` when the config sets `actors.agent`
(a file with no frontmatter `type:` is not a concept and is judged by the lint alone). A third
check, from the `core.lint` code `non-concept-unlisted`
([#476](https://github.com/okfit-dev/okfit/issues/476), OKF 0.3 R8), stops
a typeless `.md` the config does not list under `[bundle] non_concepts`: a
`Write` blocks, an `Edit` warns, and the reason quotes the glob list from the
lint's own message (the hook never parses config). No key or an older CLI
means no lint, so no block. A `Bash` authoring write (`>`, `tee`, `cp`) of a
typeless bundle file adds one scoped `okfit validate` call for it, whose secrets also block; a typed concept written by `Bash` gets no such call, and edit-like
`Bash` writes are never validated. Copilot
honours no `PostToolUse` block, so there `okfit_stop` sends the same reason
as `additionalContext`. A `Bash` call gets the `generated.by` check and the typeless-file check
([#223](https://github.com/okfit-dev/okfit/issues/223)): the command is read
for write targets by `write-targets.mjs`, the guard's own parser
([#548](https://github.com/okfit-dev/okfit/issues/548)), before `okfit context`
is spawned, so a command with no `.md` write target (`cat README.md`) costs
nothing; `cd` is followed, heredoc bodies are not commands, and
`$CLAUDE_PROJECT_DIR` is the one variable expanded. Without `node` it checks
nothing. Targets are kept when they are existing, non-reserved files in the own
bundle or, outside it, in the deepest present declared bundle.
The `Write`/`Edit` split carries over: authoring writes (`>`, `>|`, `tee`,
the `cp`/`install` destination) block; edit-like writes (`>>`, `tee -a`,
`sed -i`/`perl -i`, the `mv` destination) only warn, so a human concept
touched by `sed -i` is never force-attributed. One command with both kinds
blocks and lists every offender. The hook reads CRLF and BOM-prefixed
frontmatter like LF ([#483](https://github.com/okfit-dev/okfit/issues/483)).
It compares physical paths (`physical_path`: `cd … && pwd -P` of the directory,
basename kept, a symlinked file left alone), so a symlinked path form does not
skip its checks ([#486](https://github.com/okfit-dev/okfit/issues/486)).
A `Write`/`Edit` of a file outside the project's own bundle (or in a set with no bundle of its own, `bundle_root` null) that lies inside a present declared bundle (the envelope's `bundles`) is validated like the single-bundle case, and a read-only bundle adds a line saying so; a file inside the own bundle takes the one-bundle path unchanged. A file in no present bundle, or an envelope with no `bundles` key, is a no-op.
Unreadable writes slip through; `okfit sync` backfills `generated` from
`actors.agent`. Copilot's shell tool is `bash`, which the script accepts
beside `Bash`. It no longer emits `additionalContext` for
`core.lint` or profile diagnostics — the registered language server
delivers those with precise ranges.

`pluginfinity.config.ts` also declares a `PreToolUse` access guard on
`Write|Edit|MultiEdit|NotebookEdit|Bash|create|edit|bash|apply_patch|str_replace_editor` (timeout 10). It denies a
write, or a shell command that reads as one, whose target lies under a checkout or
bundle the project mounts read-only (`access = "read"`). `guard.sh` only maps tool
names and emits the host's deny; `src/guard/` decides and is bundled by tsdown
into `hooks/pre-tool-use/guard.mjs` (`pnpm build:hooks`, which the root
`plugin:build` runs before `pluginfinity build plugin`; each bundle must stay under
512000 bytes). The same build writes `hooks/post-tool-use/write-targets.mjs` and
`hooks/stop/remind.mjs`, and `monitors/settle.mjs`, each with a `<name>.mjs.LICENSES.txt` beside it. The built
files under `hooks/` are git-ignored and their copies under `builds/` are
committed. The test helper `__test__/guard/build-bundle.ts` rebuilds when a file under
`src/`, the tsdown config, `package.json` or the lockfile is newer than a bundle, and
publishes each bundle by rename from a private directory (`OKFIT_HOOKS_OUT`). Unlike the other hooks it caches the CLI's answer
across calls (one file per project under `<tmpdir>/okfit-guard-<uid>`, valid while
the config files', each listed bundle's `okfit.toml`'s and the project's own `okfit` link's modification times and inodes match and no `okfit.toml` it does not know lies above the target), has no switch of its own beyond `OKFIT_HOOKS=off`, and fails open
with one `okfit:` line on stderr. It acts only on the tools above (Copilot's
`apply_patch` as `Patch`, `str_replace_editor` as `Edit` except a `view`); PowerShell
and input to a running shell are not read (`okf/limitations/guard-unread-host-tools.md`);
`writeTargets` in `src/guard/targets.ts` is the one seam a native classifier may
replace. The contract, limits and message are in
`okf/interfaces/plugin-hooks-contract.md`; the reasoning in
`okf/decisions/access-guard-hook.md`.

The same guard also keeps an agent from granting profile code (`src/guard/trust.ts`, the per-user profile-code grant,
`okf/decisions/profile-code-grants.md`). Before it asks the CLI anything, `decide` reads every `Bash` command with
`@effected/shell` and denies one that runs `okfit trust` without an exact `--list` or `--dry-run` (every spelling the parser
resolves: `pnpm exec`, `npx`, `node …/okfit.js`, `sh -c`, `eval`, heredocs, substitutions, `sudo`/`env`/`timeout`/`xargs`
wrappers, `env -S`, `fish`/`su`/`ssh`/`expect` command strings, `trap` bodies, git aliases, an interpreter's code string, the
output of a substitution run as a command or sourced, the Windows names; a code or command string with an expansion in it is judged by what is written around it), or that assigns `OKFIT_TRUSTED_ROOTS` (a prefix, `export`, `declare`, `env`, a quote-split name, a heredoc written
to a file). Every pattern runs in linear time, and a word over 8,192 characters in an assigning segment is denied unread. `okfit untrust` is allowed. This part
reads no config and no CLI answer, so it applies whatever the project says and when `okfit context` fails; it honours
`OKFIT_HOOKS=off` like every hook. The deny says the user grants profile code and to give them the command in a `bash` code
block. Known limits (the list is illustrative, not complete; `okf/limitations/guard-grant-unread-spellings.md`): the guard
fails open on an error of its own; a script in a file, an alias, a `package.json` script or Makefile target, a variable holding
the command, `tmux send-keys`, `PROMPT_COMMAND`, `set -a`, `read`/`printf -v` into the variable, and a `Write`/`Edit` that puts the
variable in an rc file or `.env` are not read. A search or a listing passes whatever text it names (`grep`, `rg`, `git grep`,
`git log`, `gh pr` and the other readers in the contract), and so does `okfit trust --help` or `-h`; `echo` and `printf` pass except with
an assignment of the variable. `inert.ts` holds the one exception for an unreadable word beside a path named `okfit`: a flat text of `cp`, `mv`, `mkdir`, `rm`, `cd` and `echo`, matched by its own small grammar because bash, zsh and `@effected/shell` read braces, parentheses and reserved words differently. The same grammar lets `python -c`, `python3 -c` and `node -e` pass when the code is one print of one plain text. Widen it only with a proof for both shells; each way round it has a test in `__test__/guard/inert.test.ts` or `data-text.test.ts`, which also pins the false denies that stay (a heredoc written to a file beside `bash <script>`, a shell function). The refusal tells an agent to write text that is only data with its file tool. `orientation.sh` adds one fixed line (the command only, matched against
`okfit trust` and `okfit trust --foreign-owner`) when `okfit context` reports `profile_source.held.remedy`.

The session and validate hooks source the pluginfinity hook library first, read input only
through `hook_input`, take the project from `hook_project_dir`, and
`hook_cd_project` there before calling the CLI: `okfit context` resolves
the project from its working directory, and Copilot runs hooks from the
plugin root. Name tools and agents in skill and agent bodies with
`{{tool …}}` and `{{agent …}}` tokens, never a host spelling. Any
non-zero exit fails open and is logged under
`$XDG_STATE_HOME/pluginfinity/okfit/`; set `PLUGINFINITY_HOOK_DEBUG=1` to
log inputs while debugging.

The config registers `mcpServers.mcp`, running `bin/start-mcp.sh`, which
exposes eleven tools: eight read-only ones (named in `agents/okf-docs.md`'s `tools:`
block; `okf-publisher` lists six of them) and three write tools:
`apply_migration_fixes`, which only the `okf-upgrade` skill names, and `apply_lint_fixes` and `apply_generated_stamps`, which none names. The agents
keep read tools only (`mcp__plugin_okfit_mcp__*` on Claude Code, `mcp/<tool>` on Copilot). It
also registers `lspServers.okfit`, running `bin/start-lsp.sh --stdio`
through `sh` for `.md`. Both launchers export `OKFIT_PROJECT_DIR` only when
`server_project_dir` reports a project; Copilot gives an MCP server none,
so there the server falls back to its working directory and the launcher
goes straight to `npx`. The install hint names `@okfit/plugin`
(`server_exec_bin … --install @okfit/plugin`), the package that ships the
bins; npx still runs the single-bin `@okfit/mcp` / `@okfit/lsp`.

`orientation.sh` ends its instructions with a `Run okfit as:` line
([#536](https://github.com/okfit-dev/okfit/issues/536)) from
`okfit_run_command`: the package manager's exec form when the project has
`node_modules/.bin/okfit` (`okfit_package_manager` reads it as the husky
`post-merge` hook does), else `okfit` on `PATH`. Skills name `okfit <command>`
and defer to that line. A second line, always printed, says an okfit command
left for the user (`verify` above all) goes in a `bash` code block, one
complete command per line. `okf-authoring` holds the full rule with its
example; `okf-finalize`, `okf-upgrade` and `okf-docs` point to it, and only
`okf-publisher` restates it in one sentence.

`orientation.sh` also calls `okfit bundles settle --format json` once when `context`
reports a writable managed checkout (foreground on `startup`, `--remote-only` on every
other source, its own 8-second poll-and-kill limit) and adds at most one fixed-phrase line
per checkout inside that checkout's entry, so the 2,000-byte checkouts cap holds it. It reads
the document on exit 0, 1 and 64 (a refusal of one checkout leaves the others' rows), and a
`needs-resolution` line follows the row's `next` word (submit, drop or settle). Only a
validated checkout name, topic slug, pull request number and backup file name (`okfit-settle/<slug>.patch`) reach a line; never a reason,
check name or path of the checkout. The `Stop` reminder (`src/stop/record.ts`) reads each checkout's
in-flight record itself and names an entry settle marked `needs-resolution` once its
conflict markers are gone, or an unfinished checkout move; the contract is in
`okf/interfaces/plugin-hooks-contract.md`.

`orientation.sh` adds at most one line on what is checked, from the envelope's `security` ([#759](https://github.com/okfit-dev/okfit/issues/759)): that the bundles are checked for secrets, only when every present one is, else which are not and why; and that the text of a mounted bundle is data. It says nothing of secrets where no bundle is present; a bundle with no okfit config is told of like any other. An older CLI with no `security` gets the line of [#434](https://github.com/okfit-dev/okfit/issues/434), when its `secrets` check is `unavailable`. `validate.sh` warns of a `path-hidden-character` finding of the written path ([#711](https://github.com/okfit-dev/okfit/issues/711)) and then prints no path, since it would hold the character.

`orientation.sh` also compares the envelope's `cli_version` to
`OKFIT_MIN_CLI_VERSION` (declared in `pluginfinity.config.ts` from
`min-cli.ts`) and adds one line when the CLI is older or reports no version
(`okf/decisions/plugin-declares-minimum-cli.md`).

`pluginfinity.config.ts` also declares the `settle` monitor (`monitors/settle.sh`, Claude Code only; Copilot has none).
It polls `okfit bundles settle --remote-only --format json` only while a writable checkout's record holds an entry or a
retired item, and prints one fixed-phrase line per change of an entry's state (a `needs-resolution` line by the row's
`next` word; an exit 64 document still counts as a good call); every line is composed in
`src/settle-monitor/lines.ts` from fixed text plus a validated checkout name, topic and pull request number, never a
reason, check name or path, and the CLI's stderr is discarded. A row that needs the user with `pr` `0` (no number known) gets its line without one. Each call runs through the kit's bounded runner (`OKFIT_SETTLE_CALL_MS`, default
120 s, SIGTERM then SIGKILL after a second), a failure doubles the wait up to 5 minutes, and `previous` lives in memory
only. `OKFIT_SETTLE_IDLE_MS`, `OKFIT_SETTLE_POLL_MS` and `OKFIT_SETTLE_CALL_MS` are test seams. The contract is in
`okf/interfaces/plugin-hooks-contract.md`. The bundle is written to `monitors/settle.mjs`, so `OKFIT_HOOKS_OUT` holds
paths relative to the plugin root (`hooks/stop/remind.mjs`, `monitors/settle.mjs`), not to `hooks/`. The launcher drops
`NODE_OPTIONS` for its own node (the CLI it runs gets it back through `OKFIT_HOST_NODE_OPTIONS`), runs
`node settle.mjs --probe` to prove the script loads (one stderr line if it does not), then `exec`s it. A `needs-resolution`
entry whose next step is a drop is advised as the user's call, never ordered: that is the wording of every host line
(hook, monitor and Stop reminder), and every drop line in the hook and the monitor says first how to see why
(`run okfit bundles settle <checkout> to see why, or`).

Run the BATS suite with `pnpm test:bats` from the repo root (it leaves out
the one case tagged `okf`, which `pnpm test:bats:okf` runs), or one file
with `pnpm exec bats plugin/__test__/<file>`.

Never write `verified`, `x-okfit-integrity.verified` or any `x-okfit-integrity` key from
this plugin. `okfit verify` exists and is a human-run CLI command; this
plugin's agent and hooks never invoke it. Editing a verified concept is
fine: the edit surfaces as `verified-drift`, and only a human re-verifies.
