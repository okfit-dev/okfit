---
type: Decision
title: Config discovery is assembled through AppConfig.layer, not a hand-rolled resolver chain
description: okfit resolves project config through @effected/app's AppConfig.layer, varying only its resolvers/xdg/systemEtc options per branch, rather than building ConfigFile.layer directly with a hand-rolled projectResolver.
tags:
  - architecture
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
verified:
  - by: human:spencer
    at: 2026-09-08T02:12:59Z
  - by: human:spencer
    at: 2026-10-11T14:21:44Z
  - by: human:spencer
    at: 2026-10-11T15:55:11Z
  - by: human:spencer
    at: 2026-11-30T20:00:57Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
x-okfit-integrity:
  generated:
    body: ab17de65dc86bba4
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 8bac6304dd56d9a8
---

# Config discovery is assembled through AppConfig.layer, not a hand-rolled resolver chain

## Context

Project config follows the config-dir convention (as git-cliff and Tombi
do): from the discovery start up to the root of the repository that holds
it, each directory is checked for `.okfit.toml`, then `okfit.toml`, then
`.config/okfit.toml`, and the first file found wins, then XDG, native, and
system. The convention replaced an earlier shape
that hard-coded two project-local file names (a `config.toml` under
`.config/okfit/` and `okfit.config.toml`) and offered no path to a third;
SchemaStore's `fileMatch` hygiene lint also rejects a generic basename
such as `config.toml`. A per-resolver approximation (three `upwardWalk`
resolvers in precedence order) was rejected because `ConfigFile.discover`
exhausts one resolver before starting the next, so a parent's dotfile
would beat a child's plain name.

The first implementation assembled the resolver list by hand --
`projectResolver`, `XdgConfig.resolver`, `XdgConfig.nativeResolver`,
`ConfigResolver.systemEtc` -- and handed it to `ConfigFile.layer`,
because `AppConfig.layer` then "appends its own XDG pair after the
caller's resolvers and offers no hook past them." `@effected/app`
0.15.0's `AppConfig.layer` closed that gap: it now accepts `resolvers`,
`xdg`, and `systemEtc` as options rather than always appending its own XDG
pair, so the earlier objection no longer holds.

## Decision

`buildConfigLayer` (`packages/engine/src/config/layer.ts`) is ONE
`AppConfig.layer(OkfitConfigFile, ...)` call in both branches; only the
chain options vary:

- `--config <file>` given: `resolvers: [ConfigResolver.explicitPath(path)]`, `xdg: false` -- exactly one resolver, no `systemEtc` tier either. The layer reads the one file; the only thing asked of the machine's own tiers is whether one says `load_plugins = false` (or the old `[profiles] allow_code = false`), which keeps every plugin off (`machineConfigLayer`, read by `readProjectConfigFile`; [what keeps a plugin from running](declared-plugins.md#what-still-keeps-a-plugin-from-running)).
- No `--config`: `resolvers: [ConfigResolver.upwardWalk({ filenames:
  [".okfit.toml", "okfit.toml", ".config/okfit.toml"], cwd, stopAtMarker:
  [".git"], name: "project" })]`, `systemEtc: true`; `xdg` and `native` stay on `AppConfig.layer`'s own
  defaults, which is what puts personal defaults at
  `$XDG_CONFIG_HOME/okfit/config.toml` and the native probe behind it.

**The system tier is `/etc`, and only a test moves it.** `systemConfigDir` is an option of the engine's functions (`buildConfigLayer`, `provideConfig`, `resolveProjectConfig`) and of nothing a user can reach: no flag, environment variable or config key sets it, and `packages/engine/__test__/config/systemTierSeam.test.ts` fails when a front end's source names it. Whoever could move the tier could lift an administrator's `load_plugins = false`.

**The walk stops at the repository root**, inclusive: the nearest directory
that holds a `.git` entry of any kind (a directory, or the file a worktree and
a submodule have). The entry is looked for on the filesystem and git is never
run. A config above the repository belongs to something else, and one planted in
a shared parent directory is not picked up. Three edges are deliberate:

- **Outside a repository** the walk goes on to the filesystem root, as it always did. A config found that way, above the directory the walk began in, is read, but [its plugins do not run](declared-plugins.md#what-still-keeps-a-plugin-from-running).
- **A `.git` another user owns** stops the walk like any other. Skipping it would widen the search to directories above it, whose config declares plugins that would then run.
- **A mounted checkout is a repository of its own**, so a command run inside one
  never takes the consumer's config. `enclosingCheckout` still looks above on
  purpose, only to say which project declares the checkout.

The `upwardWalk` resolver is named `"project"` so
`resolveProjectRoot` (`packages/engine/src/config/anchor.ts`) can read
the winning source's `match.dir` directly for the anchor, instead of
re-deriving it from the discovered path's tail. The anchor each winning source yields:

| Winning source | Anchor |
| --- | --- |
| `<dir>/.okfit.toml` or `<dir>/okfit.toml` | `<dir>` |
| `<dir>/.config/okfit.toml` | `<dir>` (parent of `.config`) |
| `--config <p>` where `basename(dirname(p)) === ".config"` (any file name) | `dirname(dirname(p))` |
| `--config <p>`, any other shape | `dirname(p)` |
| resolver `"xdg"`, `"native"`, `"system"` | `cwd` |
| nothing found | `cwd` |

An explicit `--config` short-circuits to exactly one resolver, so an
unrelated ambient config file can never merge into the one the caller
named; a single chain that always included the upward walk and XDG would
contradict what "explicit" means.

**The local overlay.** After discovery picks the winner,
`resolveProjectConfig` (`packages/engine/src/config/resolve.ts`) reads the
git-ignored `.local.toml` sibling of the winning file, when the winner is a
project file or the `--config` file, and folds it over the file with the config
merge before the profile merge. The chain's strategy stays first-match, so the XDG, native and
system tiers never merge into a project; the local names are never added to
`upwardWalk`, so a local file cannot win discovery; `--no-local` skips the step.
Every loaded file is returned as a source with its tier. See [The local config
file is a project-tier overlay](local-config-file.md).

## Alternatives rejected

Walking to the filesystem root whatever repositories lie on the way was the first
rule. It let one stray config above a repository (`~/okfit.toml`) anchor every
project below it that had none. Finding nothing at all outside a repository
(`requireMarker`) was rejected because okfit also runs in directories that are not
under git.

Keeping the hand-rolled `projectResolver` plus `ConfigFile.layer` was the
prior mechanism and still works, but it duplicates logic `AppConfig.layer`
now owns upstream and it string-matched the discovered path's tail to
compute the anchor rather than reading the resolver's own reported `dir`
-- the one remaining place in `resolve.ts`/`anchor.ts`'s config path that
could have used `ConfigSource.match` and did not.

## Consequences

This repository's own config lives at `.config/okfit.toml` and is found from any
subdirectory with no flag; `init` refuses when any of the three
project-level names already exists, and refuses (exit 64) to start in a
subdirectory below an existing project's config unless `--root` (or `--config`)
says the nested project is deliberate, since the config it wrote would silently
shadow the parent's for every command run there. Whenever the new config shadows a
project config above it, `init` prints one stderr note naming it. A directory that
is, or lies in, a repository of its own finds no config above that repository, so
there `init` neither refuses nor prints the note.

A shared config kept above several repositories is no longer found from inside
them. It goes to `$XDG_CONFIG_HOME/okfit/config.toml`, or is named with `--config`.
