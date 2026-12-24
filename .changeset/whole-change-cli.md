---
"@okfit/cli": minor
---

## Breaking Changes

* `okfit bundles submit` refuses to update a marked pull request, as `change-incomplete` with exit `64`, when the checkout lacks a part of what the pull request changes. It lists the files and prints a command to put them back and one to let them go.

## Features

* `okfit bundles settle <checkout> --restore <topic>` puts back what the pull request changes and the files lack. It keeps every edit already there.
* `okfit bundles submit --confirm-removed` lets the listed changes leave the pull request. The outcome names every such file, as `removed` in JSON.
* `okfit bundles settle` finishes a checkout move an earlier run was stopped in, and lists the files whose edits it put back, as `put_back` in JSON.
