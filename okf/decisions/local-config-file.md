---
type: Decision
title: The local config file is a project-tier overlay, never part of discovery
description: okfit.local.toml (and its two other spellings) is read only from beside the project file that won discovery, or beside an explicit --config, and is folded over it as a project-tier overlay while user and system configs stay first-match; --no-local turns it off, init ignores it in git, config-local-tracked warns when it is tracked, an unreadable file fails the run and a malformed one is a config error.
tags:
  - config
  - security
sources:
  - resource: ../../packages/engine/src/config/resolve.ts
    title: The overlay step in resolveProjectConfig.
  - resource: ../../packages/engine/src/config/local.ts
    title: localConfigPath and the config source tiers.
  - resource: ../../packages/engine/src/config/localTracked.ts
    title: The config-local-tracked finding.
  - resource: ../../packages/engine/src/init/gitignore.ts
    title: The .gitignore step of okfit init.
  - resource: ../../packages/cli/src/internal/bundle-flag.ts
    title: The --no-local and --verbose flags.
generated:
  by: okfit/claude-code
  at: 2026-12-29T00:50:22Z
status: stable
x-okfit-integrity:
  generated:
    body: 40b84fb5f02a4474
  verified:
    by: human:spencer
    at: 2026-12-29T14:03:46Z
    content: b56a15a2b8e08ad0
    resources:
      '../../packages/engine/src/config/resolve.ts': dab543050119dd35
      '../../packages/engine/src/config/local.ts': 04a9734f24665926
      '../../packages/engine/src/config/localTracked.ts': 63accfc8e2158290
      '../../packages/engine/src/init/gitignore.ts': 720cea541f31c9a4
      '../../packages/cli/src/internal/bundle-flag.ts': 881cd8da77f297d6
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
---

# The local config file is a project-tier overlay, never part of discovery

## Context

A private bundle used in a public repository must be declarable without
committing its name, path or repository. That needs a config file git ignores,
and it must not change how config discovery works for everyone else.

## Decision

- **Names.** The local file is the `.local.toml` sibling of the project file
  that won discovery: `.okfit.toml` gives `.okfit.local.toml`, `okfit.toml` gives
  `okfit.local.toml`, `.config/okfit.toml` gives `.config/okfit.local.toml`, and
  `--config custom.toml` gives `custom.local.toml`. Only that one file is read.
- **Loaded only beside the winner.** It is read only when the winning source is
  a project file (found by the `project` resolver) or the file named by
  `--config`. The local names are never added to the upward walk, so a local file
  cannot win discovery on its own. A user, XDG, native or system winner gets no
  local file. Only the top config has one: a mounted bundle's own config does not.
- **A project-tier overlay.** The local file is folded over the project file with
  the config merge (tables merge by key, arrays and scalars replace) before the
  profile is applied. The two documents are merged first and the MERGED document
  is what the schema checks, so the local file may be partial: an entry may
  override only some keys of a project entry (`[checkouts.shared]` with just
  `access = "read"`), while an entry only the local file declares has nothing to
  merge with and must be complete. The project file must be valid on its own, as
  discovery already decodes it; a merge failure names the file the failing value came
  from (a key missing from every file is attributed to the local file).
  The chain's strategy stays first-match, so user and system
  configs do not start merging into a project. No key is closed to it. The result
  lists every loaded file in `config_sources` with its tier (`project`, `local`,
  `user`, `system`), and `--verbose` prints them on stderr, so a result that
  differs from CI can be explained.
- **`--no-local`** skips the file's content for one run, so the result is what CI sees. It still reads the file for what it withholds: a local `load_plugins = false` keeps every plugin off, and a local `trusted = false` keeps those of a checkout off. A local file that cannot be read keeps every plugin off as well, since nothing is known about what it forbids ([what keeps a plugin from running](declared-plugins.md#what-still-keeps-a-plugin-from-running)).
- **Unreadable fails; malformed is a config error.** A local file that exists but
  cannot be read (a directory, no permission) fails the run as a read error
  naming the path (exit 3); only "the file is not there" is silent. One that does
  not parse, or whose merge with the project file fails the schema, raises a `ConfigMalformedError` naming the file the failing value came from.
- **Kept out of git.** `okfit init` appends the three root-anchored names to the project's `.gitignore` (creating it when absent, appending only what is missing, never through a link or a directory; a `!` negation line does not count as ignoring); a step it cannot complete warns on stderr and `init` goes on. `config-local-tracked` (`warn`) is a finding of the set, raised by the engine's `runSet`, when git lists the local file in its index; it is skipped under `--skip-provenance` because it asks git. A `trusted = true` in a tracked local file does not count, whatever the severity: a file that comes with every clone is not this machine's own. The rest of the file applies, the plugins it declares included.
- **The language server and the VS Code client reload** when the local file
  changes, as for a project config change.

## Alternatives rejected

A local file that joins the upward walk could win discovery in a directory with
no project file, and would make the discovery order depend on a file that is not
committed. Merging user and system configs into the project, to match, would
change every existing setup. A separate `--local <path>` flag would leave the
file's location to each caller. Tolerating an unreadable local file would let a
permission error silently drop a bundle from a run.

## Consequences

A project whose only bundle is declared in the local file validates differently
in CI, which `--no-local` and `config_sources` make visible. The local file may
hold any key, including one that changes validation of the project's own bundle;
that is the user's own machine. `reference-local-only` covers the one leak the
tool can see (see [A reference to another bundle or to code is name:path](named-references.md)).
