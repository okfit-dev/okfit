---
type: Decision
title: Profile code runs only where the consumer's own config lets it, and false wins
description: Who may switch the code of a profile that is not built in on or off, which bundles may run it, what okfit reports when it does not run, and what the switch cannot protect against.
tags:
  - architecture
  - config
  - security
sources:
  - resource: ../../packages/engine/src/config/resolve.ts
    title: The switch is read from the project's file and its local overlay, false wins.
  - resource: ../../packages/engine/src/config/set.ts
    title: codeFor decides the code state of a bundle from the consumer's config and its checkout; the profile-code-skipped finding.
  - resource: https://github.com/okfit-dev/okfit/blob/861ec6b2d02c52dbd2e8cefea04ae4d12feb49dd/packages/engine/src/profiles/external.ts
    title: ProfileScope.code withholds the module; the manifest still loads.
  - resource: ./profile-code-grants.md
    title: The per-user grant that a project's own allow_code = true now also needs.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: deprecated
superseded_by: /decisions/declared-plugins.md
x-okfit-integrity:
  generated:
    body: f1377d6da795495a
  verified:
    by: human:spencer
    at: 2026-12-26T22:57:57Z
    content: ba0bb35f487a1b31
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
---

# Profile code runs only where the consumer's own config lets it, and false wins

## Context

A profile named by `path` or `package` is a manifest and a code module, and the module
is a program: it runs on this machine with the permissions of whoever ran okfit. A
checkout, a mounted bundle and the profile itself are other people's content. The
decision of whether their code runs must come from the one place they cannot write: the
consumer's own config files.

## Decision

- **The switch is `[profiles] allow_code`**, a boolean, absent meaning `false`: a profile named
  by path or package runs no code until the project's own config says `allow_code = true`.
  `true` is read from the project's config file and its local overlay (`okfit.local.toml`), and
  from nowhere else. `false` wins: if either file says `false` (or a user-level or system config
  does, next bullet), code is off, so a tracked `true` never undoes an untracked `false` and a
  tracked `false` cannot be undone by a local `true`. This is not the ordinary merge, where the
  local file would override.
- **`--no-local` never undoes a refusal.** The flag drops the local overlay's content and its
  grants for a run, so the result is what CI sees, but the overlay is still read for what it
  withholds: a local `allow_code = false` or `trusted = false` still holds the code, and a local
  `allow_code = true` or `trusted = true` grants nothing. A local file that cannot be read is no
  failure under the flag (that is what the flag is for) but it holds the code, since nothing is
  known about what it forbids; without the flag it fails the command as before.
- **A local file that git tracks grants nothing.** `okfit.local.toml` is private to the machine only
  while git does not track it; a tracked one comes with every clone, so its `allow_code = true` and
  `[checkouts.<name>] trusted = true` are withheld exactly as under `--no-local` (its content
  otherwise applies, and a `false` in it still refuses). Config resolution asks git
  (`trackingOf`, the question `config-local-tracked` asks) only when the file grants something. It
  fails closed: only "not a repository" is a real "not tracked", so outside a repository the local
  file is honored; a question git cannot answer (git is not installed, it refused the directory, it
  failed) counts as tracked, so the local file's `allow_code = true` and `trusted = true` grant
  nothing and a `false` in it still refuses. The finding that says why the code stayed off says which
  it was (git tracks the file, or git could not say). The `config-local-tracked` finding itself is
  only for a file git lists, and says its grants count for nothing.
- **A user-level or system config can only withhold.** `allow_code = false` there holds profile
  code in every project on the machine, and the finding names the file that said so; any `false`
  at any tier wins. That holds under `--config <file>` too: the explicit file is the only project
  config, but the user, native and system tiers are still read for this one switch (nothing else
  in them is used), so a hook that passes `--config` cannot lift a machine-wide refusal.
  `allow_code = true` there grants nothing and is reported as
  `config-misplaced-key` on the file that says it, whether that file governs (no project config was
  found) or a config above it wins, so a user who set it there learns why nothing ran. The resolution
  carries the paths of the overridden files alone (`ResolvedProjectConfig.allowCodeIgnoredIn`), and no
  decision about code reads them. One file is reported once: a path that reaches the governing file, or a
  file already listed, by another tier or a link is omitted, so `--config` naming the user's own config
  reports nothing on it (its `true` takes effect there). The finding takes its level from the governing config's `[lint]`.
  Any other `[profiles]` content there is reported only in the config that governs. A value there that is not a
  boolean fails the load of the config (exit 3), never an allow. A config outside the project
  also cannot name a profile by path or package at all, and cannot trust a checkout (see
  [A profile resolves from a path or a package](profile-resolution.md)).
- **A mounted bundle's own config has no say either.** `[profiles]` and `[checkouts]` there
  are `config-misplaced-key` and ignored ([which config governs](config-authority.md)). A
  profile's manifest cannot carry `[profiles]` or trust: the manifest schema is closed and
  refuses it, and no profile may default `profile-code-skipped`.
- **A checkout is trusted by the consumer, per checkout.** `[checkouts.<name>] trusted =
  true` in the project file or the local overlay; absent means `false`. The local file's value
  wins, so it can grant or withdraw. A misspelt key under `[checkouts.<name>]` is a
  `config-unknown-key`, and `trusted` in a user-level or system config is reported as misplaced. Trust covers the code of a
  profile that a bundle in the checkout names; it never covers git inside the checkout,
  which stays in untrusted mode ([git in a checkout](untrusted-checkout-git.md)).
- **Which bundle may run its profile's code.**

  | Bundle | Runs when |
  | --- | --- |
  | The project's own, and a bundle in the consumer's repository that no declared checkout holds and that lies in no repository of its own (a `[bundles.x]` path in the repository) | `allow_code = true` and no `false` anywhere |
  | A bundle whose nearest `.git` is not the working repository's and that no declared checkout holds (a gitignored clone below the working repository, an undeclared submodule) | never: it is another repository's content, held as `untrusted` until a declared checkout that holds it is `trusted` |
  | A bundle in a declared checkout, including an undeclared repository inside it | every declared checkout that contains it is `trusted` (a nested checkout runs only when its outer ones are too) and `allow_code = true` with no `false` |
  | Any bundle, profile built in | always: a built-in is okfit's own code, exempt from all of it |

  Every row but the last also needs the project's config to lie inside the working repository, every file
  profile code comes from to be owned by the current user (next bullets), and the user to have granted the repository
  on this machine ([the grant](profile-code-grants.md)). A bundle in a repository that no
  checkout declares, lying inside a trusted checkout, takes that checkout's trust: the consumer trusted the directory.
- **A config above the working directory runs no code, and neither does a file another user owns.** A
  project file found by walking up to an ancestor directory (`/tmp/okfit.toml`) is a "project" config by
  resolver name only: the user stood below it and never chose it. Profile code of any profile that is not
  built in, and a trust grant, count only when the config that names them lies inside the git repository
  that holds the working directory (the repository root or below, decided by real paths) or, when no
  repository holds it, in the working directory itself ("no git repository holds the working directory").
  Code runs only when all of these are owned by the current user: the `.git` taken as the repository root
  (or the working directory when no repository holds it), the config file that names the profile, the
  profile's manifest and its entry module. The user is `ProcessOwner`, the uid a front end provides from
  `process.getuid?.()`. The reference fails closed: a consumer that provides nothing gets "not known", which
  holds all profile code as `untrusted` with a finding that says the process owner is not known. Only a front
  end on a platform with no user id (Windows) asks, explicitly (`processOwnerOf(undefined)`), for the owner of
  the real working directory to stand in; that is the weaker check, and a hold for ownership it decided says
  so in the finding (`ResolvedProjectConfig.codeOwnerNote`). The CLI, the MCP server and the language server
  all provide it from `process.getuid?.()`. A
  foreign-owned `.git` means no trusted repository at all, and so does a `.git` that is a symbolic link: the marker is judged as the entry it is (`lstat`), a real directory or the file a linked worktree and a submodule have, so a link cannot borrow the owner of whatever it points at. Otherwise the code is held as `untrusted` (the
  status is `checkout-untrusted`, though no checkout is involved: it means the code's source is not trusted
  to run) and one `profile-code-skipped` finding says which of these failed. An explicit `--config` is not
  exempt. The repository root is the nearest directory with a `.git` entry, found by walking the filesystem,
  never by running git, so a `.git` planted in a shared ancestor counts as a root only while the current user
  owns it (git's own ownership check is not applied; this one is).

  A profile that resolves outside the repository that names it (outside the consumer's
  project root, or for a bundle in a checkout, outside that checkout) is refused before
  any read as `profile-unloadable`, trusted or not: trust widens who runs code, never where
  a profile may be read from.
- **What a withheld profile does.** Its manifest still loads, so its vocabulary applies;
  its module is never imported and `checks` is empty. Its code state is `disallowed`
  (the switch is off, the host holds all profile code, or the governing config is not a project's) or `untrusted` (the user has not granted the repository, or the profile changed since they did, the checkout holds no
  trust, the bundle lies in a repository of its own that no trusted checkout holds, the project's config is outside the working repository, or a file the code comes from is owned by another user); when both apply, `disallowed` is reported, as the stronger statement. Each check the manifest
  declares is listed by `okfit context` and `describe_vocabulary` with status
  `profile-code-disallowed` or `checkout-untrusted`, and one `profile-code-skipped`
  finding (default `info`, never a profile's to default) is made on the config file that
  names the profile, saying why (naming the file that said `false`, and when nothing was set, how to turn the
  code on: `[profiles] allow_code = true` in the project's config) and how many checks do not
  run. Its severity, and that of `profile-unloadable` and `profile-contract-unsupported` for a bundle in
  a checkout, come from the consumer's `[lint]`, never the checkout's own: a checkout cannot silence
  the note that its code did not run.

## A reload is judged again

A profile whose manifest or module is edited is read, confined and judged again against all of the
above on the next run, with no restart: `allow_code = false` written after a profile loaded stops
every later import of its module and, because the retained "last good" profile is kept per code
state, a held state never runs the code a run state kept. Code that was already imported cannot be
unloaded; it stays in the process (see [how a profile resolves](profile-resolution.md)).

## A window with several folders

When several workspace folders of an editor serve one bundle, the first that holds its profile's code, or could not load
the profile, decides, before the folder whose own bundle it is, so no check from the code runs for the bundle while a folder
the server has resolved holds that code ([how the server decides](../modules/lsp.md)). Three limits stay:

- A folder counts once it is resolved, which opening a file does only for the folders above that file and a request for the
  bundles does for all. One whose config never loaded holds nothing.
- A folder holds only the code of the profile it sees. Where its own view of the bundle names a profile with no code,
  `allow_code = false` there does not stop a profile that another folder's config names, allows and has a grant for.
- A folder that allows the code still imports the module for its own resolution, so the module's top level and its
  `register` run, although no check from it runs for the shared bundle.

## A module of Markdown rules is the same case

`[markdown.custom_rules.<id>]` names a module of the project, and a rule is a program too. It goes through the same switch, the same grant, the same `trusted` of a checkout that holds it and the same ownership check, by one judgement and with the same reasons. The switch and the grants file keep their names. What is reported does not call the module a profile: the findings are `markdown-rules-skipped` and `markdown-rules-unloadable`, and its check is `rule-code-disallowed` or `rule-code-untrusted`. The module may lie anywhere inside the project of the config that names it. A mounted bundle's config cannot name one.

A scanner's config is not code. The project's own Betterleaks config needs no grant, and [a mounted bundle's needs a trusted checkout](secrets-through-betterleaks.md).

## The default is off

`allow_code` defaults to `false`. Cloning a repository and running okfit in it runs nothing of the
profile its `okfit.toml` names until the project's config says `[profiles] allow_code = true`, and a
user can withhold the code of every project on the machine with `allow_code = false` in a user-level
config. Turning it on is a decision about one repository, made in that repository's own config or its
local overlay when git does not track the overlay (a tracked overlay comes with a clone and grants
nothing); it is not a sandbox, because once the switch is on the module runs with your permissions. A
built-in profile and a manifest-only profile (no code module) need no switch.

The switch alone does not run code. A project's `allow_code = true` is its statement about itself, and the user's consent is a
separate, per-user grant the repository cannot write: [profile code also needs a grant the user made on this machine](profile-code-grants.md).
A committed `okfit.toml` that says `allow_code = true` therefore holds its profile code as `ungranted` until the user runs `okfit
trust` in that repository (or CI sets `OKFIT_TRUSTED_ROOTS`). The default protects the implicit case (a profile named, nothing
said), a user's `false` protects every project on the machine, the grant protects against a repository that asks for its own code
to run, and the ownership check below protects a shared directory.

## What ownership does not cover

The ownership check (the `.git` marker, the config files, the profile's manifest and its entry module are owned by
the current user) is a guard against another user's files in a directory the user stands in. It is not a sandbox,
and it does not claim more than it checks:

- Parent directories and mode bits are not checked. A file the user owns inside a directory another user can write
  (or with a mode that lets another user change it) is still the user's by this check.
- A file can change between the check, the read and the import. A swap between `stat`, read and import is possible
  in a directory that others can write; the digest names what was read, and the import reads again. After the import the module is read once more, and one that changed is held as `changed-while-loading` and reported, though its code has run by then ([what that finds and what it does not](profile-code-grants.md)).
- An archive the user extracted is user-owned, whoever wrote it. Ownership says who put the file on this disk, not
  who authored it; a repository the user cloned is the user's by this measure, which is what the default of off and
  `allow_code` are for.
- Windows reports no meaningful user id. A front end there asks, explicitly, for the owner of the working directory
  to stand in (`processOwnerOf(undefined)`), which is the weaker check, and a hold it decided says so.
- Containers, CI with a mounted workspace and `sudo` often present files owned by another user than the process. The
  code is held with "owned by another user"; `okfit trust --foreign-owner` records the other user's id in a grant for one
  repository, and CI sets `OKFIT_TRUSTED_ROOTS` ([the grant Decision](profile-code-grants.md)).

## A host can hold all code

A front end whose host has its own notion of an untrusted workspace holds every project's profile code
without reading a config. The engine takes a `HostRestriction` reference (its `reason()` is read at each
resolution; `undefined` is the default and holds nothing back), and the code is `disallowed` in every
scope the resolution builds, with the host's reason in the finding. The language server reads
`initializationOptions.workspaceTrusted` (absent or boolean `true` means trusted; any other present value, `false`, `"false"`, `0`, `{}` or `null`, means restricted) and the VS Code
extension sends `vscode.workspace.isTrusted` and restarts the client when the workspace is trusted.

## Consequences

Profile code is fully trusted code once it runs. These are known limits, not bugs:

- A module that blocks the thread (a synchronous loop) or keeps the event loop alive (a
  timer, an open handle) can hang the process. The five-second limit covers the import
  promise only. Turning code off before the import is the only protection.
- Between reading and hashing a module and importing it, the file can change: the
  digest names what was read, the import reads again.
- Node never frees an imported module. A module is imported under the digest of its own text, so editing
  the manifest alone imports nothing, and a process imports at most `PROFILE_IMPORT_LIMIT` (64) distinct
  versions of one module. Past it nothing is imported: the last good profile stays in force
  when there is one, otherwise the profile is dropped, and `profile-unloadable` says to restart the process.
  The 65th distinct version is the first refused; a version whose import throws counts as one that worked; and the
  process counts at most 256 modules, past which one never imported before is refused the same way.
- Freezing is shallow where it crosses the module boundary: `api`, a shared `Check` and a
  `Diagnostic` the module returns are not deep-frozen, and a module can mutate what it was handed.
- The cache key has no scope: the first requester's display text for a loaded profile wins for the
  others that share its manifest, revision and code state.
- A `.ts` module relies on the runtime's type stripping; on the oldest supported Node the runtime
  may print an experimental warning.
- **A `package` profile in pnpm's global virtual store is refused, and the refusal says so.** The store lies outside the repository, and where a profile may be read from does not widen for an install setting: a store is shared by every project on the machine. The `profile-unloadable` message names the store and the setting that turns it off, `virtualStoreType: project` in `pnpm-workspace.yaml` (`enableGlobalVirtualStore: false` for an older pnpm, which pnpm 13 no longer reads; [pnpm's settings](https://pnpm.io/settings/node-modules)). The cause is read, not guessed: `node_modules/.modules.yaml` names the virtual store of the install, and the package must lie in it as only the global store lays it out. A package outside the repository for any other reason keeps the plain message.
- Decode failures of a manifest name its key names (never its values); other failure text is
  position-only.
