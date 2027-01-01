---
"@okfit/mcp": minor
---

## Breaking Changes

* `describe_vocabulary` answers in brief. `types` lists each type's name, description, required keys, `require_verified` and `origin`. `types: ["Decision"]` adds `type_details`, the full entry of each type it names. `codes`, `checks`, `docs_presets` and `markdown_rules` are in the answer only when `include` names them.

## Bug Fixes

* `describe_vocabulary` no longer returns more than Claude Code accepts. On the `software-project` profile the answer was about 105,000 characters, so Claude Code saved it to a file and an agent wrote its page without reading it.
