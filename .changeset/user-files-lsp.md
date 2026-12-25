---
"@okfit/lsp": minor
---

## Features

* The language server asks the client to watch the user and system config files (`config.toml` in the user's config directories and below `/etc/okfit`). A `[profiles] allow_code = false` written there holds profile code at once, with no restart

## Bug Fixes

* A profile whose files change without a pause is read again after two seconds. It was not read until the changes stopped
* An event for the grants file counts when the client reports it by the real path of a linked directory
