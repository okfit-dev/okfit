---
type: Glossary
title: Repository scope
description: The Markdown files outside every bundle that a project's config asks okfit to lint; nothing is in it unless [markdown] files says so.
status: stable
tags:
  - config
  - docs
sources:
  - resource: ../../packages/engine/src/repository/files.ts
    title: Which files are in it.
generated:
  by: okfit/claude-code
  at: 2026-12-24T03:56:07Z
x-okfit-integrity:
  generated:
    body: 099376bd418ec40a
  verified:
    by: human:spencer
    at: 2026-12-24T16:11:06Z
    content: 579d2eab4e28b5d4
verified:
  - by: human:spencer
    at: 2026-12-24T02:23:18Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
---

# Repository scope

The **repository scope** is the set of Markdown files that lie in a project, outside every bundle and every declared
checkout, and that the project's own `[markdown] files` globs select (less `exclude`). A README and the pages under `docs/`
are the usual ones. It is empty until the config names it.

The word "repository" is narrower here than elsewhere: the scope is bounded by the project root, which can be a directory of a
larger git repository. A file in it is not a concept and belongs to no bundle, so it is not part of the
[bundle set](bundle-set.md) and only the `markdown/*` rules and `hard-wrapped-paragraph` judge it. In a config its kind is `file`; `bundle-file` is
something else, a file *in* a bundle that is no concept, index or log. The choice is recorded in
[Markdown outside the bundles is linted only where the project's config asks](../decisions/repository-scope.md).
