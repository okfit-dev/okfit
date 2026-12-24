---
"@okfit/core": patch
---

## Bug Fixes

* Front matter with misplaced YAML, such as a first line indented further than the lines after it, is reported as `frontmatter-unparseable`. The indented line was dropped without a word before, so an indented `type` was reported as missing
