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
  at: 2026-12-24T18:16:01Z
status: stable
x-okfit-integrity:
  generated:
    body: 29a2598d1c6ad879
  verified:
    by: human:spencer
    at: 2026-12-26T22:57:57Z
    content: a817051d2ba6b9c7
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
  profile, lint table, writing style, types, tags, actors, staleness and `[references]`. It
  travels with the bundle. Its `[overrides]` govern its files, and their globs are relative to its root.
- **The consumer's config governs presence, location, access and context.** It
  says which bundles and checkouts exist, where, with what `access`, and what
  `purpose` an agent is told. It cannot change a validation key of a mounted
  bundle, and its `[overrides]` do not reach into one, whatever path their globs name. One code is the exception: `secret-detected` is judged in a bundle from another repository [by the project's rules](secrets-through-betterleaks.md), which the bundle can add to and not take from. The project's own `[bundle]` bundle is governed by the consumer's config, as before.
- **One key of a bundle's own config binds the consumer.** `[bundle] access = "read"` makes the bundle read-only wherever it is mounted, and the consumer's `access` can only narrow further ([access](bundle-access.md)).
- **A key in the wrong file is ignored with a warning.** In a mounted bundle's
  own config, `bundles`, `checkouts`, `repo` and `profiles` belong in the consumer's config,
  and `bundle_set` and `contribute` in the knowledge repository's root config. `[profiles]`
  and `[checkouts.<name>] trusted` decide whether code runs, so only the consumer's config
  says them ([who may run profile code](profile-code-trust.md)).
  `[markdown] files` and `exclude` name files outside every bundle, so only the project's own config and its local file say them,
  and a user-level config does not ([the repository scope](repository-scope.md)).
  Each is dropped before the merge and reported as `config-misplaced-key`
  (`warn`, at the severity of that bundle's own lint table) naming the file and
  the right place, as an unknown key is reported today. The check lives in the
  engine, above the codec, since core does not know which file a key came from.
- **A mounted bundle with a malformed config is one finding.** Its `okfit.toml`
  fails to decode (or is a link that leaves the checkout): the bundle's state is
  `invalid`, it is listed, and one `bundle-config-invalid` finding (`error`)
  names the file. A directory that is absent or empty, or holds files but has no
  `okfit.toml`, is `not-mounted` and gives no finding (see [A missing mount is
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

## Consequences

A consumer that wants a stricter check on a mounted bundle must change the
bundle, not its own config. A key that is correct but in the wrong file does
nothing and warns, which is the signal to move it. `okfit.toml` at a bundle root
is an asset of the bundle (a `.md`-less file), not a concept.
