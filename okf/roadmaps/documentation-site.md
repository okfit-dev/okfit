---
type: Roadmap
title: A documentation site at okfit.dev
description: The in-repo documentation site was removed on 2026-12-19; a new site is to be built from scratch in the separate repository okfit-dev/website, and nothing in this repository builds or deploys it.
status: draft
x-okfit-gate: "okfit.dev is served by a documentation site built in the okfit-dev/website repository."
stale_after: 2026-12-28T00:00:00Z
tags:
  - docs
  - dx
sources:
  - id: owner-website-restart
    resource: conversation with the repository owner
    author: human:spencer
    last_modified: 2026-12-19T00:00:00Z
generated:
  by: okfit/claude-code
  at: 2026-12-19T22:35:43Z
x-okfit-integrity:
  generated:
    body: a5bb0a8fa39b6f71
---

# A documentation site at okfit.dev

## Gate

The roadmap closes when `https://okfit.dev` is served by a documentation site
built in the separate repository `okfit-dev/website`. The in-repo RSPress site
(`website/`) was removed on 2026-12-19, because much had changed since it was
planned; the new site is built from scratch rather than ported[^owner-website-restart].

## State

Nothing in this repository builds, previews or deploys a documentation site.
Package READMEs and the `docs/` contributor guides remain the documentation
surfaces here. The new repository's plan is its own.

[^owner-website-restart]: conversation with the repository owner
