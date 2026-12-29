---
type: Decision
title: Each bundle picks its own profile, and one Project at the bundle root is a per-bundle rule
description: A bundle's profile comes from its own governing config, so a knowledge bundle need not be a software project; "exactly one Project at the bundle root" is a rule of the software-project profile and applies to each bundle that uses it, not once per set.
tags:
  - architecture
  - config
sources:
  - resource: ../../packages/engine/src/validate/runSet.ts
    title: runSet calls run once per bundle with that bundle's own profile and config.
  - resource: ../../packages/engine/src/config/resolve.ts
    title: mergeWithProfile merges the profile a file names.
  - resource: ../../packages/profiles/src/okfit/project.ts
    title: The software-project profile and its Project rule.
  - resource: https://github.com/okfit-dev/okfit/issues/444
    title: The design questions this Decision answers.
generated:
  by: okfit/claude-code
  at: 2026-12-29T00:50:22Z
status: stable
x-okfit-integrity:
  generated:
    body: 9692649ac04d4a9e
  verified:
    by: human:spencer
    at: 2026-12-29T14:03:46Z
    content: 7f4094af0f3103b3
    resources:
      '../../packages/engine/src/validate/runSet.ts': 8b3bb36e4ed11622
      '../../packages/engine/src/config/resolve.ts': dab543050119dd35
      '../../packages/profiles/src/okfit/project.ts': fd41086da204322b
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
---

# Each bundle picks its own profile, and one Project at the bundle root is a per-bundle rule

## Context

A bundle such as `customers` is not a software project. The software-project
profile also carries a rule, [exactly one Project concept, at the bundle
root](one-project-at-root.md), that has no meaning across several bundles in one
run.

## Decision

Each bundle picks its own profile through `[bundle] profile` in its governing
config (see [A bundle's own config governs validation](config-authority.md)),
with `"none"` available. `runSet` runs each bundle with its own profile, lint
table and actors, and a finding names its bundle. An unknown profile name warns
on stderr and the bundle continues with defaults, as in a single-bundle run.

"Exactly one Project at the bundle root" is a rule of the `software-project`
profile, enforced per bundle: a bundle that uses that profile needs one Project
at its own root, and a bundle that uses another profile, or none, is not
checked for it. There is no rule across bundles.

## Alternatives rejected

One profile for the whole set would make a non-software bundle fail rules that
do not describe it. A set-wide "one Project" rule would force every bundle in a
knowledge repository to share one Project concept or to hold none.

## Consequences

A knowledge repository can mix profiles, and a mounted bundle's concepts are
checked against the vocabulary its own profile and config declare, not the
consumer's. `okfit context` for a set with no bundle of its own reports no
profile (see [A missing mount is not mounted, never an
error](missing-mounts.md)).

A profile of a plugin the bundle's config declares is named `"<plugin>/<profile>"`. The bundle can also take types, tags, styles, codes and checks from other plugins it declares; see [a plugin is a module the project declares](declared-plugins.md).
