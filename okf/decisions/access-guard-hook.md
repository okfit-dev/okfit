---
type: Decision
title: A PreToolUse guard denies agent writes into a read-only checkout, from a bundled Node script that caches the CLI's answer
description: The plugin's PreToolUse hook asks a bundled Node script whether a Write, Edit or shell command targets a path under a read-only checkout or bundle, and denies it before it lands; the script caches the CLI's answer across calls, protects the whole checkout, and is a guard, not a control.
tags:
  - architecture
  - security
sources:
  - resource: ../../plugin/hooks/pre-tool-use/guard.sh
    title: The bash wrapper that maps each host's tool call onto the script and turns its verdict into a deny.
  - resource: ../../plugin/src/guard/main.ts
    title: The decision, the deny message and the fail-open paths.
  - resource: ../../plugin/src/guard/targets.ts
    title: writeTargets, the one function that reads a shell command.
  - resource: ../../plugin/src/guard/cache.ts
    title: The cache and its modification-time check.
  - resource: https://github.com/spencerbeggs/pluginfinity/issues/142
    title: The request for bundled TypeScript hooks as a first-class pluginfinity kind.
  - resource: https://github.com/okfit-dev/okfit/issues/448
    title: Slice 3, piece 1 of the multi-bundle epic.
generated:
  by: okfit/claude-code
  at: 2026-12-24T06:31:11Z
status: stable
x-okfit-integrity:
  generated:
    body: d0f75ead9ced1c18
  verified:
    by: human:spencer
    at: 2026-12-24T16:11:06Z
    content: a205e17fdafea6fb
verified:
  - by: human:spencer
    at: 2026-12-03T01:17:02Z
  - by: human:spencer
    at: 2026-12-03T07:39:15Z
  - by: human:spencer
    at: 2026-12-03T23:14:45Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
---

# A PreToolUse guard denies agent writes into a read-only checkout, from a bundled Node script that caches the CLI's answer

## Context

A code repository mounts bundles from other repositories, and some it may only
read. Before this guard, an agent's edit into a read-only bundle landed, and the
`PostToolUse` hook said afterwards that it should not have been made. The agent
then had a change in someone else's repository to undo. This is piece 1 of 3 of
slice 3 of the multi-bundle epic (issue 448). `okfit bundles submit` is piece 2, built;
`settle` is piece 3, built and not yet released.

## Decision

The plugin declares a `PreToolUse` hook, `hooks/pre-tool-use/guard.sh`, on the
tools `Write`, `Edit`, `MultiEdit`, `NotebookEdit` and `Bash` (and Copilot's
`create`, `edit` and `bash`). A call whose target lies under a read-only root is
denied before it runs, with a message that names the path, the checkout or
bundle, the config tier that made it read-only, and the two ways forward. The
contract is in [Agent plugin hooks contract](../interfaces/plugin-hooks-contract.md).

- **The whole checkout is protected**, not only its bundle directories. A
  checkout whose `access` is `read` (the default when the key is omitted) is
  another repository: its config, README and workflows are as off-limits as its
  concepts. This is stricter than okfit's own writers, which judge per bundle
  (see [Access is read or read-write](bundle-access.md)). A read-only bundle
  is its own root unless it lies inside a read-only checkout. A bundle its own config makes read-only is always one, and is judged first, so the denial names the reason this project cannot lift. A checkout's `state` is not consulted;
  a root that does not exist protects nothing.
- **It holds from inside the checkout too**, when that checkout has no okfit config of
  its own. Config discovery stops at a repository root, so a session started there no
  longer finds the project that mounts it; `okfit context` answers with
  `enclosing_checkout`, and the script takes every checkout that project mounts read-only
  as a root, a sibling as well as the one the session is in. A
  repository with its own config is left alone: people open it to work on it, and
  guarding every mounted copy of it would refuse that work. That lifts the whole rule for
  such a session: the project's other read-only checkouts are not held there either. `okfit init` refuses to
  write such a config into a read-only checkout unless `--root` says it is deliberate.
  Four cases stay open: a checkout that is a symbolic link (the session sees only its real
  path, which no config above declares), a read-only bundle the outer project
  declares outside every checkout, a bundle in a read-write checkout that its own config makes read-only (the answer lists checkouts, not bundles), and a session in a repository inside that project which
  it does not declare (nothing says the project mounts it, so its checkouts are not read).
- **A shell command that reads as a write is denied**, the same as an edit. Not
  "ask", not "warn". The operands of a `git` or `okfit` command are never read as writes, because
  `okfit bundles update` and a person's own `git pull` in a checkout are
  legitimate. An output redirection on any command is still read, so
  `git diff > <read-only path>` is denied, and so is another command on the same
  line (`git pull && rm <path>`).
- **The decision is a bundled Node script.** The wrapper `guard.sh` maps tool
  names and input keys and emits the host's deny. `guard.mjs`, built by tsdown from
  `plugin/src/guard/`, decides. The project's CLI stays the authority on what is
  read-only: the script runs `okfit context --format json` and takes the
  `checkouts` and `bundles` entries whose `access` is `read`.
- **The shell reading sits behind one function**, `writeTargets(command, cwd)` in
  `plugin/src/guard/targets.ts`, built on `@effected/shell`. A native classifier
  may replace it; nothing else knows how the target list is made. The bash wrapper
  exists because pluginfinity already knows both hosts' input and output shapes.
  Bundled-TypeScript hooks as a first-class pluginfinity kind are requested in
  spencerbeggs/pluginfinity#142; until then the wrapper carries the per-host input
  and output.
- **The CLI's answer is cached across calls**, which is a change from the
  existing hook's rule of caching nothing across invocations (ruling M-20). One
  JSON file per project lives under `<os tmpdir>/okfit-guard-<uid>`. It is used
  only when the directory and the file are owned by the current user with no
  group or other permission bits. While the directory keeps group or other bits it
  is skipped on every call, so each call starts the CLI, with no stderr line;
  remove or `chmod 700` the directory to restore the cache.
  Each snapshot stamps the modification time and the device and inode of the project directory, the
  envelope's project root, `<project>/.config`, each config file and its
  directory, the `okfit.toml` at the root of each listed bundle (it can make the bundle read-only), the directory of each checkout, there or not, with its own `okfit.toml`, and `<project>/node_modules/.bin/okfit` (by `lstat`, null when
  absent), so a reinstall of the project's own CLI is noticed. A snapshot is valid while every stamp is equal, so a config edit, or
  a new sibling file such as `okfit.local.toml`, makes the next call ask the CLI
  again. A snapshot from a project with no config files, and a failed CLI answer,
  expire after 60 seconds.
- **A bundle that appears later is looked for from the target.** No stamp covers a directory that did not matter when the CLI was asked: a new bundle deep in a checkout, or one that a branch switch brings back. So for each target the script looks for an `okfit.toml` in every directory above it, up to the project root or the checkout, by the path as written and by the real path. One that is not among the stamps makes it ask the CLI again and stamp that file, so each such file costs one question and not one per call. If the CLI fails then, the last answer still holds for 60 seconds. A project with its own bundle and nothing mounted skips this.
- **The path rule** denies when the path as written lies under a root, or when
  its real path does (the real path of the deepest existing ancestor plus the
  rest). That catches a symbolic link inside a checkout and a link pointing into
  one. The roots' real paths are resolved at decision time, not cached.

## Limits

This is a guard for agents that run the plugin, not a control. The knowledge
repository's own permissions and rulesets decide who can change it, and an agent
that wants to get round the hook can, including by editing the cache file.

- **Unguarded tools.** The script acts only on the tools above, Copilot's
  `apply_patch` and `str_replace_editor` among them. PowerShell and input sent to a
  running shell are not guarded ([limitation](../limitations/guard-unread-host-tools.md)).
  Copilot has no notebook tool.
- **Shell reading under-reports on purpose.** A target that starts with an
  expansion (`$PWD/…`, `$d/…`, `$(…)`) and a command with no readable name
  contribute nothing ([limitation](../limitations/guard-unread-expansions.md)). A glob is
  judged by what it could match: its literal directory, then one pattern per path
  component, so `rm okf/ro/*.md`, `cd okf/r? && rm a.md` and `okf/{ro,}` deny.
  Only a bare `*`, a bare `?` and one plain `[…]` are translated; any other glob
  part (`[r]*`, `*?`), a brace holding a glob, a quote or a backslash, and a
  literal prefix followed by an expansion (`okf/ro/$f`) are read as open below
  their literal directory, and each later `..` (or a component that could be one)
  climbs it. A command over 262144 characters is refused before the CLI is asked,
  and a target over 4,096 bytes once resolved is denied as too complex to check;
  so is any call the guard cannot finish within its 3-second budget (never later
  than 9 seconds after `guard.sh` started, under the hook's 10-second timeout). A parse with diagnostics (`@effected/shell` 0.3.3 rejects some valid
  multi-line groups, such as `(echo hi\n) && …`) over-reports instead: every
  literal word of the command, resolved against the working directory and every
  directory a `cd` word names, is judged, so naming a read-only path denies.
  Past 2,000 such (word, directory) pairs the guard denies the command as too
  complex to check within the hook's timeout, rather than run long and let the
  host pass it. A `cd` inside a compound command (an `if`,
  a loop, a `case`, a function, a brace group) makes the working directory unknown
  for the rest of that script, so relative targets there are not judged. Any
  `case` in a command makes the directory unknown in every script that has a
  `( ... )` group. The script of `-c` on `bash`, `sh`, `zsh`, `dash` and `ksh`,
  and the words of `eval`, are read with `@effected/shell`'s
  `ShellCommand.commandString` (the shell's options read as bash reads them, every
  word on the way known), nested up to 8 levels deep.
- **A `cd` that may not have run** behind `coproc`, a pipeline or `&` does not
  move the tracked directory. One joined by `;`, `||` or a newline, or after `||`,
  may have failed, so what follows is judged against the old and the new
  directory; after `&&` only the new one counts, until that `&&` chain ends (a
  failed `cd` skips the rest of it).
- **Tests inside `[[ ... ]]`.** The parser reads a `>` there as a redirection, so
  a segment that opens or sits inside a `[[ ... ]]` test contributes only the
  redirections after its unquoted closing `]]` (`[[ x ]] > f` is read). Only an
  unquoted `[[` opens a test and an unquoted `]]` closes it.
- **Writes the reader does not follow.** Writes made through `find -exec`,
  `xargs`, `tar`, `rsync`, a `timeout` or `nice`-wrapped command, a shell fed by a
  heredoc, or an interpreter such as `awk` or `python` are not read, and pass.
- **Path rule limits.** There is no case folding, so a differently-cased path that
  does not exist yet can pass on a case-insensitive filesystem.
- **A shell write that names a directory above a bundle** (`rm -rf kb`, `rm kb/*/a.md`) has no target inside a bundle that appeared later, so it is noticed only when the checkout's own directory changed. A read-only bundle inside a bundle the project declares around it is not in the CLI's list, so an agent's own edit there passes; okfit's writers refuse it.
- **Staleness is by equality of modification time and file**, so two edits of one file in place within one
  timestamp tick can be missed until the next change. A CLI resolved from `PATH` or
  `OKFIT_CLI_CMD` that is upgraded is noticed only when a config file changes or the
  snapshot otherwise expires (a snapshot with config files does not).
- **Fail open.** No Node, no CLI found, a CLI that fails or prints something
  unreadable, unreadable hook input or any exception allows the call and writes
  one stderr line starting `okfit:`. A cached failed answer is silent. With a CLI
  older than `checkouts` and `bundles` in `context`, the envelope is valid and
  has no roots, so the guard allows silently. The plugin's minimum CLI version is
  unchanged.
- **One kill switch.** `OKFIT_HOOKS=off` turns the guard off, as it does the
  session-start and validate hooks: one switch for all three hooks. The guard is
  a guard, not a control, so a switch an agent or user can set adds no exposure.
  There is no switch for the guard alone.

## Alternatives rejected

- **All in bash.** Reading shell commands with a regex scan mistakes heredoc text
  for targets and misses `a && b > x`.
- **A CLI command decides, the hook asks.** Correct, but it starts the okfit CLI
  before every write and shell call.
- **Host permission rules written at session start.** Claude-only, stale when the
  config changes, and unable to cover shell commands.
- **A Zig binary.** A few milliseconds per call, at the cost of porting a hardened
  bash lexer and shipping a binary per platform. Deferred; the seam keeps it
  possible.

## Consequences

Measured on the build machine, a call with nothing read-only in a git project
takes about 112 ms warm (the bundled script about 40 ms, pluginfinity's hook
library about 51 ms). On 2026-12-24 the bundled script alone took 39.8 ms before it looked for new bundles and 39.5 ms after in a project that mounts nothing, and 40.6 and 41.0 ms for a write four directories deep in a writable checkout (medians of 60 warm calls each). The first call after a config edit adds one `okfit context`
call. The bundle is 488 KB against a 512000-byte build check, so an import that
drags in all of `effect` fails the build.

`plugin/` is now a real workspace package with a `build:hooks` script (tsdown) that
the root `plugin:build` runs before `pluginfinity build plugin`. It stays private
and publishes nothing. The built `guard.mjs` under `plugin/hooks` is git-ignored;
its copies under `plugin/builds` are committed. The `PostToolUse` hook reads a shell
command with the same parser, through a second bundle (`write-targets.mjs`), so it
checks a shell write into any present bundle of a set
([#548](https://github.com/okfit-dev/okfit/issues/548)).
