---
"@okfit/lsp": minor
---

## Breaking Changes

* `makeRevalidatePublisher` needs a `Scope`. The folder refresh of a full revalidate runs in it, so none is still running when the scope has closed.

## Features

* `SessionRegistryOptions.onStalled` is called once for a folder whose config files could not be read in time.

## Bug Fixes

* A config file on a disk that does not answer no longer stops the server. After ten seconds the folder goes on with the config it read last, the other folders are served, and the user is told once. The next open, save or config change reads the file again.
* `shutdown` is answered within ten seconds whatever is still running.
* A slow read of a config no longer replaces what a later change of it gave.
* A workspace folder that is removed and added again at once stays served.
* When two workspace folders share a config file, its diagnostic is up to date again as soon as one of them is added or removed. It could stay on the file until the next save.
