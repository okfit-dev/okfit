---
"@okfit/core": patch
---

## Refactoring

* `Bundle` reads the position of a frontmatter parse failure from `FrontmatterDecodeError.diagnostics`, added in `@effected/markdown` 0.42. The diagnostics and their messages are unchanged.
