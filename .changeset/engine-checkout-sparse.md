---
"@okfit/engine": minor
---

## Breaking Changes

* `MountSpec.sparse` names the exact files and directories to check out. Before, it named directories, and the files at the root of the repository came along with them.
* `MountSkipReason` no longer has `ignored-files`, because a change of the selection no longer deletes ignored files.

## Features

* `CheckoutEntry` and `CheckoutDeclaration` have `sparse`, the files and directories to check out.
* A submodule is added with one commit of history, and `.gitmodules` records `shallow = true` for it. okfit fetches the rest only when it is needed to compare the checkout with the remote.
* Mounting a clean submodule moves it forward to a newer commit that the project records, for example after a pull. Local work is never moved.

## Bug Fixes

* A knowledge repository can keep its config in `.config/okfit.toml` or `.okfit.toml`. It needs a `[bundle_set]` and a `[contribute]` table there and no `[bundle]`. Before, only a root `okfit.toml` gave a mounted repository its bundles.
* `bundles = [...]` no longer hides the bundles of a repository that keeps them in a subfolder. It chooses bundles, and `sparse` chooses files.
* A submodule can be mounted in a second worktree of a project whose main checkout has it.
* `submitCheckouts` and `settleCheckouts` work in a submodule with one commit of history that is behind the followed branch. The submit was refused because of a commit that nobody had made.
* From a git hook of the project, okfit reads a mounted repository with its own config and index, and `sync --staged` stages there and not in the commit under way.
