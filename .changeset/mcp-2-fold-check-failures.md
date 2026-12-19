---
"@okfit/mcp": patch
---

## Bug Fixes

* `validate_bundle` reports a check that failed the same way for many documents once, on the first, with `(and N more documents)`.
* The `diagnostics` array of `validate_bundle` is shorter for such a failure: the folded entry's `message` ends `(and N more documents)`, and the summary counts follow the folded list.
* The `describe_vocabulary` description says what `checks` (each check's severity and status, never when it last ran) and `config_states` (each config file: committed, or rejected with its reason) hold.
