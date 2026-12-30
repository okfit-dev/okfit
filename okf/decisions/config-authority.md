---
type: Decision
title: A bundle's own config governs validation and the consumer's governs presence, location, access and context
description: A bundle with its own okfit.toml validates by that file wherever it is mounted; the consumer's config says which bundles and checkouts are present, where, and what may be done with them, and cannot change how a mounted bundle validates. A key in the wrong file warns and is ignored, and a mounted bundle with a malformed config is one error finding while the rest still validate.
tags:
  - architecture
  - config
sources:
  - resource: ../../packages/engine/src/config/set.ts
    title: readGoverning reads and merges a bundle's own config and strips the misplaced keys.
  - resource: ../../packages/core/src/LintTable.ts
    title: The config-misplaced-key and bundle-config-invalid codes.
  - resource: https://github.com/okfit-dev/okfit/issues/444
    title: The design questions this Decision answers.
generated:
  by: okfit/claude-code
  at: 2026-12-30T10:03:18Z
status: stable
x-okfit-integrity:
  generated:
    body: 8a751da98594c5ca
  verified:
    by: human:spencer
    at: 2026-12-30T16:15:30Z
    content: a4d962decdfafdff
    resources:
      '../../packages/engine/src/config/set.ts': bb07e116be7e1efe
      '../../packages/core/src/LintTable.ts': fb43ce02ab06021f
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-23T18:30:05Z
  - by: human:spencer
    at: 2026-12-24T02:21:58Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-27T12:59:52Z
  - by: human:spencer
    at: 2026-12-27T15:41:36Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
  - by: human:spencer
    at: 2026-12-30T16:15:30Z
---

# A bundle's own config governs validation and the consumer's governs presence, location, access and context

## Context

A bundle mounted in several repositories must validate the same way in each, or
a finding depends on who looks. A repository that mounts a bundle still has to
say where it is and what agents here may do with it. Two files can say both, so
the split has to be one rule.

## Decision

- **A bundle's own config governs validation.** Every bundle other than the
  project's own `[bundle]` bundle is governed by `<bundle root>/okfit.toml`:
  the file is read, merged `DEFAULTS < profile < file` (okfit's own
  [severity layers](../modules/engine.md#severity-layers), of which a selected writing style is the only one, go between the last two), and supplies the
  profile, lint table, writing style (selected there and [defined in a plugin](style-rules-are-plugin-data.md)), types, tags, actors, staleness and `[references]`. It
  travels with the bundle. Its `[overrides]` govern its files, and their globs are relative to its root.
- **A mounted code repository's own bundle is governed by that repository's project config.** Most code repositories keep a bundle at `okf/` and a config such as `.config/okfit.toml` that names it, with no `okfit.toml` in the bundle. When a checkout holds no bundle with its own `okfit.toml` at that place, okfit reads the checkout's project config (`.okfit.toml`, `okfit.toml`, then `.config/okfit.toml`, the first there is) and mounts the bundle its `[bundle]` names (or `okf/`, when the config declares no bundle at all, as at home), under its `[bundle] name` or else the checkout's name. That config supplies the profile, lints and vocabulary, and the bundle's [project root](per-bundle-project-root.md) is the checkout, so it validates here as it does at home. An `okfit.toml` in the bundle, when there is one, governs instead. A name that belongs to another declared checkout is not taken, and a config that names a directory outside its repository names nothing of the project's: the bundle is `invalid`.
- **The consumer's config governs presence, location, access and context.** It
  says which bundles and checkouts exist, where, with what `access`, and what
  `purpose` an agent is told. It cannot change a validation key of a mounted
  bundle, and its `[overrides]` do not reach into one, whatever path their globs name. One code is the exception: `secret-detected` is judged in a bundle from another repository [by the project's rules](secrets-through-betterleaks.md), which the bundle can add to and not take from. The project's own `[bundle]` bundle is governed by the consumer's config, as before.
- **One key of a bundle's own config binds the consumer.** `[bundle] access = "read"` makes the bundle read-only wherever it is mounted, and the consumer's `access` can only narrow further ([access](bundle-access.md)).
- **A key in the wrong file is ignored with a warning.** In a mounted bundle's own config, `bundles`, `checkouts`, `repo`, `submit` and `settle` belong in the consumer's config, and `bundle_set` and `contribute` in the knowledge repository's root config. `[checkouts.<name>] trusted` decides whether the plugins of a mounted bundle run, so only the consumer's config says it ([what keeps a plugin from running](declared-plugins.md#what-still-keeps-a-plugin-from-running)). `[plugins]` is no misplaced key there: a bundle declares the plugins it needs, and `load_plugins = false` there keeps its own off. `[markdown] files` and `exclude` name files outside every bundle, so only the project's own config and its local file say them, and a user-level config does not ([the repository scope](repository-scope.md)). Each is dropped before the merge and reported as `config-misplaced-key` (`warn`, at the severity of that bundle's own lint table) naming the file and the right place, as an unknown key is reported today. The check lives in the engine, above the codec, since core does not know which file a key came from.
- **Such a bundle is its repository's to fix.** The project that mounts it can neither [write it](bundle-access.md) nor change how it validates, so a run over every bundle counts its findings on one line and leaves them out of the exit code. Asking for the bundle, with `--bundle` or by a file in it, lists and counts them. A broken link from the project's own bundle into it is still the project's error, and so is a config of that repository that is broken or that leads out of it.
- **A mounted bundle with a malformed config is one finding.** Its `okfit.toml`
  fails to decode (or is a link that leaves the checkout): the bundle's state is
  `invalid`, it is listed, and one `bundle-config-invalid` finding (`error`, unless the project's `[lint]` sets `bundle_config_invalid`)
  names the file. A directory that is absent or empty, or holds files but has no
  `okfit.toml` and is named by no config of its checkout, is `not-mounted` and gives no finding (see [A missing mount is
  not mounted, never an error](missing-mounts.md)). The other bundles still
  validate.
- **A checkout's own root config** is the only way to know which bundles it
  holds. One that cannot be parsed resolves none of its bundles and is reported
  as one `bundle-config-invalid` finding on the set.

## Alternatives rejected

Letting the consumer tighten or relax a mounted bundle's lints would make one
bundle validate two ways and would defeat the point of a shared bundle. A
config key in the bundle's frontmatter instead of a file would not exist before
the bundle loads. Failing the whole run on one malformed config was rejected
because one broken mount should not hide every other bundle's findings.

Asking each code repository to add an `okfit.toml` inside its bundle was rejected. The bundle would then have two configs to keep the same, and until they matched it would report findings here that it does not report at home. Counting a code repository's findings toward the consumer's exit code was rejected because the consumer can only wait for the other repository to act.

## Consequences

A consumer that wants a stricter check on a mounted bundle must change the
bundle, not its own config. A key that is correct but in the wrong file does
nothing and warns, which is the signal to move it. `okfit.toml` at a bundle root
is an asset of the bundle (a `.md`-less file), not a concept.
