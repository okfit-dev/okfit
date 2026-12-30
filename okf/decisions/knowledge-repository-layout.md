---
type: Decision
title: A knowledge repository is flat, one directory per bundle, and one or several repositories are both supported
description: okfit supports several bundles from one knowledge repository and one bundle per repository; a knowledge repository holds one directory per bundle, each with its own okfit.toml, and an optional root okfit.toml with bundle_set and contribute.
tags:
  - architecture
  - config
sources:
  - resource: ../../packages/engine/src/config/set.ts
    title: "discover and resolveBundleSet: bundle_set.discover globs name the okfit.toml of each bundle; a checkout's root config is read for them."
  - resource: ../../packages/core/src/OkfitConfig.ts
    title: The bundle_set, checkouts and contribute tables.
  - resource: https://github.com/okfit-dev/okfit/issues/444
    title: The design questions this Decision answers.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: 3328c2112fd43961
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 62e25ffc72bf06be
    resources:
      '../../packages/engine/src/config/set.ts': bb07e116be7e1efe
      '../../packages/core/src/OkfitConfig.ts': 119d3a6344db113f
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-27T12:59:52Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# A knowledge repository is flat, one directory per bundle, and one or several repositories are both supported

## Context

Git hosts grant access per repository. A bundle that must be hidden from the
readers of another needs its own repository; bundles that share readers are
easier to keep in one. Selecting directories from one repository saves reading,
not access.

## Decision

okfit supports both: **several bundles from one knowledge repository**, and
**one bundle per repository**. A repository that holds one bundle is a
knowledge repository of one.

A **knowledge repository** holds bundles and config only. Its layout is flat:

```text
okf-sandbox
  okfit.toml          optional root config: bundle_set and contribute
  patterns/okfit.toml
  kit/okfit.toml
```

- Each bundle is one directory at the top level and carries its own
  `okfit.toml` with `[bundle] path = "."`. That file says what the bundle is
  and how it validates, and travels with it.
- The optional root `okfit.toml` carries `[bundle_set] discover = ["*/okfit.toml"]`
  (globs relative to the project root, naming the `okfit.toml` of each bundle) and `[contribute]`. With
  `discover`, `okfit validate` at the repository root validates every bundle
  without listing each one. The root config has no `[bundle]` table, so it has no bundle of its own.
- A consumer's `[checkouts.<name>]` takes the bundles a checkout's root config
  discovers, or a subset named in `bundles = [...]`. A listed name the checkout
  does not hold is not mounted: when the checkout's root config declares
  `bundle_set`, a name its discovery did not find is not mounted; direct naming
  (`<checkout path>/<name>`) applies only to a checkout with no root config or
  none with a `bundle_set`. Each selected bundle sits at
  `<checkout path>/<name>`.
- A bundle can also be declared directly with `[bundles.<name>] path = "..."`,
  with no checkout. A `[bundles.<name>]` that points at a checkout's bundle
  narrows its access instead of declaring a second bundle. Any bundle root, by
  whichever table and spelling, whose real path lies inside a declared checkout
  is held to that checkout's boundary and access (it can narrow the access,
  never widen it). The rule is one sentence: a symbolic link that physically
  lives inside a declared checkout may not lead outside that checkout; a
  symbolic link that lives anywhere else belongs to the consumer and is
  followed. A checkout may not be the project root or contain it (a config
  error, exit 64); one outside the project is allowed. A checkout that makes
  its own content unreadable makes only that bundle or checkout `invalid`.
  A checkout must be declared for its content to be held to it, so a
  submodule should be declared as a checkout.
- **A checkout may also be a code repository**, which holds code and one bundle of its own. okfit finds that bundle through the repository's project config ([which config governs](config-authority.md)) and mounts it read-only ([access](bundle-access.md)). `bundles = [...]` may leave it out by not naming it, and a `[bundles.<name>]` table that points at its directory names it. When its name is taken, or it lies inside another bundle or around one, the declared bundle stays and this one is omitted with a reason, never a config error.
- Two bundles with the same name, or the same real directory, or one bundle
  inside another (whatever their access), are a config error that names both
  declarations (exit 64). Sibling bundles of one checkout are not nested.
- A checkout's `[bundle_set]` and `[contribute]` are read only from `okfit.toml` at the checkout's top
  level, and a bundle's governing config as `<bundle>/okfit.toml`, or for a code repository's own bundle from its project config. A bundle
  directory, a config or a nested checkout's path that goes through a link
  stored in a checkout that leaves it is not read.
- Every path in a config, `bundle_set.discover` included, resolves against that
  config's project root, as `bundle.path` does, not against a `.config/`
  directory.

## Alternatives rejected

One repository per bundle only would force a repository for every bundle that
shares readers, which is cost with no access benefit. One repository only would
make a hidden bundle impossible. A nested layout (bundles under a `bundles/`
directory of the knowledge repository) adds a path segment every consumer would
repeat; a flat layout lets the repository root be the bundle set. Requiring each
bundle to be listed in the root config was rejected for the discovery glob,
which is how the sandbox replaces its hand-written validate script.

## Consequences

A directory the discovery glob matches whose name is not a valid bundle name is
skipped with a `bundle-config-invalid` finding that names the rule (see
[The terms bundle set, checkout, knowledge repository and reference
root](bundle-set-terms.md)). A checkout whose root config cannot be parsed
resolves none of its bundles and reports one `bundle-config-invalid` finding on
the set; the run continues. Only `okfit bundles submit` and `okfit bundles settle` act on `[contribute]` (see
[Agents submit per task and generated files are regenerated, not
merged](concurrent-writers.md)).
