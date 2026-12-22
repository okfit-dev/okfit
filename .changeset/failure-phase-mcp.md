---
"@okfit/mcp": patch
---

## Bug Fixes

* `validate_bundle` says which phase failed when a config file cannot be read, such as `reading the local config file failed`, and names the file
* A project config that cannot be read is refused as the project's own error again, with `describe_vocabulary` as the suggested tool
