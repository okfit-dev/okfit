---
type: Decision
title: The software-project profile ships ten document shapes with their lints off
description: Why ten of the software-project profile's twenty types carry a document shape, what makes a section required in one, and why the six shape lints stay off until a project turns them on.
status: stable
tags:
  - architecture
  - docs
sources:
  - resource: ../../packages/profiles/src/software-project/manifest.ts
    title: The ten shapes and the six keys set off.
  - resource: ../../packages/profiles/__test__/SoftwareProject.shapes.test.ts
    title: What each shape requires, and what the shapes report over this repository's own headings.
generated:
  by: okfit/claude-code
  at: 2026-12-22T20:04:20Z
x-okfit-integrity:
  generated:
    body: c0dfa0c6f572bcd6
  verified:
    by: human:spencer
    at: 2026-12-23T07:54:14Z
    content: 0cbd8655a90d700b
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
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

**The six codes the `shape` check emits are `off` in the profile,** so a bundle reports what it reported before. A
project opts in per code, in `[lint]` or for some files in an override, and may relax a section or switch one type's
shape off. The profile does not set `shape_section_words`: the check behind it is planned and never runs, and a
setting for it would say something about a finding nobody has seen.

## Alternatives rejected

- **Core's default severities.** Every bundle on the default profile would gain warnings from an upgrade it did not ask
  to change its rules.
- **A shape for all twenty types, drafted from their guidance.** Eight types have no concept here, so nothing would show
  whether the shape fits one.
- **Alternatives optional in a Decision, since three of the 82 here leave the section out.** The rejected alternatives are half of
  what the type is for, and a reader looks for them under that heading.
- **"Cost" as an alias of Consequences.** One Decision has both sections, so they are not two names for one thing.

## Consequences

- With the codes on, this repository's bundle draws five `shape-section-missing` warnings, all on Decisions: two
  without Consequences and three without Alternatives rejected. The Decisions are left as they are, and a test pins the
  five over a copy of the bundle's headings.
- A project that declares a shape of its own under this profile sees no finding until it also turns a code on: the
  profile's `off` covers the project's shapes too.
- The profile's own output is in shape, held by a test: the `project.md` that `okfit init` writes and every Surface of
  the docs presets.
