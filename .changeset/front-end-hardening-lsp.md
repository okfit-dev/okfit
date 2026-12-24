---
"@okfit/lsp": minor
---

## Breaking Changes

* `makeRevalidatePublisher` needs a `Scope`. The folder refresh of a full revalidate runs in it, so none is still running when the scope has closed.
* `SessionRegistryShape` has three new members, `refreshFolders`, `refreshStalled` and `allowRetries`, and `warm` takes any number of folders. A registry of your own must add them.

## Features

* `SessionRegistryOptions.onStalled` is called once for a folder whose config files could not be read in time, and `onLateReadEnd` when such a read has ended and `refreshStalled` can try again.

## Bug Fixes

* A config file on a disk that does not answer no longer stops the server. After ten seconds, whatever the number of folders, the server goes on without it: the folder keeps the config it read last and the user is told once. When the slow read ends the folder is read again by itself, up to three times in a row, and served with the documents edited meanwhile. After that it is read again when a document is opened or saved or a file changes.
* The server closes at once while a folder's config is being read, also when other work waits behind that read.
* `shutdown` is answered within ten seconds whatever is still running.
* A slow read of a config no longer replaces what a later change of it gave.
* A workspace folder that is removed and added again at once stays served.
* When two workspace folders share a config file, its diagnostic is up to date again as soon as one of them is added or removed. It could stay on the file until the next save.
