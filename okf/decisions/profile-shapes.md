---
type: Decision
title: The software-project profile ships ten document shapes with their lints off
description: Why ten of the software-project profile's twenty types carry a document shape, what makes a section required in one, and why the six shape lints stay off until a project turns them on.
status: stable
tags:
  - architecture
  - docs
sources:
  - resource: ../../packages/profiles/src/okfit/plugin.ts
    title: The ten shapes and the six keys set off.
  - resource: ../../packages/profiles/__test__/SoftwareProject.shapes.test.ts
    title: What each shape requires, and what the shapes report over this repository's own headings.
  - resource: ../../.config/okfit.toml
    title: The six codes turned on for this repository's own bundle.
generated:
  by: okfit/claude-code
  at: 2026-12-24T17:46:59Z
x-okfit-integrity:
  generated:
    body: de4908660f09bb0e
  verified:
    by: human:spencer
    at: 2026-12-29T14:03:46Z
    content: 8a5fb62a9ac9ccb3
    resources:
      '../../packages/profiles/src/okfit/plugin.ts': a59168aa962e31c7
      '../../packages/profiles/__test__/SoftwareProject.shapes.test.ts': c0729114593b9ffa
      '../../.config/okfit.toml': dd3b40e89ffff4c7
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-23T22:36:54Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
---

# The software-project profile ships ten document shapes with their lints off

## Context

Core can check a concept's body against a [shape](../interfaces/okfit-config-schema.md#typesnameshape) its type
declares: which sections it holds, in what order, and what each must contain. Core declares no shape, because what a
body should hold is an opinion. The `software-project` profile is where such opinions live, but it is also the default
profile, so a finding it adds appears in every bundle that names no other.

## Decision

**Ten types carry a shape:** Project, Module, Decision, Convention, Runbook, Glossary, Limitation, Roadmap, Surface and
Publication. They are the types this repository has concepts of, less two: the Interfaces share no heading, since each
is laid out by the contract it documents, and one Reference shows no pattern.

**A shape states what the real bodies hold.** A section is required when all, or all but a few, of a type's concepts
have it. It is optional when good concepts leave it out (a Module's Layout, a Convention's Why) or when a project may
have nothing to put there: a Convention stated nowhere else has no Where stated, and a project's only Surface has no
Other surfaces. A Glossary concept needs only text under its title. An alias is a heading authors have really used for
the section, here or in another bundle on this profile, such as "Rejected" for "Alternatives rejected". Sections a
shape does not name are always allowed.

**A shape is about depth-2 headings, and it is forgiving about them.** A heading counts by its slug, so letter case and
punctuation do not matter; the order is relative, so other sections may stand between the declared ones; and a
section's subsections count as its content. A draft is checked like any other concept, because a shape helps most
while the body is being written.

**A new concept starts in shape.** The body `okfit new` derives for a type is the title and the heading of each section
the type's shape requires, in order, each left empty. A body the scaffold declares wins, so `okfit init` writes what it
wrote before.

**The six codes the `shape` check emits are `off` in the profile,** so a bundle reports what it reported before. A
project opts in per code, in `[lint]` or for some files in an override, and may relax a section or switch one type's
shape off. The profile does not set `shape_section_words`: none of its
shapes declares a `min_words`, so the code can only report what a project's own shape asked for.

## Alternatives rejected

- **Core's default severities.** Every bundle on the default profile would gain warnings from an upgrade it did not ask
  to change its rules.
- **A shape for all twenty types, drafted from their guidance.** Eight types have no concept here, so nothing would show
  whether the shape fits one.
- **Alternatives optional in a Decision, since three of the 82 here leave the section out.** The rejected alternatives are half of
  what the type is for, and a reader looks for them under that heading.
- **Placeholder text in a new concept's sections.** It would satisfy the check while saying nothing; an empty section is
  reported until somebody writes it.
- **The optional sections in a new concept too.** An empty optional section is reported like any other, so the author
  would have to delete what nobody asked for.
- **"Cost" as an alias of Consequences.** One Decision has both sections, so they are not two names for one thing.

## Consequences

- This repository turns the six codes on at `warn` in `.config/okfit.toml`, so its own bundle is where a shape that no
  longer fits shows first. A warning does not fail the bundle's check. The findings
  left are all missing sections, on five Decisions: two have no Consequences and three no Alternatives rejected. They are
  left as they are, since an edit voids their verification, and a test pins the five over a copy of the bundle's headings.
- A new concept that `okfit new` makes under these codes draws one `shape-section-content` warning for each section
  still to be written.
- A project that declares a shape of its own under this profile sees no finding until it also turns a code on: the
  profile's `off` covers the project's shapes too.
- The profile's own output is in shape, held by a test: the `project.md` that `okfit init` writes and every Surface of
  the docs presets.
