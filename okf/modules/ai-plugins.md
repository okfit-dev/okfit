---
type: Module
title: AI Plugins
description: The pluginfinity source of the okfit agent plugin, built into a Claude Code plugin and a GitHub Copilot plugin that teach agents OKF v0.3 and keep a repository's okf bundle current.
status: stable
resource: ../../plugin
x-okfit-kind: plugin
tags:
  - architecture
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
x-okfit-integrity:
  generated:
    body: c7c6bbafb114a36f
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 4800d154a47a86cf
verified:
  - by: human:spencer
    at: 2026-12-23T20:32:26Z
  - by: human:spencer
    at: 2026-12-23T22:36:54Z
  - by: human:spencer
    at: 2026-12-24T02:21:58Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-27T15:41:36Z
  - by: human:spencer
    at: 2026-12-30T16:15:30Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# AI Plugins

## Purpose

`plugin/` is one pluginfinity source (`plugin/pluginfinity.config.ts`) that
`pluginfinity build` turns into a Claude Code plugin (`plugin/builds/claude/`)
and a GitHub Copilot plugin (`plugin/builds/copilot/`); both teach an agent
OKF v0.3 and keep a repository's `okf/` bundle current
(`plugin/README.md:1-3`). It replaced the earlier Claude Code-only plugin at
`plugins/claude-code` (workspace package `@okfit/claude-code-plugin`), which
is gone along with the `plugins/` directory. `builds/` is generated,
committed and never hand-edited: edit the source, run `pnpm plugin:build`,
and `pnpm plugin:check` (`build --check`) fails when `builds/` is stale
(`plugin/CLAUDE.md:12-18`). The `pluginfinity` CLI is a root
devDependency.

It is the private workspace package `@okfit/ai-plugins`, release-only:
`package.json` exists so changesets can version it, and
`.changeset/config.json` mirrors its version into
`plugin/builds/claude/.claude-plugin/plugin.json` and
`plugin/builds/copilot/plugin.json`; tags (`@okfit/ai-plugins@<version>`,
renamed from `@okfit/claude-code-plugin@<version>` for every release
0.1.0-0.9.0) are cut and nothing publishes to npm; distribution is
through the `spencerbeggs/bot` marketplace, not yet listed
(`plugin/CLAUDE.md:3-10`). `layers.json` lists it under `tooling`.

## Layout

Twelve skills (`okf-spec`, `okf-authoring`, `okf-config`, `okf-context`,
`okf-finalize`, `okf-upgrade` (migrating a bundle to OKF v0.3 with `okfit
validate --target 0.3`; it tells the agent that an empty `Computation` section is not a finding, that a human may keep a prose-only one by setting `okf_version` by hand, that the summary counts refused fixes apart and that `validate` prints a `hint:` for old key names), `okf-security` (keeping secrets and private details out of a bundle), and the docs set `docs-detect-shape`, `docs-templates`,
`docs-badges`, `docs-humanize`, `docs-render`) and two agents, split by write
direction: `okf-docs` writes the bundle (and `CLAUDE.md` pointers) and
preloads the seven `okf-*` skills; `okf-publisher` writes the published pages
outside `okf/` (READMEs, `docs/`) from Surface and Publication concepts,
preloads the five `docs-*` skills, and touches the bundle only through
`okfit sync --publication` (`plugin/CLAUDE.md:20-42`; the skills table at
`plugin/README.md:41-58`). `okf-config` lists the lint key `generated_at_future` and says a malformed config reports every bad key at once, and `okf-authoring` says a `generated.at` more than five minutes ahead is that lint and that `okfit sync` skips the re-stamp when it would make a verification count. `okf-authoring` also has an agent choose the bundle for a new concept and say which, and read a type's required sections from the `shape` that `okfit context` and `describe_vocabulary` report; `okf-context` carries the [router rule](../conventions/router-links.md). Skill and agent bodies name tools and agents with
`{{tool ...}}` and `{{agent ...}}` tokens that render per host
(`plugin/CLAUDE.md:78-86`). Four hooks
(`hooks/session-start/orientation.sh`, `hooks/post-tool-use/validate.sh`,
`hooks/pre-tool-use/guard.sh`, `hooks/stop/remind.sh`) are declared in
`pluginfinity.config.ts`, which the build turns into each host's generated
hooks file; they run on the pluginfinity hook library. The first two share
`hooks/lib/okfit/okfit-cli.sh`; the guard and the Stop reminder resolve the CLI
inside their own scripts, through `runCli` in `plugin/src/guard/cache.ts`.
The BATS suite lives
in `plugin/__test__/` (`pnpm test:bats`) and runs the built scripts under
`builds/<target>/` once per host (`plugin/README.md:14-40`). One case, tagged
`okf`, reads this repository's own `okf/` and runs only under `pnpm
test:bats:okf`, part of `ci:okf` (see [Tests run in
tiers](../decisions/test-tiers.md)).

## The guard bundle and its build step

`plugin/` is a real workspace package (`@okfit/ai-plugins`, private, publishes
nothing). The guard's logic is TypeScript under `plugin/src/guard/`
(`main`, `roots`, `path`, `targets`, `cache`), built by tsdown into one ESM file,
`hooks/pre-tool-use/guard.mjs`, through the package's `build:hooks` script. The
same build writes `hooks/post-tool-use/write-targets.mjs` (the validate hook's
shell reader, from `plugin/src/validate/`) and `hooks/stop/remind.mjs` (from
`plugin/src/stop/`) and `monitors/settle.mjs` (the settle monitor, from
`plugin/src/settle-monitor/`; the Claude build ships it through `claude.files`), each with a `<name>.mjs.LICENSES.txt` beside it listing the
licences of the third-party packages inlined into it; `OKFIT_HOOKS_OUT` moves the
output root (the plugin root by default) for the test helper. The
root `plugin:build` and `plugin:check` run `build:hooks` before `pluginfinity`,
and pluginfinity copies the whole `hooks/` tree, which is how `guard.mjs` reaches
`plugin/builds` (the guard needs no `files` entry, since the whole `hooks/` tree ships; the monitor bundle lives outside `hooks/`, so the Claude build lists it under `claude.files`). `guard.mjs` under
`plugin/hooks` is git-ignored; its copies under
`plugin/builds` are committed like the rest of that directory. The build checks
the bundle against 512000 bytes (it is 488 KB), so an import that drags in all of
`effect` fails. `plugin/__test__/pre-tool-use-guard.bats` runs the wrapper end to
end once per host. What the guard does and why: [A PreToolUse guard denies agent
writes into a read-only checkout](../decisions/access-guard-hook.md).

## Hooks and kill switches

`SessionStart` runs on every session source (no matcher) and calls
`okfit context --format json` once, never `okfit validate` (which would
load the whole bundle just to learn where it is), turning the result into
a compact `additionalContext` of at most 6,000 bytes: instructions that name
the MCP tools (or the CLI commands where the project has no usable bundle of its
own, with a header saying a call names a bundle), one line per type, tag names, the index's section list and the
checkouts, and the command an agent's shell runs okfit with (`pnpm exec okfit`,
`npx --no-install okfit`, `yarn run okfit` (not yet run against yarn) or `bunx --no-install okfit` when the
project installs okfit, read from the package manager it declares, else `okfit`),
which the skills defer to ([#536](https://github.com/okfit-dev/okfit/issues/536));
the deep detail is the MCP tools' job (`plugin/README.md:77-87`,
[the hooks contract](../interfaces/plugin-hooks-contract.md)). `PostToolUse`
fires on `Write|Edit|Bash`: validation needs the edited file on disk, and
`okfit validate` has nothing to read before the write, so a block from
`PostToolUse` is a stop-and-fix signal, not a prevention
(`plugin/CLAUDE.md:64-76`; see [The PostToolUse hook keeps only
conformance blocking and the generated.by check, once the language
server delivers lint and profile
findings](../decisions/posttooluse-hook-scope.md)). A separate `PreToolUse`
hook, the access guard, runs before the write and only checks where it is going:
it denies a write under a read-only checkout or bundle. It caches the CLI's
answer across calls, which the other two hooks do not.
As of LSP phase 4 the hook keeps two jobs, plus a third added for non-concept
Markdown and a fourth for secrets: it blocks on a `core.conformance`
diagnostic for the edited file, and on a `secret-detected` one at `error`, and it compares the path in physical form and reads the written file (CRLF and BOM frontmatter included) to block a
`Write` (warn an `Edit`) of a concept with no `generated.by` when the
config sets `actors.agent`. The third reads the `non-concept-unlisted` lint: a `Write` or Bash authoring
write of a `.md` that has no `type` and that `[bundle] non_concepts` does not
list blocks, and an `Edit` warns (see [Markdown that is not a concept is
skipped, not an error](../decisions/non-concept-markdown-is-skipped.md)). It no
longer emits `additionalContext` for
`core.lint` or profile diagnostics — the registered language server (see
[LSP](lsp.md)) now delivers those findings with precise ranges directly
in the editor (`plugin/CLAUDE.md:64-76`). `PostToolUse` still
runs `okfit validate` with `--skip-provenance`: the git-derived fallback
tier of `generated-at-drift` costs a git walk per concept, measured
taking validate from about 0.5 s to 1.7 s on this bundle, so the
edit-time hook skips that tier while CI and the MCP `validate_bundle`
tool keep it. A migrated concept (one carrying `x-okfit-integrity.generated.body`)
is unaffected by the flag and is still checked, cheaply, by content
comparison even at edit time — see [Every okfit digest lives in one
integrity family](../decisions/integrity-family.md). The plugin's prose now
says editing a verified concept is fine and shows as drift to a human to
re-verify; agents still never write `verified` or `x-okfit-integrity`, and never run
`okfit verify` (see [Verification drift is a signal to weigh, never a
gate](../decisions/drift-is-a-signal.md)). The key's prefix is explained in
[okfit's keys carry the x-okfit- prefix](../decisions/okfit-keys-carry-x-okfit-prefix.md).
For a config that declares a bundle set and no bundle of its own, `SessionStart`
lists the declared bundles instead of a bundle root, and `PostToolUse` validates a
`Write` or `Edit` of a file in any present declared bundle (for a project with a bundle of its own, one outside it) (through `okfit context`'s
`bundles` list and `okfit validate <file>`), adds a note to anything it says about a
file in a read-only bundle, and does nothing for a file in no bundle. A shell
write is read with the access guard's own parser (`write-targets.mjs`) and checked in
the bundle that holds each target ([Agent plugin hooks
contract](../interfaces/plugin-hooks-contract.md)). On Copilot, which honors no `PostToolUse` block, the same reason arrives as
`additionalContext` instead (`plugin/CLAUDE.md:72-74`). Kill switches: `OKFIT_HOOKS=off`
disables all four hooks; `OKFIT_SESSION_HOOK=off` and `OKFIT_VALIDATE_HOOK=off`
disable one each; comparison is exact-string `off` only
(`plugin/CLAUDE.md:47-54`). The access guard has no switch of its own.
The `okf-finalize` skill ends with a seventh step that runs `okfit bundles submit`
for a bundle edited in a writable mounted checkout and reports each outcome, and a
`Stop` hook reminds an agent of unsubmitted knowledge edits ([Agent plugin hooks
contract](../interfaces/plugin-hooks-contract.md); [the submit
Decision](../decisions/bundles-submit-flow.md)).

Settle reaches the agent three ways, all through `okfit bundles settle` and none
printing text the knowledge repository controls. Session start runs it (a
foreground run for source `startup`, `--remote-only` for every other source, under
an 8-second bound) and adds one fixed-text line per checkout that needs the agent
or whose pull request landed or was withdrawn, and names the backups that run kept.
The `Stop` reminder, which stays off the network, also names an entry settle marked
`needs-resolution` whose conflicted paths no longer hold more marker lines than
their baseline (resolved, not yet submitted) and an unfinished checkout move. The
settle monitor (`monitors/settle.sh` launching `monitors/settle.mjs`, Claude build
only; Copilot has no monitors and the hooks cover it) polls `--remote-only` while a
record holds an entry or a retired commit and prints one fixed-text line per change
of state (a repair, a needed resolution, a failure, a wait for review, or work for a foreground run). The bundled script never runs git; its launcher runs `git rev-parse
--show-toplevel` once at start, only when `CLAUDE_PROJECT_DIR` is unset. The
`okf-finalize` skill says what to do with a `needs-resolution` or `needs-foreground`
outcome, and that `--confirm-removed` needs the user's answer first. Every line for an entry whose next step is a drop advises it as the user's
call and never orders it, in the hook, the monitor and the `Stop` reminder alike. See [the settle Decision](../decisions/bundles-settle-flow.md).

## Distribution, MCP and LSP

Tagged but never published to npm (`plugin/CLAUDE.md:3-10`). The config
registers `mcpServers.mcp`, running `bin/start-mcp.sh`, which resolves the
consuming repository's own `node_modules/.bin/okfit-mcp` and falls back to `npx
--yes @okfit/mcp`; the build writes it inline into the Claude Code `plugin.json` (a root
`.mcp.json` is commonly gitignored, so it would never be committed) and
into `mcp.json` for Copilot. The twelve tools it exposes are nine read tools and the write tools `apply_migration_fixes`, `apply_lint_fixes` and `apply_generated_stamps`. The nine read tools are named
explicitly in `agents/okf-docs.md`'s `tools:` block and reach an agent as
`mcp__plugin_okfit_mcp__<tool>` on Claude Code and `mcp/<tool>` on Copilot
(`plugin/CLAUDE.md:88-97`; see `okf/interfaces/okfit-mcp.md`). Copilot gives
an MCP server no project directory, so the launchers export
`OKFIT_PROJECT_DIR` only when one is reported; on Copilot `okfit-mcp` falls
back to its working directory (the plugin root) and the launcher goes
straight to `npx`.

The config also registers `lspServers.okfit`, running `bin/start-lsp.sh
--stdio` through `sh`, for the `.md` extension (`extensionToLanguage`) with
`diagnostics: true`, written inline into the Claude Code `plugin.json`; the loader
resolves `node_modules/.bin/okfit-lsp` first and falls back to
`npx --yes @okfit/lsp`, the same shape as `bin/start-mcp.sh` -- see
[LSP](lsp.md). The server starts lazily, on the first `Edit` or `Write` of
a `.md` file in the session, and publishes diagnostics batched into the
model's context on the next `Edit` or `Write`; they are advisory only and
never block a tool call, unlike the `PostToolUse` hook above. Claude Code
runs at most one language server per file extension per session, and the
first one registered wins (`plugin/README.md:148-172`) -- another Markdown
LSP plugin loaded earlier in the same session shadows this one entirely,
with no fix available while OKF bundle files remain plain `.md`. This is
Claude Code's own behavior, not something this plugin's manifest opts into
or could opt out of.
