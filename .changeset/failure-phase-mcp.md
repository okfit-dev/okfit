---
"@okfit/mcp": patch
---

## Bug Fixes

* `validate_bundle` refuses an unreadable local config file as the project's own error, with `describe_vocabulary` as the suggested tool
* `validate_bundle` says which phase failed when a file cannot be read, such as `reading the local config file failed`
