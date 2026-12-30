---
type: Module
title: Profiles
description: The opinionated layer over core -- the plugin okfit ships, with its software-project profile and the names and Publication helpers it shares with the engine.
status: stable
resource: ../../packages/profiles
x-okfit-kind: package
tags:
  - architecture
generated:
  by: okfit/claude-code
  at: 2026-12-30T10:03:18Z
x-okfit-integrity:
  generated:
    body: f3495e62a520830f
  verified:
    by: human:spencer
    at: 2026-12-30T16:15:30Z
    content: 21e170e047daf987
verified:
  - by: human:spencer
    at: 2026-12-30T16:15:30Z
---

# Profiles

## Purpose

`@okfit/profiles` is the opinionated layer over `@okfit/core`. It ships the [plugin](../glossary/plugin.md) named `okfit`, whose one [profile](../glossary/profile.md) is `software-project` (types, tags, fields, lint severities, checks). Core stays opinion-free; everything that says what a bundle *should* contain lives here (`packages/profiles/CLAUDE.md:1-6`).

## Layout

The software-project config overlay sets `[bundle] non_concepts` to
`**/README.md`, `**/AGENTS.md`, `**/CONTRIBUTING.md` and `**/SKILL.md`, beside
its `status_missing = "warn"` lint, so the `non-concept-unlisted` lint and the
plugin hook guard every other typeless `.md`.

Ten of its types carry a document shape (`[types.<Name>.shape]`): Project, Module,
Decision, Convention, Runbook, Glossary, Limitation, Roadmap, Surface and
Publication. The profile sets the six codes core's `shape` check emits to `off`, so
a project opts in by setting a `shape_*` key, as this repository does. `okfit new`
gives a concept of these types the headings its shape requires whether or not the
codes are on; see [the
Decision](../decisions/profile-shapes.md).

It also declares the writing style `plain` ([how a bundle selects one](../interfaces/okfit-config-schema.md#bundle-style)) and selects it for nobody. A project turns it on with `[bundle] style = "plain"`. The style has 44 rules in seven groups:

- length: a sentence of at most 40 words and a paragraph of at most eight sentences, both at `info`;
- spelling and short forms, such as "for example" in place of `e.g.`;
- word choice, such as "to" in place of `in order to`;
- permission and possibility: "can", "may" and "must";
- actions, and things and states: one word for one thing. These rules only advise.

A word that a rule reports is a `warn`, except "since" after a comma, which is `info`. The rules are this repository's own advice, in its own words, and claim to follow no published standard. `okfit style plain` lists them. Each rule that reports has an example, and a test runs them all.

The plugin is written as any other is, with `definePlugin` of [`@okfit/sdk`](sdk.md) on [the plugin contract](../interfaces/plugin-contract.md). `src/okfit/plugin.ts` is its definition: types, tags, codes, the `software-project` profile with its lint defaults, docs presets and layout, and the `Project` scaffold. Its `checks` build the two checks (`project.ts`, `publications.ts`) with what okfit passes in, and `styles/` holds the rules, the groups and the `plain` writing style. It is reached through `@okfit/profiles/builtin` (`okfitPlugin`, and `BUILTIN_PLUGINS`, the list the front ends hand to the engine's `PluginResolver`), never from the package barrel; the engine names no plugin and does not import the subpath. `Publications.ts` holds what the check shares with the engine: how a `renders` reference resolves, and `Publications.bodyDigest`, the one place a body digest is computed. `ProfileKeys.ts` holds the frontmatter keys of the types' fields.

`okfit/presets/` holds the docs-surface presets as data of the profile (`docs_presets`): `npm-package`, `monorepo-router`, `monorepo-shared-docs` and the additive `site`. Each is a set of Surface templates whose bodies instruct the page author; core's schema refuses a preset file, a layout directory or a body that is not safe to write.

## Rules and boundaries

Effect v4 is pinned to `catalog:effected`; `@okfit/core`, `@effected/markdown` and `effect` are peers (Convention A). Nothing under `src/` imports `@effect/platform-node` or `node:child_process`, reads the environment or calls `process.cwd()`. The package has no git code: provenance, derivation and trust are in [the engine](engine.md#provenance).

A profile may default only the codes of its own plugin and the core codes about a bundle's content (`PROFILE_MAY_DEFAULT` in core's `LintTable.ts`): a `lint` that sets a trust, provenance, confinement or config code refuses the plugin, naming the code. The project's own config can still set any code.

## The profile's fields and findings

The software-project Decision guidance now tells authors to edit a Decision
whose choice still stands and to deprecate and supersede it only when the
choice changes, and names `superseded_by` (on the deprecated Decision) and
`x-okfit-supersedes` (on its successor), the profile's field keys carrying the `x-okfit-` prefix (see
[okfit's keys carry the x-okfit- prefix](../decisions/okfit-keys-carry-x-okfit-prefix.md)). The profile declares no `superseded_by` field:
it is a spec key that core already reads as a path field, and a declared path
field of the same name would be listed twice by `okfit mv`.

The `okfit/project` check's `project-not-at-root` finding anchors at the misplaced Project concept's `type` value; `project-missing` and `project-multiple` stay bundle-level. Its codes are `okfit/project-missing`, `okfit/project-multiple` and `okfit/project-not-at-root`, default `error`, configured in `[lint.okfit]` like the codes of any plugin.

## Publication linting

The `okfit/publications` check (`src/okfit/publications.ts`) runs the `okfit/publication-drift` and `okfit/publication-orphan` lints over concepts of type `Publication`: a memoized bundle-scope check reading `Facts.Bundle` and `Facts.ReferencedConcepts`, requiring `Digest.Digest` and no outside state (a rendered source's body is a concept's own source in the bundle, or a digest that fact holds); it hashes no source while the runner reports `okfit/publication-drift` as `off`. Their keys are `publication_drift` (default `warn`) and `publication_orphan` (default `error`) in `[lint.okfit]`; the old top-level `[lint]` spellings are gone with no alias and draw `config-unknown-key` with a hint to the new table. A Publication whose `x-okfit-renders` entry carries a `body` digest (16-hex) that no longer matches `Publications.bodyDigest` of the rendered source concept reports drift. An orphan is reported for an `x-okfit-surface` that resolves to no bundle concept or to a concept whose type is not `Surface` (the message names the actual type), an `x-okfit-renders[].path` that resolves to nothing and is not a named source, an empty `x-okfit-renders` list, or a malformed one. An absent `x-okfit-surface` is skipped here and left to `required-key-missing`. `Publications.isNamedSource(raw)` says whether a render source has the shape `<name>:<path>`; one that has it is never an orphan.

A source of that shape that is a concept of a loaded bundle drifts like any other. The check compares its stamp with the digest `Facts.ReferencedConcepts` holds under the text the page wrote. The message names the source by that text and says nothing else of the other bundle, which may be private. A page that mixes sources of its own and of other bundles gets one finding. Any other source of that shape is left to the engine's `references` check (`reference-undeclared`, `reference-missing` or `reference-not-mounted`).

`Publications.resolveRef(from, raw)` resolves a reference to a bundle-relative id: a leading `/` starts from the bundle root, anything else from the referencing file's directory; a `#` or `?` suffix is stripped and the value is percent-decoded (a malformed escape is left as written). It returns `""` when the reference climbs above the bundle root. It knowingly differs from core's resolver in three ways, listed in its TSDoc: it does not treat a URL as external (a URL yields no concept and is reported as an orphan), it has no v0.2 root fallback for a bare value, and `/` alone and a climb above the root both yield no concept. The engine runs the checks of a bundle's plugins beside the built-in ones, and counts okfit's own plugin only while the profile is one of its own. So a `profile = "none"` repository that declares its own `Publication` type gets none of them, and a config change that switches the profile drops the publication findings. The engine's `surfaces` check (`surface-unmatched`, in `validate/surfaces.ts`) is separate: it warns when a Surface's glob `resource` matches nothing on disk.

## The README's fence

The README's TOML fence is a test
fixture -- `__test__/SoftwareProject.test.ts` decodes it and deep-equals it
against the `software-project` literal, so the two are kept in lockstep
(`packages/profiles/CLAUDE.md:37`).
