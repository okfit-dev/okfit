---
"@okfit/mcp": patch
---

## Bug Fixes

* `list_concepts` refuses a `type` or `tags` request that two declared names clean to, instead of silently using the first. The refusal shows every character the cleaning removes (a tab, a line break and a direction mark included) as a `<U+XXXX>` marker, lists up to five names and counts the rest, and says whose config declares them. A declared name that is exactly the request still wins.
* The refusal for a type or tag that no config declares names the mounted bundle's config when the bundle is a mounted one.
* A concept's `type` and `tags` in summaries and in `get_concept` lose line breaks, control characters, bidi controls and TAG characters, so an agent can pass back what it read. A tag that two written tags clean to, or that is written twice, is listed once.
