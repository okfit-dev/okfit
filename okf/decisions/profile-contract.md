---
type: Decision
title: A profile is a manifest plus an optional module that gets okfit's runtime as an argument
description: Why a profile is split into a TOML manifest and a code module, why the module receives the running okfit's values instead of importing them, why the facts it may read are a frozen list, when the contract version starts to move, why every profile code and check id is namespaced with no bare alias, why one loader serves every profile, and what a profile may not define.
tags:
  - architecture
  - config
sources:
  - resource: https://github.com/okfit-dev/okfit/blob/861ec6b2d02c52dbd2e8cefea04ae4d12feb49dd/packages/core/src/Profile.ts
    title: The public contract, the manifest schema, ProfileApi and the helpers.
  - resource: ../../packages/core/src/Facts.ts
    title: Facts and ProfileFacts, the frozen list a profile's code gets.
  - resource: https://github.com/okfit-dev/okfit/issues/736
    title: The question of what ProfileApi promises when core adds a fact.
  - resource: https://github.com/okfit-dev/okfit/issues/720
    title: Drift of a page rendered from a concept in another bundle, which the fifteenth fact was added for.
  - resource: https://github.com/okfit-dev/okfit/blob/861ec6b2d02c52dbd2e8cefea04ae4d12feb49dd/packages/engine/src/profiles/load.ts
    title: The one loader and the check-to-manifest match.
  - resource: https://github.com/okfit-dev/okfit/blob/861ec6b2d02c52dbd2e8cefea04ae4d12feb49dd/packages/engine/__test__/profiles/profileApi.test.ts
    title: The test that pins the nine members and the fifteen facts.
  - resource: ../../packages/profiles/src/builtin.ts
    title: BUILTIN_PROFILES, the list the okfit distribution ships.
  - resource: ../interfaces/plugin-contract.md
    title: What the contract is, from a profile author's side.
generated:
  by: okfit/claude-code
  at: 2026-12-27T00:22:19Z
status: deprecated
superseded_by: /decisions/declared-plugins.md
x-okfit-integrity:
  generated:
    body: 8e4b7e593706773f
  verified:
    by: human:spencer
    at: 2026-12-27T04:03:24Z
    content: aaad914b1f345b42
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-27T04:03:24Z
---

# A profile is a manifest plus an optional module that gets okfit's runtime as an argument

## Context

A profile says what a bundle should contain (types, tags, severities, layout) and may add checks. Before the public
contract the default profile was a literal inside `@okfit/profiles` that the engine knew by name, and a check could
not come from anywhere else. Profiles that live in a repository or ship as packages need a form that okfit can read
without running them, because [who may run profile code](profile-code-trust.md) is the user's choice and a profile
must still describe its vocabulary when its code is withheld. The contract itself is
[the profile contract](../interfaces/plugin-contract.md).

## Decision

- **A profile is a TOML manifest and, optionally, a code module.** The manifest is data and everything that must
  load when code is switched off: definitions, codes, layout and the declarations of its checks. The module only
  supplies the `run` of each declared check. One TypeScript module exporting everything was rejected: loading a
  module runs it, so definitions could not load while code is withheld.
- **The module receives okfit's runtime as an argument and imports only types.** `register(api)` gets `Check`,
  `Facts`, `Diagnostic`, `DiagnosticRange`, `DiagnosticFix`, `Effect`, `Path` and `Digest` from the running okfit. Peer-importing
  `@okfit/core` and `effect` was rejected: a globally installed okfit and a repository's own dependencies resolve
  different copies, and an Effect from another copy cannot be run. The cost is a narrower API for authors. From okfit
  1.0.0 on, widening `ProfileApi`, like adding a manifest key, is a new contract version, so an older okfit refuses a
  profile that uses it with `profile-contract-unsupported` and its clear message, not with `manifest-invalid` or `code-failed`; a
  version-floor key in the manifest was rejected, because the contract major already is the floor.
- **`ProfileApi` is frozen at the surface it has today, and grows later by additions (Spencer, on issue 736).**
  `api.Facts` is `ProfileFacts`, the fourteen facts a profile had when the ruling was made and one added since, and not core's whole `Facts`.
  A new core fact is left out on purpose, so core can add one for its own checks, as it did for document shapes, without
  promising it to every profile; putting one in the list is a decision of its own. Growing the surface before freezing it
  was rejected, and so was marking a part of it unstable.
  - The members are nine: `contract`, `Check`, `Facts`, `Diagnostic`, `DiagnosticRange`, `DiagnosticFix`, `Effect`, `Path` and `Digest`.
  - The facts are fifteen: `Document`, `LinkTargets`, `SupersededByTarget`, `Bundle`, `Now`, `TypeRules`, `Tags`, `Scaffolds`, `Actors`, `ConfigFile`, `NonConcepts`, `Layout`, `DeclaredVersion`, `Walk` and `ReferencedConcepts`.
  - `ReferencedConcepts` is the one addition so far (Spencer, on issue 720). A page can be rendered from a concept of another bundle, and only the profile knows what such a page is. The fact gives the bundle, the id and the digest of the body for each named reference that is a concept of a loaded bundle, and nothing else.
  - Two other ways were rejected. Handing over the whole concept shows a profile the text of other bundles, private ones included, and is hard to take back. A check of the engine's own would have the engine name a profile and its codes.
  - The limits that come with it are accepted for 1.0.0: a profile's check cannot read git history, the disk, a heading outline, prose or its own settings, and cannot declare a refresh policy. A core check can.
  - A test pins both lists exactly, by value and by type, and fails when one is added or removed, with this reason as its message.
- **Contract versions start to increment at okfit 1.0.0, not before (Spencer, 2026-12-21).** Until then contract 1
  changes in place. The cost is that an older okfit refuses a profile that uses a newer key with `manifest-invalid`,
  not with the message about versions.
- **Every code and check id a profile owns is `<namespace>/<name>`, the namespace being `[profile] name`, with no
  bare alias.** A later core code cannot collide with a published profile's. The five codes the default profile
  once reported bare (`publication-drift`, `publication-orphan` and the three `project-*`) were renamed to
  `software-project/...` in a breaking change; their two `[lint]` keys went, and a config that still sets them gets
  `config-unknown-key` naming the new home. A frozen table that lent the old spellings was rejected as a permanent
  exception to the rule. Namespaces okfit holds (`core`, `okf`, `okfit`, `markdown` and the others the interface
  lists, `none` and the bare core lint keys) cannot be a profile's.
- **One loader serves every profile.** `loadProfile` judges the contract, decodes the manifest, calls `register` and
  matches the checks it returned to the manifest's declarations; any difference refuses the profile whole. A
  built-in profile differs only in how its module is obtained: the front end passes a static import, because the CLI
  is a bundle and a dynamic import of its own dependency by specifier is fragile there. The engine imports neither
  `@okfit/profiles/software-project` nor `@okfit/profiles/builtin` and names no profile (a boundary test holds it).
- **A profile defines no facts.** It declares checks that read the facts core publishes. The fact graph is not
  public and a fact's compute is synchronous and pure; a check that needs a derived value computes it in a memoized
  check. A check that reads a key the engine does not supply refuses the profile.
- **The default profile lives in `@okfit/profiles` at two subpaths** (`software-project`, `builtin`) and the library
  half (provenance, trust, derivation, git history) stays at the root. Provenance (`generated-at-drift`) and trust
  (`verified-drift`) are okfit's own integrity checks and run under every profile, including none.
- **A built-in profile is exempt from the code switch, the checkout trust and the grant**: its code is okfit's own,
  trusted by installing okfit, and switching it off would silently drop the publication and Project findings.
- **A load failure is a finding, not a stderr line**: `profile-unloadable`, `profile-contract-unsupported` and
  `profile-code-skipped` are core lint codes about config, on the file that names the profile. An unknown name in
  the string form of `[bundle] profile` keeps its older warning and defaults, because a new `error` finding would
  change the exit code of existing configs.
- **A type's scaffold is the key `scaffold`, not `constructor`**, because a property of that name is `Object` on
  every plain object: a type with none would read back a function, and every reader would need an own-key guard to
  be safe. `new` was rejected as a reserved word in a property position.

## Consequences

An author writes two files. A manifest written for another contract major still decodes, so the refusal names it.
A profile's module is code that runs with the user's permissions once allowed; this Decision only decides its shape,
and [the trust Decision](profile-code-trust.md) and [the grant](profile-code-grants.md) decide whether it runs.
Resolution from a path or a package is [its own Decision](profile-resolution.md).
