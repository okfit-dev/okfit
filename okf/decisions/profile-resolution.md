---
type: Decision
title: A profile resolves from a path or a package, inside the repository that names it
description: How [bundle.profile] names a profile that is not built in, where the manifest and its code module may live, when the code runs, and how a load is kept per revision.
tags:
  - architecture
  - config
  - security
sources:
  - resource: ../../packages/engine/src/profiles/external.ts
    title: Locating, reading, importing and refusing an external profile.
  - resource: ../../packages/engine/src/profiles/resolver.ts
    title: The resolver keeps one load per manifest and code state, at the current revision.
  - resource: ../../packages/engine/src/config/resolve.ts
    title: mergeWithProfile reads the string form and the table form of [bundle] profile.
  - resource: ../../docs/superpowers/specs/2026-12-18-profiles-public-contract-design.md
    title: The design, section (d).
generated:
  by: okfit/claude-code
  at: 2026-12-20T19:18:51Z
status: draft
x-okfit-integrity:
  generated:
    body: 2a0856eedb14ded2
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
  and read through the confined read. A `.ts` module is loaded by the runtime's own type
  stripping, outside `node_modules` only; no loader is added.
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
  own bundle and for a bundle inside the project's repository that no declared checkout holds,
  unless `[profiles] allow_code = false`; for a bundle in a declared checkout, never unless
  the project's config trusts the checkout. A profile whose code is withheld has its manifest
  read and its checks listed as `profile-code-disallowed` or `checkout-untrusted`.
- A module is imported with `?okfit=<digest>` where the digest covers the manifest text
  and the module text, so a changed module is imported again and an unchanged one never
  twice. One load is kept per (manifest real path, code state), holding only the current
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

## Consequences

A hostile manifest or module is data to the loader: every load failure it can cause is a
finding. What the loader cannot contain is code that runs: once a module is imported it is
trusted code, and it can hang the process, keep it alive, mutate what it is handed or read the
machine. That is why [who may run profile code](profile-code-trust.md) is a decision of its
own, and why its limits (the digest is not the file that is imported, the freeze is shallow,
the cache key has no scope) are listed there. A profile's own module state is its own: nothing
stops two bundles that share a module from sharing what the module keeps in its own variables.
