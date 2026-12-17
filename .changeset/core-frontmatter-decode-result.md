---
"@okfit/core": patch
---

## Refactoring

* Frontmatter decoding in `Bundle` now goes through the kit's synchronous `YamlFrontmatter.decodeResult` instead of calling the YAML engine directly. The diagnostics and their messages are unchanged.
