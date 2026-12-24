---
type: Convention
title: Every paragraph and list item is one source line
description: In okf/ pages, a paragraph or a list item is written on one source line and never hard-wrapped. A page wrapped before the rule is unwrapped only when it is edited anyway, because rewrapping a verified page makes it read as changed.
status: stable
tags:
  - docs
sources:
  - resource: ../surfaces/readme-root.md
    title: The same rule for the published pages.
generated:
  by: okfit/claude-code
  at: 2026-12-24T03:56:07Z
x-okfit-integrity:
  generated:
    body: 893a3992e6683436
  verified:
    by: human:spencer
    at: 2026-12-24T16:11:06Z
    content: 4df01bee59248163
verified:
  - by: human:spencer
    at: 2026-12-24T02:23:13Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
---

# Every paragraph and list item is one source line

## Rule

- Write each paragraph and each list item of an `okf/` page on one source line, however long it is. Do not hard-wrap prose at a column.
- Leave the line-length rule, `markdown/line-length` (MD013), off.
- Unwrap an older page only when you edit it anyway. Do not rewrap pages in bulk.
- Code blocks, tables and frontmatter keep their own line breaks, and so does a line break the reader is meant to see.

The [root README](../surfaces/readme-root.md), the [package READMEs](../surfaces/readme-packages.md) and the [contributor guides](../surfaces/contributor-guides.md) already follow the same rule.

## Why

Agents read and write most of these pages. The maintainer finds long lines more useful there than line breaks: a sentence that is not broken can be searched for, quoted and replaced as one piece, and its words can be counted without joining lines first.

Many pages were wrapped before this rule. Rewrapping a page changes its body, so a verified page would read as changed since a human verified it, and doing all of them at once would mean verifying all of them again.

`hard_wrapped_paragraph` in `[lint]` checks this rule and `okfit lint --fix` joins the lines. This repository leaves the key off, because the pages wrapped before the rule would all be reported. Look at one page with it on when you edit that page.
