---
type: Glossary
title: Document shape
description: The sections a concept body of one type holds, declared in config; not the shape of its frontmatter and not a template.
tags:
  - docs
sources:
  - resource: ../../packages/core/src/Shape.ts
    title: The declaration and the comparison.
status: draft
generated:
  by: okfit/claude-code
  at: 2026-12-23T21:03:12Z
x-okfit-integrity:
  generated:
    body: cd9d23338c664445
---

# Document shape

A **document shape** is the structure the bodies of one concept type hold: which
sections there are, which are required, the order they come in and what each must
contain. A type declares it as `[types.<Name>.shape]`, in a config or in a
profile's manifest, and core's `shape` check reports a body that departs from it
([the keys](../interfaces/okfit-config-schema.md#typesnameshape)).

A shape is made of a few parts, each with its own word here. A **section** is a
heading at depth 2 with all that follows it, subsections included, up to the next
one. Its **id** is the name the config gives it (`alternatives-rejected`), which
stays the same when the heading text changes. An **alias** is another heading text
that counts as the section. The **lead** is the text under the title, before the
first section.

"Shape" is used loosely for data too, such as the shape of a JSON envelope or of a
value in the frontmatter. A document shape says nothing about frontmatter: a
type's `required` keys and `fields` do that. It is not a template either. A
[scaffold](../interfaces/cli-commands.md#okfit-new) is what a new concept is made
from, once; a shape is what every concept of the type is held to, and a scaffold
with no body of its own takes its headings from it. Which types carry a shape in
the default profile, and why, is in [the software-project profile ships ten
document shapes](../decisions/profile-shapes.md).
