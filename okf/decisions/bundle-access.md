---
type: Decision
title: Access is read or read-write, and okfit's own writers refuse a read-only bundle
description: A bundle's access is read or read-write; a checkout's access narrows what its bundles may do and never widens it; sync, verify, the migration fixes and mv refuse a read-only bundle before any write, skipping it with a note in a run over every bundle and refusing it with exit 64 when it is named. A PreToolUse hook stops an agent's own edits into a read-only checkout, and a hook is a guard, not a control.
tags:
  - architecture
  - security
sources:
  - resource: ../../packages/engine/src/config/access.ts
    title: assertWritable, writableOf and the guardWrite each writer runs.
  - resource: ../../packages/engine/src/config/set.ts
    title: How a bundle's access is derived from its checkout and its own table.
  - resource: ../../packages/engine/src/errors.ts
    title: BundleReadOnlyError, a refused request with exit 64.
  - resource: ../../packages/cli/src/internal/bundle-set.ts
    title: writablePresent and printSkipped.
  - resource: https://github.com/okfit-dev/okfit/issues/444
    title: The design questions this Decision answers.
  - resource: https://github.com/okfit-dev/okfit/issues/721
    title: The access ceiling a bundle sets in its own config, decided and not built.
generated:
  by: okfit/claude-code
  at: 2026-12-22T11:51:58Z
status: stable
x-okfit-integrity:
  generated:
    body: ff86ffc3b98d150c
  verified:
    by: human:spencer
    at: 2026-12-23T07:54:14Z
    content: 85c928b56c989455
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
---

# Access is read or read-write, and okfit's own writers refuse a read-only bundle

## Context

A code repository mounts bundles it may read and bundles it may also write to.
okfit's writers (`sync`, `verify`, the migration fixes, `mv`) must not change
a bundle the repository was meant only to read. Finer rules than read and
read-write are out of scope.

## Decision

Access is `read` or `read-write`.

- A bundle's access is the narrowest of its own entry's `access` (the project's
  own `[bundle]` and a `bundle_set` discovery are read-write; a
  `[bundles.<name>]` is read-write unless its table says `access`) and the
  `access` of **every** declared checkout whose real directory contains the
  bundle's real root. A checkout's `access` **defaults to `read`** when omitted.
  So an entry may narrow a checkout's access and never widen it, and, relative
  to the project root in use, okfit's writers (`sync`, `verify`, `mv`, `validate --fix`, `okfit init` and the MCP
  server's `apply_migration_fixes`) never write into a `read` checkout through an
  alias, a nested checkout, a `[bundles.<name>]` entry or the own `[bundle]`. The
  own `[bundle]` is read-write only when no checkout contains it. A read-only
  refusal names the checkouts whose `access = "read"` made the bundle read-only. Containment is by real path
  under the one boundary rule of
  [per-bundle-project-root](per-bundle-project-root.md): a symbolic link that
  physically lives inside a declared checkout may not lead outside that
  checkout, and a symbolic link that lives anywhere else belongs to the consumer
  and is followed. The design says the knowledge repository's `[contribute]`
  combines too; `[contribute]` is not consulted for access, so only
  the checkouts and the bundle's own table decide.
- The MCP server's write tool (`apply_migration_fixes`) refuses a `[bundle]`
  bundle a `read` checkout contains, unless it is a dry run. `okfit init`
  refuses a bundle directory a `read` checkout contains (exit 64) before it
  creates anything; into a `read-write` checkout's bundle directory it writes,
  since the consumer asked and access permits.
- **The boundary and access are judged from the project root okfit is run
  against.** Running okfit with a root inside a checkout (`--root`, `--config`
  or the working directory) treats that directory as the project: its files are
  then the consumer's, and the checkout that holds them is not consulted. Every
  command that resolves the bundle set, a writer included, says so in one note on
  stderr.
- **The language server withholds edits into a read-only bundle.** The editor,
  not okfit, applies an edit, so the server offers no code action or quick fix in a
  bundle whose access is `read` (a client that supports disabled actions gets one
  naming why) and refuses a command into it. See [The language server serves every
  present bundle](lsp-one-bundle-per-document.md).
- **okfit's own writers refuse a read-only bundle before any write.** `sync`,
  `verify` (and `--revoke`), the migration fixes (`validate --fix`) and `mv` call
  one guard on the bundle's entry. A run over every bundle **skips** a
  read-only bundle with a note on stderr (`note: skipped bundle "<name>":
  read-only (checkout "<checkout>")`) and does not fail; a run that **names**
  the bundle, or a file in it, is refused with `BundleReadOnlyError`, exit `64`.
  A dry run writes nothing and is not refused.
- **Bundles may not be nested.** A bundle whose real path lies inside another
  bundle's is a config error (exit `64`) whatever the access: the outer bundle
  loads the inner one's files as its own concepts, so a read-only inner bundle
  would be written through the outer one. Sibling bundles of one checkout are
  not nested.
- **An agent's own edits are stopped before they land, by a guard.** The plugin's
  `PreToolUse` hook denies a `Write`, `Edit` or shell command whose target lies
  under a read-only root (see [A PreToolUse guard denies agent writes into a
  read-only checkout](access-guard-hook.md)). It protects the whole checkout, not
  only its bundle directories: a checkout with `access = "read"` is another
  repository, so its config, README and workflows are as off-limits as its
  concepts. That is stricter than the writers above, which judge per bundle.
  A read-only bundle is its own root unless it lies inside a read-only checkout. The guard is for
  agents that run the plugin, not a control: it under-reports shell writes, it
  does not guard every host tool, and an agent that wants to get round it can.
  The real control is the permissions of the repository that holds the bundle.
  The `PostToolUse` hook still notes an edit that landed in a read-only bundle
  ([the hook's scope](posttooluse-hook-scope.md)).

## Decided, not built yet

**A bundle's own config may make it read-only wherever it is mounted, and the
narrowest access wins.** The maintainer ruled this on 2026-12-21 (`issue 721`).
The bundle's own ceiling joins the checkout's access and the entry's access in
the rule above, so a repository that mounts the bundle cannot raise it. The
ticket proposes the key `[bundle] access = "read"`, where `read` is the only
value and absence means no ceiling.

None of this exists today: `[bundle]` has no `access` key, and a bundle's own
config is not consulted for its access.

## Alternatives rejected

Refusing the whole run when any bundle is read-only would make `sync` unusable in
a repository that mounts a shared bundle. Silently skipping a named bundle would
let a user believe a write happened. Letting a consumer widen a checkout's access
would let one repository grant itself rights the knowledge repository withheld.

Having no ceiling, and leaving the matter to the knowledge repository's own
permissions and branch rules, would mean a bundle's owner could not make it
read-only for consumers by config alone.

## Consequences

The engine's `entry` option is required on every writer (for the migration fixes
it is in `ApplyMigrationFixesOptions`), and a caller that omits it writes nothing;
the CLI and the MCP server's
`apply_migration_fixes` pass it, and the language server calls no writer (the
editor applies its edits). A
mounted bundle with a default checkout access is read-only until the consumer
writes `access = "read-write"`.
