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
    title: The resolver keeps one load per manifest, revision and code permission.
  - resource: ../../packages/engine/src/config/resolve.ts
    title: mergeWithProfile reads the string form and the table form of [bundle] profile.
  - resource: ../../docs/superpowers/specs/2026-12-18-profiles-public-contract-design.md
    title: The design, section (d).
generated:
  by: okfit/claude-code
  at: 2026-12-20T17:27:39Z
status: draft
x-okfit-integrity:
  generated:
    body: 51675097df2e909a
---

# A profile resolves from a path or a package, inside the repository that names it

## Context

A profile is a TOML manifest plus an optional code module. Config can name a built-in
profile by name; a profile that is kept in a repository or installed as a dependency
needs a way to be named too, and it is data and code from outside the program.

## Decision

`[bundle.profile]` takes exactly one of `path` and `package`
([the config schema](../interfaces/okfit-config-schema.md)).

- A `path` is relative to the governing config's project root (the consumer's root for
  the project's own bundle, the bundle's own directory for a mounted one). `..` may be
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
- The code module runs only for the project's own bundles (the consumer's repository).
  A bundle in a declared checkout has its manifest read and its code never imported: the
  profile reports code state `untrusted` and `okfit context` lists its checks as
  `checkout-untrusted`. The switch that turns code off for the project's own profiles is
  a later task's; until it lands, a profile the project names runs its code on every
  `okfit validate`.
- A module is imported with `?okfit=<digest>` where the digest covers the manifest text
  and the module text, so a changed module is imported again and an unchanged one never
  twice. One load is kept per (manifest real path, revision, code permission); the loaded
  profile is deep-frozen, so two bundles that share it share no mutable state. A module
  that does not settle is abandoned after five seconds; a module that blocks the thread
  with a synchronous loop cannot be interrupted.

## Consequences

A hostile manifest or module is data to the loader: every refusal is a finding, never a
crash or a hang. A profile's own module state is its own: nothing stops two bundles that
share a module from sharing what the module keeps in its own variables.
