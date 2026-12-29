---
type: Decision
title: A profile resolves from a path or a package, inside the repository that names it
description: How [bundle.profile] names a profile that is not built in, where the manifest and its code module may live, when the code runs, and how a load is kept per revision.
tags:
  - architecture
  - config
  - security
sources:
  - resource: https://github.com/okfit-dev/okfit/blob/861ec6b2d02c52dbd2e8cefea04ae4d12feb49dd/packages/engine/src/profiles/external.ts
    title: Locating, reading, importing and refusing an external profile.
  - resource: https://github.com/okfit-dev/okfit/blob/861ec6b2d02c52dbd2e8cefea04ae4d12feb49dd/packages/engine/src/profiles/resolver.ts
    title: The resolver keeps one load per manifest and code state, at the current revision, and the last good one beside it.
  - resource: https://github.com/okfit-dev/okfit/blob/861ec6b2d02c52dbd2e8cefea04ae4d12feb49dd/packages/lsp/src/features/profileWatchers.ts
    title: The one dynamic registration that watches a loaded profile's real files.
  - resource: ../../packages/engine/src/config/resolve.ts
    title: mergeWithProfile reads the string form and the table form of [bundle] profile.
  - resource: ../interfaces/plugin-contract.md
    title: The manifest, the module and the contract this resolution loads.
generated:
  by: okfit/claude-code
  at: 2026-12-25T04:15:02Z
status: deprecated
superseded_by: /decisions/declared-plugins.md
x-okfit-integrity:
  generated:
    body: c1d9340220703e43
  verified:
    by: human:spencer
    at: 2026-12-26T22:57:57Z
    content: 56f39a2dc7546a66
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
---

# A profile resolves from a path or a package, inside the repository that names it

## Context

A profile is a TOML manifest plus an optional code module. Config can name a built-in
profile by name; a profile that is kept in a repository or installed as a dependency
needs a way to be named too, and it is data and code from outside the program.

## Decision

`[bundle.profile]` takes exactly one of `path` and `package`
([the config schema](../interfaces/okfit-config-schema.md)).

- A `path` is relative to the governing config's project root: the directory the config
  file that names it sits in (the parent of `.config` for `.config/okfit.toml`), the bundle's
  own directory for a mounted one. `--root` moves the project a command acts on but never
  moves a profile: a config in one place cannot run the code of another. `..` may be
  written; the real path must stay inside the project (for a bundle in a declared
  checkout, inside that checkout). It names a directory holding `okfit-profile.toml`, or the
  manifest itself. An absolute path is refused.
- A `package` is looked up as `node_modules/<name>` from the same root and each parent,
  through links, never past the repository root, and its `package.json` names the manifest
  in `okfit.profile`. The name must be an npm package name, so no path, URL, `file:`,
  `data:` or `node:` specifier is ever looked up.
- The manifest and the code module it names (`[profile] checks`, relative to the
  manifest) are confined to their directory by real path, size bounded (256 KiB and 1 MiB),
  and read through the confined read. The entry is an ES module file, `.js`, `.mjs`, `.ts` or `.mts`; a TypeScript one is loaded by the runtime's own type
  stripping, outside `node_modules` only (a package ships JavaScript); no loader is added.
- A refusal is a `profile-unloadable` (or `profile-contract-unsupported`) finding on the
  config file, one cleaned line that never carries an absolute path, and the bundle
  validates against the defaults.
- A `path` names a directory holding a file called exactly `okfit-profile.toml`, or that
  file; any other file name is refused before it is read. The same holds for the manifest a
  package's `okfit.profile` names. A manifest or `package.json` that does not parse is
  reported by position (line and column) and never quotes its content.
- Only a project's config may name a profile by `path` or `package`: the project file, its
  local overlay, an explicit `--config`, or the config of a mounted bundle under the checkout
  rule. A user-level or system config naming one is `profile-unloadable` on that file without
  touching the file system, because the repository the user stands in is not theirs to run.
  A built-in profile named by name still works from any tier.
- **When the code runs** is [the trust Decision's](profile-code-trust.md): for the project's
  own bundle and for a bundle inside the project's repository that no declared checkout holds
  and that lies in no repository of its own, only when the project's config says
  `[profiles] allow_code = true` (and nothing says `false`) and the user has granted the
  repository on this machine (`okfit trust`, [the grant](profile-code-grants.md)); for a bundle in a declared
  checkout, never unless the project's config trusts the checkout, and for a bundle in a
  nested repository no trusted checkout holds, never. A profile whose code is withheld has its manifest
  read and its checks listed as `profile-code-disallowed` or `checkout-untrusted`.
- A module is imported with the kit's `ModuleImport.versioned`, under a digest of the module text
  alone, so a changed module is imported again and an unchanged one never twice, whatever the
  manifest says. A process imports at most 64 distinct digests per module real path
  (`PROFILE_IMPORT_LIMIT`, beside `PROFILE_IMPORT_TIMEOUT`): past it nothing is imported, the last
  good profile stays in force when there is one for the code state, else the profile is dropped,
  and either way `profile-unloadable` says to restart the process. The refusal comes with the 65th
  distinct version. An import that throws counts like one that works, because Node keeps what it
  started. The map of counts holds at most 256 modules (a module never imported before is refused
  past that, the same way). The load itself is cached under
  the digest of both texts (manifest and module), one per (manifest real path, code state), holding only the current
  revision: a changed manifest evicts the older revision, and nothing the loader read outlives
  the lookup. The loaded profile is deep-frozen, so two bundles that share it share no
  mutable state.
- The loader is total: whatever a module exports, a throwing getter, a Proxy, a thenable or a
  hostile shape, is one cleaned `profile-unloadable` finding, never a defect, a stack or an
  absolute path. The manifest is decoded and its contract judged before the module is imported.
- A module that does not settle its import is abandoned after five seconds. That limit
  covers the import promise only: a module that blocks the thread with a synchronous loop, or
  keeps the event loop alive (a timer, an open handle), can hang okfit, and nothing here can stop it.
- `ProfileResolver.resolveExternal` and its `ProfileScope` are `@internal`: the engine's
  own resolution is the only caller, so the scope (which holds the trust decision) is never
  built by a front end.

## A profile is a config source, and a reload goes through the gate

A loaded path or package profile makes its manifest and its entry module config sources of role
`profile` on the engine's record: each has a revision (one more per accepted change of the
profile's digest) and `okfit context` lists a rejected one with tier `profile`. An editor or the
language server that sees either file change sends a `ConfigChanged` for it; only the folders
whose record holds the file resolve again, and the resolution reads the profile through the same
loader as the first time: read again, confined again, and judged again against `allow_code`, the
user's grant (read from the grants file at every resolution, so a grant made or taken back counts on the next one), the
checkout's trust and the working-repository rule. No reload path imports a module the current
config would hold. The module is imported under the digest of its text, the entry module only: a file the
module imports is not read again, and Node keeps the module of every earlier revision in its
cache, so code that was imported once cannot be unloaded (which is why the number of imports is bounded). Turning `allow_code` off therefore
stops every later import, but the code already running in the process runs until the process ends.

**What "last good" covers.** One load of a profile is kept per (manifest real path, code state)
beside the current one. When the manifest or the module changes to text that is refused for its
content (a manifest that is not TOML or fails its schema, a contract this okfit does not
support, a module that does not import, register or match the manifest's checks, an entry that is
not an ES module file, `.js`, `.mjs`, `.ts` or `.mts`), the profile that last loaded under the same code state stays in force and the
config file that names it gets one `profile-unloadable` finding. It never covers:

- a location or confinement failure (the manifest or module path now leaves the repository, a
  link out, a package that is gone): the profile is dropped with the refusal;
- a different code state: a run-state load is never served when the current state is `disallowed`
  or `untrusted`, so last good code never runs where the current state holds it;
- a module that now fails confinement: the recorded module path is confined again inside the
  manifest's directory before the retained profile is returned.

A long-lived process keeps one revision per manifest (the cache bound holds through reloads), and
the retained loads are bounded the same way; a retained load that is served again becomes the most
recently used, so a profile in use is the last to go. The check runner drops the severity facts of a
profile's replaced check list, so a reload leaves nothing of the old one behind. The language server asks the client to watch the real
manifest and module of each loaded profile (one dynamic `workspace/didChangeWatchedFiles`
registration, relative patterns, resolved real paths inside the confinement root only, never
text from a manifest; none when the client does not support them, and then a profile is read again
when its config file changes). The events for those files are gathered until they have been quiet for
200 ms and then read once, because a tool that rebuilds a profile rewrites its files as a burst.
A burst that never goes quiet is read two seconds after it began.

## Consequences

A hostile manifest or module is data to the loader: every load failure it can cause is a
finding. What the loader cannot contain is code that runs: once a module is imported it is
trusted code, and it can hang the process, keep it alive, mutate what it is handed or read the
machine. That is why [who may run profile code](profile-code-trust.md) is a decision of its
own, and why its limits (the digest is not the file that is imported, the freeze is shallow,
the cache key has no scope) are listed there. A profile's own module state is its own: nothing
stops two bundles that share a module from sharing what the module keeps in its own variables.
