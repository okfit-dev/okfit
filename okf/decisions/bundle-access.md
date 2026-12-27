---
type: Decision
title: Access is read or read-write, and okfit's own writers refuse a read-only bundle
description: A bundle's access is read or read-write; the narrowest of its checkouts' access, its own table and the ceiling in its own config wins, so a bundle that says read is read-only wherever it is mounted; sync, verify, the migration fixes and mv refuse a read-only bundle before any write, skipping it with a note in a run over every bundle and refusing it with exit 64 when it is named. A PreToolUse hook stops an agent's own edits into a read-only checkout, and a hook is a guard, not a control.
tags:
  - architecture
  - security
sources:
  - resource: ../../packages/engine/src/config/access.ts
    title: assertWritable, writableOf and the guardWrite each writer runs.
  - resource: ../../packages/engine/src/config/set.ts
    title: How a bundle's access is derived from its checkouts, its own table and its own config.
  - resource: ../../packages/engine/src/errors.ts
    title: BundleReadOnlyError, a refused request with exit 64.
  - resource: ../../packages/cli/src/internal/bundle-set.ts
    title: writablePresent and printSkipped.
  - resource: https://github.com/okfit-dev/okfit/issues/444
    title: The design questions this Decision answers.
  - resource: https://github.com/okfit-dev/okfit/issues/721
    title: The access ceiling a bundle sets in its own config.
generated:
  by: okfit/claude-code
  at: 2026-12-27T15:14:29Z
status: stable
x-okfit-integrity:
  generated:
    body: e32a3953f4ceff02
  verified:
    by: human:spencer
    at: 2026-12-27T15:41:36Z
    content: 07df786576a4df47
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-27T12:59:52Z
  - by: human:spencer
    at: 2026-12-27T15:41:36Z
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
  server's write tools) never write into a `read` checkout through an
  alias, a nested checkout, a `[bundles.<name>]` entry or the own `[bundle]`. The
  own `[bundle]` is read-write only when no checkout contains it. A read-only
  refusal names the checkouts whose `access = "read"` made the bundle read-only. Containment is by real path
  under the one boundary rule of
  [per-bundle-project-root](per-bundle-project-root.md): a symbolic link that
  physically lives inside a declared checkout may not lead outside that
  checkout, and a symbolic link that lives anywhere else belongs to the consumer
  and is followed. The design says the knowledge repository's `[contribute]`
  combines too; `[contribute]` is not consulted for access, so only
  the checkouts, the bundle's own table and the bundle's own config decide.
- Each MCP write tool (`apply_migration_fixes`, `apply_lint_fixes`, `apply_generated_stamps`) refuses a `[bundle]`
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
  `verify` (and `--revoke`), the migration fixes (`validate --fix`), `lint --fix`, `new` and `mv` call
  one guard on the bundle's entry. A run over every bundle **skips** a
  read-only bundle with a note on stderr (`note: skipped bundle "<name>":
  read-only (<what made it so>)`) and does not fail; a run that **names**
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
  A read-only bundle is its own root unless it lies inside a read-only checkout; one its own config makes read-only always is. The guard is for
  agents that run the plugin, not a control: it under-reports shell writes, it
  does not guard every host tool, and an agent that wants to get round it can.
  The real control is the permissions of the repository that holds the bundle.
  The `PostToolUse` hook still notes an edit that landed in a read-only bundle
  ([the hook's scope](posttooluse-hook-scope.md)).

## A mounted code repository

**The bundle a mounted code repository has at home is always read-only.** Its [project config](config-authority.md) governs it, its pages cite that repository's code, and its changes belong in the pull requests that change that code. No access setting raises it: `access = "read-write"` on such a checkout still lets an agent edit the code there, and is reported as `config-misplaced-key` because it does not reach the bundle. `read_only_by` says `code repository`, a name no checkout can have since it holds a space. Every writer of okfit, the MCP write tools, the editor and the `PreToolUse` guard refuse it, and the refusal says to make the change in that repository. It does not matter which table names the bundle: the checkout itself, its `bundles` list, a `[bundles.<name>]` table or the project's own `[bundle]`. An `okfit.toml` inside the bundle does not change this either. While the repository's project config cannot be read, okfit cannot tell which bundle it names, so every bundle in that checkout is read-only. A session opened in that repository itself is not affected.

A repository whose project config is the `okfit.toml` at the root of its one bundle holds knowledge and no code of its own. A `[bundles.<name>]` table that points at it, or its name in the checkout's `bundles`, keeps the declared access. With neither, it is mounted read-only like any other bundle found this way.

## A bundle's own ceiling

**A bundle's own config may make it read-only wherever it is mounted, and the narrowest access wins.** The maintainer ruled this on 2026-12-21 (`issue 721`). The `okfit.toml` at the bundle's root says `[bundle] access = "read"`. `read` is the only value (any other is a decode error, as for every key with fixed values) and absence means no ceiling, so the key can only narrow. It joins the checkouts' access and the entry's access in the rule above, and a repository that mounts the bundle cannot raise it.

- **It binds the consumer, not the repository that holds the bundle.** It holds a bundle that a `[bundles.<name>]` table or a checkout mounts. It does not hold a project's own `[bundle]`, nor a bundle its `[bundle_set]` discovers, in the project's own repository: those are the maintainers, whose work the key must not stop. When such a bundle lies in a declared checkout or in another git repository than the project root, it is somebody else's and the ceiling holds; okfit compares the nearest `.git` above each, and holds the bundle when it cannot tell. Running okfit with a root inside the checkout makes the bundle the project's own, as for every other access rule here.
- **A `[bundles.<name>]` table is a mount even in the same repository.** The table is what a consumer writes, and nothing in it says who the reader is. A maintainer who declares a bundle that way works on it with `--root`, or discovers it instead.
- **Naming another directory does not get round it.** A bundle a project declares inside a read-only one is held too: okfit looks up from its root, by real path, to the root of the git repository or of the checkout that holds it, and never at the project's own root or above. A bundle a project declares around a read-only one may be written, except for the files that lie in the inner bundle: one guard, which every writer of okfit runs on the files it is about to write, refuses the whole write, `bundles submit` leaves such a change in place, and the editor withholds the edit. Directories are compared by their identity on disk, so a link or another letter case is the same directory. `okfit init` asks from the nearest directory that exists.
- **A config speaks for the directory it is in.** One whose `[bundle] path` names another directory holds nothing. With no `path` it holds its own directory, unless the default bundle directory (`okf`) lies beside it. The config at the root of a mounted bundle always counts.
- **It fails closed, for that bundle alone.** A mounted bundle whose `okfit.toml` does not decode, cannot be read, is a link that leaves the checkout, or (for a `[bundles.<name>]` table) is a directory or a FIFO is `invalid`, and its access is `read`, since whether the project may write it is not known. Every other bundle of the set stays as it was. The message says so, and that the user or a session in the repository that holds the file has to repair it; it never says that no setting can lift it. A directory with no `okfit.toml` is not mounted and has no ceiling. A checkout's bundles are found by their `okfit.toml` files, so one that a directory or a FIFO replaced there is no longer listed, as if the file were deleted.
- **It is read from the mounted copy's working tree**, not from a commit. Whoever deletes the key there, or the file, lifts the ceiling in that copy, and `bundles submit` then carries changes to the bundle, the deleted key among them. Each writer reads the configs again just before it writes, so a key added after okfit resolved the set still holds; one added between that read and the write does not.
- **Only `okfit.toml` files are asked, never a profile.** The key in a user-level config, in a local file, or in a config whose bundle is at another path does nothing and is reported as `config-misplaced-key`. A `[bundles.<name>]` table has its own `access`, which is a separate key.
- **Every explanation names it.** The refusal, the skipped note, the editor's disabled action, the guard's denial and the session-start text say that the bundle's own `okfit.toml` made it read-only, beside the checkout or table when those did too. `read_only_by` in `list_bundles` and `okfit context` lists the checkouts by name, `[bundles.<name>]` for the project's table and `okfit.toml` for the bundle's own config; no checkout name can hold a dot or a bracket. None of them quotes the file, which is another repository's text.

The knowledge repository's permissions and branch rules stay the real control: a consumer who edits the mounted file itself lifts the ceiling in its own copy, and the guard stops only an agent from doing that.

## Alternatives rejected

Refusing the whole run when any bundle is read-only would make `sync` unusable in
a repository that mounts a shared bundle. Silently skipping a named bundle would
let a user believe a write happened. Letting a consumer widen a checkout's access
would let one repository grant itself rights the knowledge repository withheld.

Letting the ceiling hold everyone, the repository that holds the bundle included, would stop its maintainers from running `sync` on their own bundle. A value that raises access (`read-write`) would say nothing, since the narrowest wins.

Having no ceiling, and leaving the matter to the knowledge repository's own
permissions and branch rules, would mean a bundle's owner could not make it
read-only for consumers by config alone.

Allowing writes into a mounted code repository's bundle was rejected for now. A concept there is verified against code that the consumer may have at another commit, and okfit's submit flow is made for knowledge repositories.

## Consequences

A mounted bundle's `okfit.toml` is read once and answers both its validation and its access. The project's own `[bundle]` in another repository costs one extra read, since nothing else reads the file at its root.

The engine's `entry` option is required on every writer (for the migration fixes
it is in `ApplyMigrationFixesOptions`), and a caller that omits it writes nothing;
the CLI and the MCP server's
write tools pass it, and the language server calls no writer (the
editor applies its edits). A
mounted bundle with a default checkout access is read-only until the consumer
writes `access = "read-write"`.
