# okfit agent plugin

Built with [pluginfinity](https://github.com/spencerbeggs/pluginfinity) from one source into a Claude Code plugin (`builds/claude/`) and a GitHub Copilot plugin (`builds/copilot/`). Teaches Claude Code the [Open Knowledge Format (OKF)](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md) v0.3 and keeps a repository's `okf/` bundle current.

## Local development

From the repository root:

```bash
pnpm claude
```

This starts Claude Code with `--plugin-dir plugin/builds/claude`. After
any source change, rebuild with `pnpm plugin:build`; `pnpm plugin:check`
fails when `builds/` is stale. Never edit a file under `builds/`.

### Running the BATS suite locally

```bash
pnpm test:bats
```

This runs `bats --recursive plugin/__test__`, covering every `.bats`
file under `plugin/__test__/`. The hook and launcher suites run the built
scripts under `builds/<target>/` once per host, through pluginfinity's
`run_hook` helper, so run `pnpm plugin:build` first. `bats` is a root `devDependency`, so no
separate install is needed. `jq` must be on `PATH` for the tests that
exercise the real `jq` code path — the tests that simulate a missing `jq`
shim their own `PATH` for that one test, not the ambient one. One test, in
`__test__/post-tool-use-validate.bats` — the sole production-resolution
smoke test resolving the real `node_modules/.bin/okfit` binary against the
clean bundle fixture — `skip`s rather than fails when `OKFIT_BIN` is unset,
so running this suite never requires a build first.

To run a single suite:

```bash
pnpm exec bats plugin/__test__/launchers.bats
```

## Skills

| Skill | Purpose |
| --- | --- |
| `okf-spec` | OKF v0.3 condensed reference: the conformance floor, the frontmatter field table by family, links and path fields, reserved files, the actor convention, and the changes from v0.2. |
| `okf-authoring` | Twenty-three imperative rules for writing and editing OKF concept files under a config: how to choose the bundle for a new concept, how to find the sections a type requires, what is required, what to never touch, and the actor/timestamp conventions. |
| `okf-config` | The okfit config file: discovery order, the TOML schema table by table, lint severities, and what the `software-project` profile contributes. |
| `okf-context` | `CLAUDE.md` and `AGENTS.md` as thin routers into the project's bundles: which links load a file, what to link in a mounted bundle, what a missing mount means, and a pointer-coverage checklist against `index.md`. |
| `okf-upgrade` | Upgrade a bundle to OKF v0.3: run `okfit validate --target 0.3`, apply the safe fixes, work through what is left, and stop for the human where trust is involved. |
| `okf-finalize` | Branch-end sweep: reconcile touched concepts, run `okfit validate`, regenerate derived files, check CLAUDE.md pointer coverage, and report. |
| `okf-security` | Keeps secrets and private details out of a bundle: what to write instead, what to do on finding one, what no scanner finds, and where the Betterleaks config lives. |
| `docs-detect-shape` | Detects the repo's shape, recommends a docs preset from `describe_vocabulary`, and writes draft Surface concepts after asking where each surface lives. |
| `docs-templates` | Section order and skeletons for a package README, a monorepo router README and a `docs/` folder with its TOC. The Surface body overrides a template default. |
| `docs-badges` | Builds or normalizes the standard shields.io badge block, preserving custom badges. |
| `docs-humanize` | Rewrites a docs file to remove AI tells without changing facts, code or links. |
| `docs-render` | Re-renders a Publication's page from its sources, humanizes it, runs `okfit sync --publication`, and checks the drift is gone. |

Every skill is both user- and model-invocable (no `disable-model-invocation`)
and the seven `okf-*` skills are preloaded, in full, by the `okf-docs` agent below.

## Agent

The plugin ships two agents, split by write direction.

`agents/okf-publisher.md` renders published pages outside `okf/` from Surface and Publication concepts. It preloads the five `docs-*` skills.

`agents/okf-docs.md` is the bundle writer. It keeps a repository's
`okf/` bundle and its CLAUDE.md pointer files current under the resolved
config's own type and tag vocabulary — never inventing one of its own. It
preloads the six `okf-*` skills above (`skills:`, not `Skill` in `tools:`, so their
full content is injected rather than merely discoverable). See its own
`## What this agent does NOT do` section for the boundary rather than a
restatement here: in short, it never writes `verified` or `x-okfit-integrity`, never edits
anything outside the bundle and CLAUDE.md files (published pages go to `okf-publisher`), and never
commits, pushes, or writes a changeset.

## Hooks

**`SessionStart` — `hooks/session-start/orientation.sh`.** Runs on every
session source (`startup`, `resume`, `clear`, `compact` — no matcher, so all
four re-orient). It calls `okfit context --format json` once — never
`okfit validate`, which would load the whole bundle just to learn where it
is — and turns the result into a compact `additionalContext` (never more than
6,000 bytes): the bundle root, profile and trust line; a short "how to work"
block that names the MCP tools (`describe_vocabulary` with the type's name before writing a
concept, `list_bundles` first when the project has several bundles (then pass `bundle`),
`list_concepts`, `get_concept` and `concept_neighbors` to read,
`validate_bundle` after editing, `stale_report`), or the equivalent `okfit`
CLI commands when the project has no usable bundle of its own (a config with none,
or an invalid one), where a call names a bundle after `list_bundles`; one line per type (name and a one-line
description) and the tag names; the root index's title and description with
its body fenced line by line (the whole file when it is small, else all its
headings and their links); the declared checkouts;
and a nudge to set `actors.agent` when it is unset. A type's required fields
and authoring guidance are not in it: that is `describe_vocabulary`'s job.
With no project config at all it still shows the `software-project` profile's
default types, plus a note that running `okfit init` would scaffold a config.

**`PostToolUse` — `hooks/post-tool-use/validate.sh`.** Runs after a `Write`
or `Edit` whose path falls under the bundle root, and keeps exactly two jobs
now that the registered language server (see LSP server, below) delivers
`core.lint` and profile findings with precise ranges directly in the editor
(LSP phase 4, decision 8). **The write has already landed by the time this
hook runs** — Claude Code only reports a completed tool call to
`PostToolUse` — so this hook is a stop-and-fix signal, not a prevention: it
runs `okfit validate --root <project> <file> --format json --skip-provenance`
(the bundle loads whole; the edited file as a target scopes the diagnostics to
it), and turns any
`core.conformance` diagnostic for that file into
`{"decision": "block", "reason": "..."}`, which tells Claude to fix the file
immediately before continuing. A `secret-detected` finding for the file at
`error` blocks the same way, on a `Write` and an `Edit`, with the line and the
rule and never the value. Every other diagnostic `okfit validate`
reports for the file — `core.lint`, `profile` — is silent here, since the
LSP already surfaced it with a range; the hook never emits
`additionalContext` for either. The second job reads the written file:
when the config sets `actors.agent`, a concept file with no `generated.by`
in its frontmatter blocks on `Write` and warns on `Edit`, naming the exact
`by:` value to add — `index.md` and `log.md` are exempt, and a repo that
leaves `actors.agent` unset is never checked. A path outside the bundle
root is never even passed to `okfit validate`. Paths are compared in
physical form (`pwd -P` of the directory), so a symlinked path form from the
host still reaches its checks, and `okfit validate` receives the physical
path. `--skip-provenance` skips
the `generated-at-drift` lint's git tier for this edit-time call — without
it, every single `Write`/`Edit` would pay for a `repoRoot` + `show HEAD` +
`log --follow` + N `show` subprocess burst per concept; CI and the MCP
`validate_bundle` tool omit the flag and still run that lint.

**`PreToolUse` — `hooks/pre-tool-use/guard.sh`.** Runs before a `Write`,
`Edit`, `MultiEdit`, `NotebookEdit` or `Bash` call (Copilot's `create`, `edit`
and `bash`), and denies it when its target lies under a checkout or bundle this
project mounts read-only (`access = "read"`, the default for a checkout). The
whole checkout is protected, not only its bundle directories. A shell command
is denied when it can be read as writing there; a command the hook cannot read
passes. The operands of a `git` or `okfit` command are never read as writes, but an
output redirection on any command is, and so is another command on the same line. The deny names the path,
the checkout, the config that made it read-only and the two ways forward. The
decision is made by a bundled Node script (`hooks/pre-tool-use/guard.mjs`, built
from `src/guard/` by `pnpm build:hooks`) that asks `okfit context` once and
caches the answer in a private file under the OS temp directory until a config
file changes. The hook is a guard, not a control. With no Node, no CLI found, a CLI that fails or prints
something unreadable, unreadable hook input or an exception, it allows the call
and writes one `okfit:` line to stderr; an older CLI gives no roots and allows
silently. `OKFIT_HOOKS=off` disables it, as it does the other hooks.

**Kill switches.** `OKFIT_HOOKS=off` disables all four hooks; `OKFIT_SESSION_HOOK=off`
and `OKFIT_VALIDATE_HOOK=off` disable one each. `OKFIT_CLI_CMD` overrides
which `okfit` command a hook invokes — the BATS test suite's stubbing seam,
never needed in normal use. Absent that override, a hook resolves the CLI as
`<project>/node_modules/.bin/okfit`, then `okfit` on `PATH`; if neither
resolves, the session hook prints a one-line nudge to install
`@okfit/plugin` and the validate hook allows the write silently, writing one
line to stderr. Neither hook ever runs `npx`. Both source the pluginfinity hook library,
which writes each host's response shape and makes any non-zero exit fail
open (logged to `$XDG_STATE_HOME/pluginfinity/okfit/hook-error.log`); a
missing `jq` makes a hook a silent no-op. Both run through `bash`, as the
build writes them into each host's hooks file from `pluginfinity.config.ts`.
On Copilot, which honours no `PostToolUse` block, the validate hook's
stop-and-fix reason arrives as `additionalContext` instead.

## MCP loader

`pluginfinity.config.ts` registers `mcpServers.mcp`, running
`bin/start-mcp.sh` (`__test__/launchers.bats`) on the pluginfinity server
library, which resolves the project's
own `node_modules/.bin/okfit-mcp` and falls back to
`npx --yes @okfit/mcp` when it is not installed. The server it starts
exposes twelve tools (nine read-only, one write tool for the safe OKF 0.3
migration fixes, one for the safe lint fixes and one for the `generated` stamps) and the bundle index plus one resource per concept over
stdio; see `agents/okf-docs.md`'s `tools:` block for the nine read-only tools'
fully scoped names. Only the `okf-upgrade` skill names a write tool,
`apply_migration_fixes`; no skill names `apply_lint_fixes` or `apply_generated_stamps`, and the agents keep read tools only.

An agent of another plugin whose `tools:` list names no okfit tool cannot reach the server. When such an agent edits a bundle, add these to its list: `mcp__plugin_okfit_mcp__list_bundles`, `mcp__plugin_okfit_mcp__describe_vocabulary`, `mcp__plugin_okfit_mcp__find_style_rules`, `mcp__plugin_okfit_mcp__list_concepts`, `mcp__plugin_okfit_mcp__get_concept`, `mcp__plugin_okfit_mcp__concept_neighbors`, `mcp__plugin_okfit_mcp__stale_report` and `mcp__plugin_okfit_mcp__validate_bundle`. Without them the session-start context names the CLI command for each step, which needs only `Bash`.

`MCP_PROTOCOL_NEGOTIATION` is an environment variable a Claude Code MCP
client reads to pin which MCP protocol version it offers during
`initialize`, for a server that only understands an older wire format.
okfit does not need it: the server declares both legacy protocol adapters
it supports, `2025-11-25` and `2025-06-18`, newest first, so a client
negotiates the newest one both sides understand on its own. It is never
set in the manifest.

## LSP server

`pluginfinity.config.ts` registers `lspServers.okfit`, running
`bin/start-lsp.sh --stdio` (`__test__/launchers.bats`) through `sh`, for
the `.md` extension (`extensionToLanguage`) with `diagnostics: true`. The
loader resolves the project's own `node_modules/.bin/okfit-lsp` first and
falls back to `npx --yes @okfit/lsp` when it is not installed — the same
shape as the MCP loader above. `stdout` is the LSP server's protocol wire,
so every shim message the loader itself prints goes to stderr.

The server starts lazily, on the first `Edit` or `Write` of a `.md` file
in the session — a `Bash` append to a `.md` file never starts it and never
triggers a notification, since Claude Code only wires a language server to
its own `Edit`/`Write` tools. Once running, it publishes engine
diagnostics for every file of the bundle whose diagnostic set changed.
Claude Code batches them: diagnostics for several files arrive together in
one attachment in the model's context on the next `Edit` or `Write`. Diagnostics from this server
are advisory only: unlike the `PostToolUse` hook above, nothing here blocks
a tool call.

Claude Code runs at most one language server per file extension per
session, and the first one registered wins. Another markdown LSP plugin
loaded earlier in the same session may therefore shadow this one entirely,
with no fix available while OKF bundle files remain plain `.md`.

## Status

Skills, the `okf-docs` agent, the hooks, and the MCP and LSP server
registrations are implemented and tested.
