---
"@okfit/lsp": patch
---

## Bug Fixes

* A bundle that one workspace folder mounts read-only stays read-only when the config of that folder stops loading, until it loads again or the folder is closed. The reason names the folder
* A bundle that one workspace folder mounts read-only stays read-only when the bundle's own config is broken
* A mounted bundle whose own config cannot be read is read-only until that config loads, also when another workspace folder has it as its own. The reason says that the config could not be read
* A bundle that one workspace folder mounts read-only stays read-only when it lies inside or around a bundle of another folder. The edit commands refuse its files and their code actions are disabled
* `okfit/bundles` and `okfit/concepts` show a bundle that lies inside a read-only one as read-only, as the edit commands treat it
* A link to a file of a read-only bundle is read-only too, wherever the link is
* Two workspace folders that spell one bundle in another letter case, on a disk that finds a name in any, now share its read-only access
* The text of a mounted bundle is still shown as another repository's while the config of the folder that mounts it does not load
* A config change that makes a bundle read-only applies as soon as the config is read. A command that is already running is refused, and sends no edit
