# @okfit/profiles

## 0.24.0

### Features

- The writing style `plain` has two more rules, for symbols that stand for a word. `okfit/and` reports a plus sign between two things, as in "a title + a description", and `okfit/about` reports a tilde before a number, as in "\~30 seconds". Neither reports a sum, joined characters or a range of versions. [#856][#856]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.28.0 | 0.28.1 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#856]: https://github.com/okfit-dev/okfit/pull/856

## 0.23.2

### Bug Fixes

- The style rule `okfit/simply` no longer reports "more simply", which says how a thing is done. [#854][#854]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.27.0 | 0.28.0 |
| @okfit/sdk | dependency | updated | 0.2.1 | 0.2.2 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#854]: https://github.com/okfit-dev/okfit/pull/854

## 0.23.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.26.0 | 0.27.0 |
| @okfit/sdk | dependency | updated | 0.2.0 | 0.2.1 |

## 0.23.0

### Features

#### `plain` has 44 rules

- The writing style `plain` had four phrases to avoid and a sentence limit. It now has 44 rules in seven groups, each with a reason and an example. It is okfit's own advice and follows no published standard. No profile selects it, so nothing changes until a bundle has `style = "plain"`.

- A bundle that selects it gets new findings:

- `warn` for a word or a phrase with a plainer one, such as `utilize`, `prior to`, `e.g.` and `and/or`

- `info` for a paragraph of more than eight sentences, and for "since" after a comma

- `info` for a sentence of more than 40 words, as before, where a text in parentheses now counts as one word

- The other rules only advise: `okfit style --word <text>` shows them and `okfit validate` does not. To remove or change a rule, extend `okfit/plain` in a style of your own plugin. [#844][#844]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.25.0 | 0.26.0 |
| @okfit/sdk | dependency | updated | 0.1.0 | 0.2.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#844]: https://github.com/okfit-dev/okfit/pull/844

## 0.22.0

### Breaking Changes

- The package no longer exports the derivation, provenance, trust and git code. Import `Derivation`, `Trust`, `GitHistory`, `Canonical`, `BodyProvenance`, `RepositoryConfigRefusedError` and their types and errors from `@okfit/engine`.
- `Provenance`, `RepositoryTrust`, `asConsumerRepository`, `asDeclaredCheckout`, `inBundleRepository` and `refusedRepositoryKeys` are internal to the engine and are exported nowhere.
- `@effected/git`, `@effected/glob`, `@effected/jsonc`, `@effected/source` and `@effected/walker` are no longer peer dependencies.

### Features

- `Publications.bodyOf` and `Publications.bodyDigest` give the text and the digest that a Publication's stamp records of a source. [#842][#842]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#842]: https://github.com/okfit-dev/okfit/pull/842

## 0.21.0

### Breaking Changes

#### The profile is part of the plugin `okfit`

- The entry point `@okfit/profiles/software-project` is gone, and its codes `software-project/<name>` are now `okfit/<name>`. `profile = "software-project"` in a config stays as it is.

- **Migration:** import `okfitPlugin` or `BUILTIN_PLUGINS` from `@okfit/profiles/builtin`. In your config, rename `[lint.software-project]` to `[lint.okfit]`, and use the new code names in overrides and in comments that suppress a finding. [#835][#835]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.24.0 | 0.25.0 |
| @okfit/sdk | dependency | updated | 0.0.0 | 0.1.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#835]: https://github.com/okfit-dev/okfit/pull/835

## 0.20.0

### Features

- `Derivation.digestBytes`, the digest of a file's bytes, and `Trust.exempt` and `Trust.standing`, which say whether a concept's verification is judged at all. [#828][#828]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.23.0 | 0.24.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#828]: https://github.com/okfit-dev/okfit/pull/828

## 0.19.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.22.0 | 0.23.0 |

## 0.19.0

### Breaking Changes

- `HumanActorNotAllowedError` carries the exit code `64`, a refused request. It carried none, so the CLI exited `3`. [#789][#789]

### Features

- `software-project/publication-drift` reports a page rendered from a concept of another mounted bundle, written `name:path` in `x-okfit-renders`, when that concept's body changed or was never stamped. The message names the source as the page wrote it. A page that was silent before can get this warning; re-render it, then run `okfit sync --publication`. [#811][#811]

#### Document shapes in `software-project`

- Ten types declare the sections their concepts hold: `Project`, `Module`, `Decision`, `Convention`, `Runbook`, `Glossary`, `Limitation`, `Roadmap`, `Surface` and `Publication`. A `Decision` holds Context, Decision, Alternatives rejected and Consequences, for example, and the Steps of a `Runbook` hold a numbered list.

- The profile sets the six `shape_*` lints to `off`, so a bundle's report does not change on upgrade. Turn on the ones you want in `okfit.toml`:

```toml
[lint]
shape_section_missing = "warn"
```

- The `off` also covers a shape your project declares under this profile, so set the keys you want for that too
- `[types.<Name>.shape.sections.<id>]` changes one section of a shape, and `shape = false` under `[types.<Name>]` drops it
- `okfit context` and the MCP server's `describe_vocabulary` list the `shape` check as `disabled-by-config` until you turn a `shape_*` key on [#768][#768]
- The software-project profile declares the writing style `plain`: a sentence of at most 40 words (`info`) and four phrases to avoid (`warn`). It selects no style, so nothing changes until a project sets `[bundle] style = "plain"`. [#806][#806]

### Bug Fixes

- `software-project/publication-orphan` no longer reports a render source written `name:path`. The reference lints report it: `reference-undeclared`, `reference-missing` or `reference-not-mounted`. In a bundle that declares no references the finding drops from an error to the warning `reference-undeclared`, so `okfit validate` can exit `0` where it failed before. Set `reference_undeclared = "error"` in `[lint]` to keep the failure. [#766][#766]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.21.0 | 0.22.0 |
| @effected/git | peerDependency | updated | ^0.49.0 | ^0.51.0 |
| @effected/glob | peerDependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/jsonc | peerDependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/markdown | peerDependency | updated | ^0.43.0 | ^0.46.0 |
| @effected/source | peerDependency | updated | ^0.5.0 | ^0.6.0 |
| @effected/walker | peerDependency | updated | ^0.38.0 | ^0.41.0 |

[#768][#768]

### Maintenance

- The repository moved to `okfit-dev/okfit`: the `repository`, `homepage` and `bugs` links in `package.json` now point at the new home [#761][#761]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#761]: https://github.com/okfit-dev/okfit/pull/761

[#766]: https://github.com/okfit-dev/okfit/pull/766

[#768]: https://github.com/okfit-dev/okfit/pull/768

[#789]: https://github.com/okfit-dev/okfit/pull/789

[#806]: https://github.com/okfit-dev/okfit/pull/806

[#811]: https://github.com/okfit-dev/okfit/pull/811

## 0.18.0

### Breaking Changes

#### `software-project` is a profile on the public contract, and the old profile API is removed

- The `software-project` profile is now written like any other profile: a manifest plus a code module. The profile registry that was specific to this package is gone, along with the types around it. These names are no longer exported from `@okfit/profiles`:

- `Profiles`, `PROFILE_NAMES` and `ProfileName`

- `Profile`, `ProfileDiagnostic` and `ProfileDiagnosticCode`

- `Layout`, `LayoutDirectory`, `DocsPreset` and `SurfaceTemplate`

- `Publications.check`

- **Migration:** reach the profile through its subpaths. `@okfit/profiles/software-project` exports the `manifest` and, as its default export, the `register` function of its code module. `@okfit/profiles/builtin` exports `BUILTIN_PROFILES`, the list a front end hands to the engine's `ProfileResolver.layer({ builtins })`. The profile's shape types now live in `@okfit/core` (`ProfileManifest`, `ProfileRegister`). `Publications.resolveRef` and `Publications.rendersOf` are unchanged.

#### Five lint codes are renamed, with no aliases

| Before | Now |
| :-- | :-- |
| `publication-drift` | `software-project/publication-drift` |
| `publication-orphan` | `software-project/publication-orphan` |
| `project-missing` | `software-project/project-missing` |
| `project-multiple` | `software-project/project-multiple` |
| `project-not-at-root` | `software-project/project-not-at-root` |

- The check that raises the two `publication-*` codes is now `software-project/publications`, and the `project-*` codes belong to `software-project/project`. The three `project-*` codes can now be configured like any other: set them in `[lint.software-project]`, with each hyphen written as an underscore.

- Findings with these codes are reported with source `profile`; the two `publication-*` findings were `core.lint` before.

- **Migration:** rename the codes wherever you match on them. A `[lint] publication_drift` or `publication_orphan` key is no longer read, and `okfit validate` warns `config-unknown-key` naming the new home; move it to `[lint.software-project]`. Replace `publications` with `software-project/publications` wherever you name the check, such as the engine's `disabledChecks` option.

### Features

#### `Trust` exposes the pieces of a concept's signal

- A concept's trust signal splits into the part that needs the clock and the part that does not, so a caller can keep the second and recompute only the first.

- `Trust.inputWith(concept, humans)` builds the integrity input from an `[actors].humans` allow-list

- `Trust.contentDigest(concept)` is the one effectful step: the digest a bound verification is checked against, or why it cannot be had (`ContentDigest`)

- `Trust.parts(concept, humans, content)` returns the signal's tier and integrity decision (`SignalParts`) without a clock

- `Trust.withClock(concept, parts, now)` adds the staleness at `now` and returns the `ConceptSignal`

- `ContentDigest` and `SignalParts` are exported as types. Nothing was removed or renamed.

- The profile ships a `Project` scaffold, so `okfit init` and `okfit new Project` write `project.md` from the profile's own template, and its `Publication` type marks `x-okfit-renders` as a list.

- `@okfit/profiles/builtin` and `@okfit/profiles/software-project` are new subpaths of the package. [#691][#691]

### Performance

- `software-project/publication-drift` hashes no source while that code is `off`.
- `Trust.signals` no longer opens a `Trust.signal` span for each concept. A call to `Trust.signal` alone still opens it. A trace of an edit on a large bundle is much smaller; a dashboard that counted `Trust.signal` spans under `Validate.run` will see none there. [#687][#687]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.20.0 | 0.21.0 |
| @effected/git | peerDependency | updated | ^0.48.0 | ^0.49.0 |
| @effected/markdown | peerDependency | updated | ^0.41.0 | ^0.43.0 |

[#684][#684]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#684]: https://github.com/spencerbeggs/okfit/pull/684

[#687]: https://github.com/spencerbeggs/okfit/pull/687

[#691]: https://github.com/spencerbeggs/okfit/pull/691

## 0.17.0

### Breaking Changes

- The lints of `@okfit/profiles` run as checks that `@okfit/engine` runs, and their functions are removed.

- `Provenance.lint` and its `skipGitTier` option are removed. `okfit validate --skip-provenance` still skips the git tier, as the engine's `edit` tier.

- `Trust.lint` is removed. `Trust.signals` and `Trust.evaluate` stay.

- `Publications.lint` is removed.

- **Migration:** run the engine (`@okfit/engine`'s `run`, or an engine built with `makeEngine`) over the bundle. Its report carries `generated-at-drift`, `verified-drift`, `publication-drift` and `publication-orphan` findings at the severities `[lint]` sets.

### Features

- `Provenance.bodyCheck` is the recorded-digest tier of `generated-at-drift` as a check: memoized, one document at a time, needing `Digest` and no git.
- `Provenance.gitCheck` is the git-history tier as a check: memoized, one document at a time, declaring `requires: ["git"]`, so it reads the engine's `GitFacts` and runs on a full event, never on a keystroke.
- `Trust.check` reports `verified-drift` as a check under every profile. `Publications.check` reports `publication-drift` and `publication-orphan` for the software-project profile.

### Bug Fixes

- Outside a git repository, tier-1 (recorded-digest) `generated-at-drift` findings are now reported. Before, the lint returned nothing at the first concept that needed git and dropped the tier-1 findings it had already collected. [#659][#659]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.19.7 | 0.20.0 |
| @effected/git | peerDependency | updated | ^0.46.0 | ^0.48.0 |
| @effected/glob | peerDependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/markdown | peerDependency | updated | ^0.39.0 | ^0.41.0 |
| @effected/walker | peerDependency | updated | ^0.37.0 | ^0.38.0 |

[#671][#671]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#659]: https://github.com/spencerbeggs/okfit/pull/659

[#671]: https://github.com/spencerbeggs/okfit/pull/671

## 0.16.13

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.19.6 | 0.19.7 |
| @effected/git | peerDependency | updated | ^0.45.0 | ^0.46.0 |
| @effected/markdown | peerDependency | updated | ^0.38.0 | ^0.39.0 |

[#652][#652]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#652]: https://github.com/spencerbeggs/okfit/pull/652

## 0.16.12

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.19.5 | 0.19.6 |
| @effected/git | peerDependency | updated | ^0.44.0 | ^0.45.0 |
| @effected/glob | peerDependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/walker | peerDependency | updated | ^0.36.0 | ^0.37.0 |

[#645][#645]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#645]: https://github.com/spencerbeggs/okfit/pull/645

## 0.16.11

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.19.4 | 0.19.5 |
| @effected/git | peerDependency | updated | ^0.43.0 | ^0.44.0 |

[#638][#638]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#638]: https://github.com/spencerbeggs/okfit/pull/638

## 0.16.10

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.19.2 | 0.19.3 |
| @effected/git | peerDependency | updated | ^0.42.0 | ^0.43.0 |
| @effected/markdown | peerDependency | updated | ^0.37.0 | ^0.38.0 |

[#608][#608]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#608]: https://github.com/spencerbeggs/okfit/pull/608

## 0.16.9

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.19.1 | 0.19.2 |
| @effected/commands | devDependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/config-file | devDependency | updated | ^0.37.0 | ^0.38.0 |
| @effected/git | devDependency | updated | ^0.41.0 | ^0.42.0 |
| @effected/kit | devDependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/schemastore | devDependency | updated | ^0.37.0 | ^0.37.1 |
| @effected/walker | devDependency | updated | ^0.35.0 | ^0.36.0 |
| @effected/git | peerDependency | updated | ^0.41.0 | ^0.42.0 |
| @effected/walker | peerDependency | updated | ^0.35.0 | ^0.36.0 |

[#588][#588]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#588]: https://github.com/spencerbeggs/okfit/pull/588

## 0.16.8

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.19.0 | 0.19.1 |
| @effected/git | peerDependency | updated | ^0.40.0 | ^0.41.0 |
| @effected/glob | peerDependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/jsonc | peerDependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/markdown | peerDependency | updated | ^0.36.0 | ^0.37.0 |
| @effected/walker | peerDependency | updated | ^0.34.0 | ^0.35.0 |

[#586][#586]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#586]: https://github.com/spencerbeggs/okfit/pull/586

## 0.16.7

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.18.1 | 0.19.0 |
| @effected/git | peerDependency | updated | ^0.39.0 | ^0.40.0 |
| @effected/glob | peerDependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/jsonc | peerDependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/markdown | peerDependency | updated | ^0.35.0 | ^0.36.0 |
| @effected/walker | peerDependency | updated | ^0.33.0 | ^0.34.0 |
| @okfit/core | peerDependency | updated | 0.18.0 | 0.18.1 |
| effect | peerDependency | updated | ~4.1.0 | ~4.2.0 |

[#572][#572]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#572]: https://github.com/spencerbeggs/okfit/pull/572

## 0.16.6

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.18.0 | 0.18.1 |
| @effected/git | peerDependency | updated | ^0.39.0 | ^0.40.0 |
| @effected/glob | peerDependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/jsonc | peerDependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/markdown | peerDependency | updated | ^0.35.0 | ^0.36.0 |
| @effected/walker | peerDependency | updated | ^0.33.0 | ^0.34.0 |
| effect | peerDependency | updated | ~4.1.0 | ~4.2.0 |

## 0.16.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.17.1 | 0.18.0 |

## 0.16.4

### Bug Fixes

- `RepositoryConfigRefusedError` gives a remediation hint for a refused `include` or `includeIf`: move the include's target outside the work tree, or remove it

### Maintenance

- `RepositoryTrust` and `asConsumerRepository` are `@internal`: only the engine grants repository trust

## 0.16.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.17.0 | 0.17.1 |
| @effected/git | peerDependency | updated | ^0.36.0 | ^0.37.0 |
| @effected/markdown | peerDependency | updated | ^0.34.0 | ^0.35.0 |

## 0.16.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.16.0 | 0.17.0 |
| @effected/git | peerDependency | updated | ^0.34.0 | ^0.36.0 |
| @effected/markdown | peerDependency | updated | ^0.32.0 | ^0.34.0 |
| @effected/walker | peerDependency | updated | ^0.32.0 | ^0.33.0 |

## 0.16.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.15.0 | 0.16.0 |
| @effected/markdown | peerDependency | updated | ^0.30.0 | ^0.32.0 |
| @effected/walker | peerDependency | updated | ^0.30.0 | ^0.32.0 |

## 0.16.0

### Breaking Changes

- The software-project profile now sets `[bundle] non_concepts` to `**/README.md`, `**/AGENTS.md`, `**/CONTRIBUTING.md` and `**/SKILL.md`, the four names OKF 0.3 §3.2 lists. A bundle on this profile that holds any other `.md` file without frontmatter or without a `type` now gets a `non-concept-unlisted` warning from `okfit validate`, with no change on your side.

- To clear the warning, do one of these:

- Give the file frontmatter with a `type`.

- Move the file out of the bundle.

- Set `[bundle] non_concepts` in your project config. A value you set replaces the profile's list, so repeat any of the four names you still need.

- Set the lint to `off`.

```toml
[bundle]
non_concepts = ["**/README.md", "**/SKILL.md", "docs/notes/**"]

[lint]
non_concept_unlisted = "off"
```

- The warning does not change the exit code of `okfit validate`.

- `ConceptSignal` gains a required `staleness` field. Code that constructs a `ConceptSignal` must now supply it.

- `DriftReason` gains the literal `verified-before-change`. A consumer that holds an exhaustive `Record<DriftReason, ...>` or switches over every reason must add it.

- Verification integrity is now current only while its bound entry is itself current under OKF 0.3 §5.3: a binding dated before the concept's `generated.at` evaluates as drifted with reason `verified-before-change`, and its drift detail carries the editor and time of the last change. Such a concept needs `okfit verify` run again.

- The built-in `software-project` profile fields move under the `x-okfit-` prefix. `kind`, `layer`, `pins`, `supersedes`, `bounds`, `repository`, `gate`, `justifies`, `occurred`, `guard`, `audience`, `url`, `surface`, `renders`, `entry`, `crosses` and `runbooks` become `x-okfit-<field>`, and `links_to` becomes `x-okfit-links-to`. Keys nested inside an okfit mapping take no prefix (`x-okfit-renders[].body`). OKF's own keys, and fields a project declares in its own config, do not move.

- The `required` lists of the built-in types name the prefixed fields, so a `software-project` bundle that has not been migrated reports `required-key-missing`. Run `okfit sync` to rename the keys.

- `SurfaceTemplate.frontmatter` keys in the surface presets use the prefixed names.

- `Canonical.EXCLUDED_KEYS` now excludes `x-okfit-integrity` and no longer excludes a bare `integrity`. Renaming `integrity` changes no content digest. Renaming a profile key does, so a verified concept that carries a profile field reads as `verified-drift` until a human re-runs `okfit verify`.

- A user config that names a built-in field by its bare key, in a `[types.<T>.fields.<k>]` table or in that type's `required` list, keeps `<k>` unrenamed for that type; update the config by hand, then run `okfit sync` to rename the key.

### Features

- `Publications.resolveRef` resolves a leading `/` from the bundle root, strips `#` and `?` suffixes and percent-decodes the reference.
- The Decision type's guidance names `superseded_by` and `supersedes`.
- `verified-drift` no longer reports the `verified-before-change` reason; the core lint of that name is its single reporter.
- `Trust.boundEntry` is now public. It returns the `x-okfit-integrity.verified` binding when it names the latest human entry, and ignores the `[actors].humans` allow-list and whether the entry is current.
- New exports `ProfileKeys` (field name to key spelling), `PROFILE_FIELD_NAMES`, and the types `ProfileFieldName` and `ProfileKey`, so code builds a profile key from a name instead of writing the literal.

### Bug Fixes

- `verified-drift` skips a concept whose status is outside the vocabulary.
- The `verified-drift` range is correct after an ignored `verified` entry.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.14.0 | 0.15.0 |
| @effected/markdown | peerDependency | updated | ^0.29.0 | ^0.30.0 |

## 0.15.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/git | peerDependency | updated | ^0.33.0 | ^0.34.0 |

## 0.15.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/git | peerDependency | updated | ^0.32.0 | ^0.33.0 |

## 0.15.0

### Features

- `Derivation.generatedAt` now fails with the new `ConceptOutsideRepositoryError`, naming the file, when a concept resolves outside the repository through an escaping symlink or when containment cannot be proved. It replaces the opaque `GitCommandError` this case produced before, and `GeneratedAtError` and `Provenance.lint` include it.
- Adds software-project vocabulary round four. A `Flow` type (directory `flows/`, optional path fields `entry`, `crosses` and `resource`) holds a runtime sequence across several modules. A `Fixture` type (directory `fixtures/`, `resource` required, optional `runbooks`) holds a stand-in for an external thing and takes the default 90-day staleness window. A `config` tag covers a project's own user-facing configuration, and `compat` now also covers portability across agent hosts, runtimes, and operating systems.

### Refactoring

- Hash persisted `integrity.*` digests directly through core's `Digest` service instead of `JsoncFingerprint.hashText`; digest output is byte-identical

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.13.5 | 0.14.0 |

## 0.14.7

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.13.4 | 0.13.5 |
| @effected/glob | peerDependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/walker | peerDependency | updated | ^0.29.0 | ^0.30.0 |

## 0.14.6

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.13.3 | 0.13.4 |
| @effected/glob | peerDependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/walker | peerDependency | updated | ^0.28.0 | ^0.29.0 |

## 0.14.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.13.2 | 0.13.3 |
| @effected/walker | peerDependency | updated | ^0.27.0 | ^0.28.0 |

## 0.14.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.13.1 | 0.13.2 |
| @effected/git | peerDependency | updated | ^0.30.0 | ^0.32.0 |
| @effected/glob | peerDependency | updated | ^0.20.0 | ^0.21.0 |
| @effected/jsonc | peerDependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/markdown | peerDependency | updated | ^0.28.0 | ^0.29.0 |
| @effected/source | peerDependency | updated | ^0.4.0 | ^0.5.0 |
| @effected/walker | peerDependency | updated | ^0.26.0 | ^0.27.0 |
| effect | peerDependency | updated | ~4.1.2 | ~4.1.0 |

[#370][#370]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#370]: https://github.com/spencerbeggs/okfit/pull/370

## 0.14.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.13.0 | 0.13.1 |
| @effected/glob | peerDependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/markdown | peerDependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/walker | peerDependency | updated | ^0.25.1 | ^0.26.0 |

[#367][#367]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#367]: https://github.com/spencerbeggs/okfit/pull/367

## 0.14.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.12.1 | 0.13.0 |
| @effected/glob | peerDependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/jsonc | peerDependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/markdown | peerDependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/source | peerDependency | updated | ^0.3.0 | ^0.4.0 |
| @effected/walker | peerDependency | updated | ^0.25.0 | ^0.25.1 |

[#362][#362]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#362]: https://github.com/spencerbeggs/okfit/pull/362

## 0.14.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.12.0 | 0.12.1 |
| @effected/git | peerDependency | updated | ^0.29.0 | ^0.30.0 |
| @effected/glob | peerDependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/jsonc | peerDependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/markdown | peerDependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/source | peerDependency | updated | ^0.2.0 | ^0.3.0 |
| @effected/walker | peerDependency | updated | ^0.24.0 | ^0.25.0 |
| effect | peerDependency | updated | ~4.1.1 | ~4.1.2 |

[#357][#357]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#357]: https://github.com/spencerbeggs/okfit/pull/357

## 0.14.0

### Breaking Changes

- The digest and lint helpers now require core's `Digest.Digest` service (from `effect/crypto`) instead of `Crypto.Crypto`, which Effect 4.1 removed. This affects `Derivation.digestFull`, `Derivation.digest`, `Derivation.bodyDigest`, `Derivation.contentDigest`, `Provenance.lint`, `Publications.lint`, `Trust.signal`, `Trust.signals` and `Trust.lint`. The digest functions' error channel is now `never` (no more `PlatformError`). Digests are byte-identical to before.

- To migrate, provide a `Digest` layer where you previously provided `Crypto`:

```typescript
import { NodeCrypto } from "@effect/platform-node";
import { Effect } from "effect";

program.pipe(Effect.provide(NodeCrypto.layerDigest));
```

- Content digests now canonicalize through `@effected/jsonc`'s `JsoncFingerprint` (RFC 8785, relaxed for `bigint`, `undefined`, non-finite numbers and `toJSON`). Existing digests are byte-identical. `Canonical.json` is removed, and `Canonical.contentInput` now returns a `Result`.
- A frontmatter value holding an unpaired surrogate (a YAML `"\uD800"` escape) is no longer hashed. `Derivation.contentDigest` fails with the new `ContentUnhashableError`, which names the frontmatter path. `Trust` reports a bound concept like that as drifted with the new `DriftReason` `content-unhashable`, and its `verified-drift` finding is ranged at the offending value. [#354][#354]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.11.8 | 0.12.0 |
| @effected/git | peerDependency | updated | ^0.27.0 | ^0.29.0 |
| @effected/glob | peerDependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/jsonc | peerDependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/markdown | peerDependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/source | peerDependency | updated | ^0.1.0 | ^0.2.0 |
| @effected/walker | peerDependency | updated | ^0.22.0 | ^0.24.0 |
| effect | peerDependency | updated | ^4.0.0 | ~4.1.1 |

[#354][#354]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#354]: https://github.com/spencerbeggs/okfit/pull/354

## 0.13.0

### Breaking Changes

- `Derivation.worktreeRoot` has been removed. Resolve the repository root with `Git.repoRoot(dir, { ignoreRepositoryEnv: true })` from `@effected/git`, which is also what `Derivation.generatedAt` now uses.

### Bug Fixes

- `generatedAt` derivation again finds a repository defined only by `GIT_DIR` and `GIT_WORK_TREE` (a bare-dotfiles setup with no `.git` on disk), by retrying with that environment honoured when the hook-safe lookup finds none. [#339][#339]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.11.7 | 0.11.8 |
| @effected/git | peerDependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/glob | peerDependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/jsonc | peerDependency | updated | ^0.20.0 | ^0.21.0 |
| @effected/markdown | peerDependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/walker | peerDependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/source | peerDependency | added | — | ^0.1.0 |

[#339][#339]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#339]: https://github.com/spencerbeggs/okfit/pull/339

## 0.12.0

### Breaking Changes

- `@okfit/profiles` now declares `@effected/walker`, `@effected/jsonc` and `@effected/glob` as peer dependencies. `Derivation.worktreeRoot` walks upward with `@effected/walker`, and the body and content digests hash through `@effected/jsonc`'s `JsoncFingerprint.hashText`. Install the three alongside `@okfit/profiles` if your project does not already have them; anything that also uses `@okfit/core` already does, since core requires all three. Digests are byte-identical to the previous release, so stamped `integrity` values stay valid. [#334][#334]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.11.6 | 0.11.7 |
| @effected/git | peerDependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/glob | peerDependency | added | — | ^0.15.0 |
| @effected/jsonc | peerDependency | added | — | ^0.20.0 |
| @effected/walker | peerDependency | added | — | ^0.21.0 |

[#334][#334]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#334]: https://github.com/spencerbeggs/okfit/pull/334

## 0.11.0

### Features

- `Derivation.worktreeRoot(start)` resolves the repository root by walking up to the nearest `.git` entry, which stays correct inside a linked worktree's git hook where `git rev-parse --show-toplevel` does not

### Bug Fixes

- `Derivation.generatedAt` derives the right commit for a concept in a linked worktree when `GIT_DIR` is exported (as in a pre-commit hook), instead of reporting it `untracked` [#320][#320]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.11.5 | 0.11.6 |
| @effected/markdown | peerDependency | updated | ^0.22.0 | ^0.23.0 |

[#320][#320]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#320]: https://github.com/spencerbeggs/okfit/pull/320

## 0.10.6

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.11.4 | 0.11.5 |
| @effected/git | peerDependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/markdown | peerDependency | updated | ^0.20.0 | ^0.22.0 |

[#316][#316]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#316]: https://github.com/spencerbeggs/okfit/pull/316

## 0.10.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.11.3 | 0.11.4 |
| @effected/git | peerDependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/markdown | peerDependency | updated | ^0.19.0 | ^0.20.0 |

[#310][#310]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#310]: https://github.com/spencerbeggs/okfit/pull/310

## 0.10.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.11.2 | 0.11.3 |
| @effected/markdown | peerDependency | updated | ^0.18.0 | ^0.19.0 |

[#303][#303]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#303]: https://github.com/spencerbeggs/okfit/pull/303

## 0.10.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.11.1 | 0.11.2 |
| @effected/git | peerDependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/markdown | peerDependency | updated | ^0.17.0 | ^0.18.0 |

[#300][#300]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#300]: https://github.com/spencerbeggs/okfit/pull/300

## 0.10.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.11.0 | 0.11.1 |
| @effected/git | peerDependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/markdown | peerDependency | updated | ^0.16.0 | ^0.17.0 |

[#292][#292]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#292]: https://github.com/spencerbeggs/okfit/pull/292

## 0.10.1

### Features

- The software-project profile's Decision guidance asks for topical file names. [#284][#284]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node-shared | dependency | removed | 4.0.2 | — |
| @okfit/core | dependency | updated | 0.10.0 | 0.11.0 |

[#284][#284]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#284]: https://github.com/spencerbeggs/okfit/pull/284

## 0.10.0

### Breaking Changes

- `Derivation.generatedBy` reads `git config okfit.actor` first, so a Git test double that answers every key with one value must return none for `okfit.actor`
- `GeneratedByError` gains `ActorConfigInvalidError`
- `RendersEntry.body_sha256` is now `RendersEntry.body`
- `Derivation.bodyDigest` returns a 16-hex truncated SHA-256 instead of the full digest
- Generated and Publication digests are read from `integrity.generated.body` and `renders[].body`

### Features

#### Trust

- New `Trust` facade with `signal`, `signals` and `lint`, plus the `ConceptSignal`, `IntegrityState` and `DriftReason` types. The `verified-drift` lint fires when a verified concept's body or authored frontmatter no longer matches `integrity.verified.content`, when a human entry carries no binding, or when a later human entry is not the bound one. It is a signal, not a gate.

#### Canonical

- New `Canonical` facade with `json`, `contentInput` and `EXCLUDED_KEYS`: the exact string a content digest hashes, insensitive to quoting, flow or block style, key order and CRLF. Integers beyond 2^53 are encoded as their decimal literal.

#### Derivation

- `Derivation.digest` and `Derivation.digestFull` hash a string to a 16-hex or full SHA-256
- `Derivation.contentDigest` hashes the canonical content input of a concept
- `Derivation.recordedBody` reads a concept's recorded body digest from `integrity.generated.body`, else a legacy `generated.body_sha256`
- New `Trust.evaluate` and `Trust.needsDigest`, with the `EvaluateInput` type, so a caller can evaluate a concept's trust signal from inputs it has already gathered
- `Trust.lint` accepts precomputed signals, so a surface that already holds them does not recompute digests
- `Trust.lint` no longer emits `verified-drift` for draft or deprecated concepts, which `okfit verify` refuses to re-bind; their signal still reads drifted [#280][#280]
- `Trust.signal`, `Trust.signals` and `Trust.inputOf` take the config as a second argument, and `EvaluateInput` gains `humans`; pass the merged config the concept was loaded under
- `Derivation.generatedBy` reads `git config okfit.actor` first, so a person can choose their `human:<id>` explicitly; a value with `@`, a glob, or a non-`human:` prefix fails the new `ActorConfigInvalidError`, and a value equal to an exact `[actors].humans` entry takes that entry's spelling
- New `Derivation.verifier` resolves the human and enforces a non-empty `[actors].humans` allow-list, failing the new `HumanActorNotAllowedError`
- Glob entries in `[actors].humans` are matched by the allow-list but never returned as a resolved id
- New `actor-not-allowed` drift reason: a binding whose actor a non-empty `[actors].humans` does not list is drifted and reported by `verified-drift`
- `DriftReason` is exported as a schema as well as a type [#281][#281]

### Bug Fixes

- The `stale` lint description is corrected
- The `generated-at-drift` message names `generated.body_sha256` when the recorded digest came from that legacy field [#278][#278]

### Documentation

- The software-project Decision guidance now allows editing stable Decisions, with drift prompting re-verification

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.9.2 | 0.10.0 |
| @effected/git | peerDependency | updated | ^0.20.0 | ^0.21.0 |
| @effected/markdown | peerDependency | updated | ^0.15.0 | ^0.16.0 |
| effect | peerDependency | updated | 4.0.2 | 4.0.2 |

[#282][#282]

- New `Trust.evaluate` and `Trust.needsDigest`, with the `EvaluateInput` type, so a caller can evaluate a concept's trust signal from inputs it has already gathered
- `Trust.lint` accepts precomputed signals, so a surface that already holds them does not recompute digests
- `Trust.lint` no longer emits `verified-drift` for draft or deprecated concepts, which `okfit verify` refuses to re-bind; their signal still reads drifted [#280][#280]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#278]: https://github.com/spencerbeggs/okfit/pull/278

[#280]: https://github.com/spencerbeggs/okfit/pull/280

[#281]: https://github.com/spencerbeggs/okfit/pull/281

[#282]: https://github.com/spencerbeggs/okfit/pull/282

## 0.9.0

### Breaking Changes

- `Profile` now requires `docsPresets: ReadonlyArray<DocsPreset>`. Custom `Profile` implementations must add it; an empty array is valid. [#237][#237]

### Features

- Add a `contributor-guides` Surface template to the `monorepo-shared-docs` docs preset (audience `contributors`, resource the root `docs/` folder), with a skeleton for task-shaped guides: who it is for, prerequisites, numbered steps, what success looks like, and the rules it restates.
- Add a contributor-guide reference to the `docs-templates` skill with the same skeleton. [#247][#247]
- Add `DocsPreset` and `SurfaceTemplate` types and a required `docsPresets` member on `Profile`. The `software-project` profile ships four presets of starter Surface concept templates: `npm-package`, `monorepo-router`, `monorepo-shared-docs`, and an additive `site` preset that swaps the README templates for one-page variants linking to the site.
- Add `Surface` and `Publication` concept types to the `software-project` profile, stored under `surfaces/` and `publications/`. A Surface describes where one kind of published docs lives and who reads it; a Publication records which concepts a published page was rendered from.
- Add a `Publications` export with `resolveRef`, `rendersOf`, and `lint`. `lint` reports `publication-drift` when a source concept changed after the page was rendered, and `publication-orphan` when a publication references a concept that does not exist. [#237][#237]

### Bug Fixes

- `publication-orphan` now also fires for an empty `renders` list and for a `surface` that resolves to a concept that is not a `Surface`; the message names the actual type. An absent `surface` is left to `required-key-missing` instead of producing a second, unclear message. [#247][#247]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.8.5 | 0.9.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#237]: https://github.com/spencerbeggs/okfit/pull/237

[#247]: https://github.com/spencerbeggs/okfit/pull/247

## 0.8.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.8.3 | 0.8.4 |
| @effected/git | peerDependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/markdown | peerDependency | updated | ^0.14.0 | ^0.15.0 |
| effect | peerDependency | updated | 4.0.0-rc.118 | ^4.0.0 |

[#225][#225]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#225]: https://github.com/spencerbeggs/okfit/pull/225

## 0.8.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.8.2 | 0.8.3 |
| @effected/git | peerDependency | updated | ^0.18.0 | ^0.19.0 |

[#203][#203]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#203]: https://github.com/spencerbeggs/okfit/pull/203

## 0.8.1

### Bug Fixes

- Moved to `effect` 4.0.0-rc.118 import paths for hex encoding, so the package loads under `effect` rc.118 [#196][#196]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.8.0 | 0.8.1 |
| @effected/git | peerDependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/markdown | peerDependency | updated | ^0.12.0 | ^0.14.0 |
| effect | peerDependency | updated | 4.0.0-rc.117 | 4.0.0-rc.118 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#196]: https://github.com/spencerbeggs/okfit/pull/196

## 0.8.0

### Features

#### Diagnostics now range at the offending value

- `Provenance.lint`'s `generated-at-drift` diagnostic now ranges at the `generated.at` value itself (falling back to no range only when the concept has no frontmatter block), instead of carrying no range at all. The `software-project` profile's `project-multiple` and `project-not-at-root` diagnostics now range at the misplaced concept's `type` value; `project-missing`, being bundle-level rather than about one concept, still carries no range. Both changes use `@okfit/core`'s new `DiagnosticRange.forFrontmatterPath`, so an editor surfacing these diagnostics can now underline the actual value instead of the whole frontmatter block. [#179][#179]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.7.4 | 0.8.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#179]: https://github.com/spencerbeggs/okfit/pull/179

## 0.7.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.7.3 | 0.7.4 |
| @effected/git | peerDependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/markdown | peerDependency | updated | ^0.11.0 | ^0.12.0 |
| effect | peerDependency | updated | 4.0.0-rc.116 | 4.0.0-rc.117 |

[#173][#173]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#173]: https://github.com/spencerbeggs/okfit/pull/173

## 0.7.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.7.1 | 0.7.2 |
| @effected/git | peerDependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/markdown | peerDependency | updated | ^0.10.0 | ^0.11.0 |
| effect | peerDependency | updated | 4.0.0-rc.115 | 4.0.0-rc.116 |

[#162][#162]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#162]: https://github.com/spencerbeggs/okfit/pull/162

## 0.7.3

### Bug Fixes

- fixes pnpm v12 clsure issues

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.7.0 | 0.7.1 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

## 0.7.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.6.0 | 0.7.0 |

## 0.7.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.5.0 | 0.6.0 |

## 0.7.0

### Features

- The `software-project` profile now sets `lint.status_missing = "warn"`, its first opinion on a lint severity. Projects using this profile are warned when a concept carries neither `status` nor a `verified` entry, rather than letting it silently read as `stable`. [#120][#120]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.4.1 | 0.5.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#120]: https://github.com/spencerbeggs/okfit/pull/120

## 0.6.0

### Features

#### Two new types

- `Invariant` (`invariants/`) — a property the code holds by construction, enforced by the type system or pinned by a test, not followed by people; optional path-kind `resource` naming the type, function, or test that enforces it
- `Incident` (`incidents/`) — a dated production failure kept as one narrative: what shipped broken, how it looked, the root cause, and the guard; requires `occurred` (free text, an ISO 8601 date) and takes an optional path-kind `guard`

#### A new Module kind

- `worker` — a detached sidecar or worker bundle another module spawns, with its own lifecycle, that is not itself a package or action

#### Two new tags

- `github` — the GitHub platform surface: the APIs, Apps and tokens, Actions, Packages, check runs, pull request conventions
- `docs` — the documentation itself: provenance, rot, re-derivation, and what a claim would take to falsify

#### Guidance

- `Gotcha` says to omit `resource` and name the outside system when nothing in this repository produces the misleading signal, and that a known bug nobody is scheduled to fix is a Gotcha until the fix is planned

- `Roadmap` says the converse: a known bug with nobody queued to fix it is a Gotcha, not a Roadmap

- `okfit init` scaffolds the two new directories. Existing bundles are unaffected: the types, kind, and tags are available, not required. [#114][#114]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#114]: https://github.com/spencerbeggs/okfit/pull/114

## 0.5.0

### Features

#### Three new types

- `Consumer` (`consumers/`) — an external application that consumes this repository and thereby scopes it; requires `repository`
- `Roadmap` (`roadmaps/`) — a gate and the forward-looking work behind it, held as intent rather than as a Decision; optional free-text `gate`
- `Measurement` (`measurements/`) — a dated empirical result; optional path-kind `justifies` naming the Decisions it supports

#### Three new tags

- `bundle` — install weight and reachability, distinct from runtime `performance`

- `observability` — how the system reports on itself

- `deps` — how third-party dependencies are declared, pinned, and distributed

- `okfit init` scaffolds the three new directories. Existing bundles are unaffected: the types are available, not required. [#90][#90]

### Bug Fixes

- `Derivation.humanActorId` trims the leading and trailing dashes of a name slug with an index walk instead of `/^-+|-+$/`, whose `-+$` alternative backtracked quadratically over a long dash run (CodeQL `js/polynomial-redos`). [#93][#93]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.4.0 | 0.4.1 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#90]: https://github.com/spencerbeggs/okfit/pull/90

[#93]: https://github.com/spencerbeggs/okfit/pull/93

## 0.4.0

### Features

- The `software-project` profile grows its vocabulary:

- Five new types, each with its own layout directory: `Runbook` (a repeatable operational procedure), `Glossary` (a repo-specific term), `Limitation` (a known edge of a contract), `DataModel` (an internal source-of-truth structure), and `Gotcha` (a state or result that looks like one thing and is the opposite).

- Three new tags: `dx`, `ci`, `compat`.

- `Module.kind` gains `harness` (a private test-only package never published) and `config-dependency` (a package consumed through pnpm `configDependencies`).

- `Interface.kind` gains `runtime` (a runtime binding or platform capability rather than a shape).

- `Module` gains two optional fields: `layer` (the module's position in the repository's dependency-layering scheme) and `pins` (paths to sibling modules it is exact-version-pinned alongside). [#64][#64]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.3.1 | 0.4.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#64]: https://github.com/spencerbeggs/okfit/pull/64

## 0.3.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.3.0 | 0.3.1 |
| @effected/git | peerDependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/markdown | peerDependency | updated | ^0.9.1 | ^0.10.0 |
| effect | peerDependency | updated | 4.0.0-rc.112 | 4.0.0-rc.115 |

- Moves to `effect@4.0.0-rc.115`; peer ranges advance with it. [#55][#55]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#55]: https://github.com/spencerbeggs/okfit/pull/55

## 0.3.0

### Breaking Changes

- `Provenance.lint`'s requirements channel now includes `Crypto.Crypto`,
  alongside the existing `Git | GitHistory | FileSystem.FileSystem | Path.Path`. A caller providing `NodeServices.layer` (or anything built
  on it, like `@okfit/engine`'s `OkfitPlatform`) needs no change; only a
  caller assembling a narrower custom layer for `Provenance.lint` directly
  must add `Crypto.Crypto` to it. [#49][#49]

### Features

- `Derivation` gained `bodyDigest(text)`: a lowercase hex sha256 of the
  normalized body (the same normalization `Derivation.body` already
  applies), computed through effect's own `Crypto` service rather than
  `node:crypto`, so it carries `Crypto.Crypto` in its R channel the same
  way `Derivation.generatedAt` carries `Git | GitHistory`.
- `Provenance.lint(bundle, config, options?)` now runs in two tiers
  (issue #19). When a concept records `generated.body_sha256`, drift is
  decided entirely by comparing that digest against the current body's
  digest — no git call at all, so it also catches an edited-but-uncommitted
  body immediately, and it survives a squash or rebase merge that only
  rewrites commit dates. A concept with no recorded digest falls back to
  the original git-derived date comparison. A new optional
  `{ skipGitTier }` option skips that git-derived fallback entirely (no git
  spawn) while leaving the digest tier unaffected; it defaults to `false`,
  so every existing caller's behavior is unchanged.

```ts
import { Provenance } from "@okfit/profiles";

// Skip only the git-derived fallback tier; a recorded digest is still checked.
const diagnostics = yield* Provenance.lint(bundle, config, { skipGitTier: true });
```

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.2.0 | 0.3.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#49]: https://github.com/spencerbeggs/okfit/pull/49

## 0.2.0

### Features

- First usable release of `@okfit/profiles`: named, opinionated configuration profiles built on `@okfit/core`. A profile is a complete `OkfitConfig` value plus derivation rules for `generated.at` and `generated.by`; core itself stays opinion-free.

#### The `software-project` profile

- `Profiles.softwareProject` describes a software repository's knowledge bundle: five concept types (`Project`, `Module`, `Decision`, `Convention`, `Interface`, `Reference`) and five tags (`architecture`, `testing`, `release`, `security`, `performance`). `Profiles.get(name)` resolves a profile by exact name. `Profiles.softwareProject.check(bundle)` additionally enforces that exactly one `Project` concept exists and lives at the bundle root.

```ts
import { Profiles } from "@okfit/profiles";
import { Option } from "effect";

const profile = Profiles.get("software-project"); // Option.some(...)
```

#### Layout scaffolding

- `Profiles.softwareProject.layout` describes the file tree `okfit init` scaffolds for this profile — the root `index.md`, `log.md`, `project.md`, and one directory per concept type — kept separate from the config value itself.

#### Derivation from git

- `Derivation` computes `generated.at` from a concept's git history (the author date of the commit whose blob first differs from its predecessor, using `@effected/git`'s `Git.log` with `firstParentDiffMerges` to catch conflict-resolving merges), resolves the human actor from git identity against `config.actors.humans`, and computes `stale_after` as a pure addition on top of `generated.at`. An uncommitted body is reported as `{ _tag: "uncommitted", reason: "untracked" | "dirty" | "unborn" }` rather than silently substituting the current time.

#### Provenance lint

- `Provenance.lint(bundle, config)` is the `generated-at-drift` lint (`lint.generated_at_drift`, default severity `"info"`): it flags a committed concept whose `generated.at` no longer matches the instant its body was actually last changed, comparing decoded `DateTime.Utc` values and reporting both instants plus a 7-character commit sha in the message. It is silent for uncommitted concepts and returns nothing outside a git repository. [#16][#16]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.1.0 | 0.2.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#16]: https://github.com/spencerbeggs/okfit/pull/16

## 0.1.0

### Features

- Bootstrap the okfit monorepo with package skeletons for core, profiles, cli, mcp, plugin, and the Claude Code plugin.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.0.0 | 0.1.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!
