---
"@okfit/cli": minor
---

## Features

* `sparse` in `[checkouts.<name>]`, and `--sparse` of `okfit bundles add`, list the files and directories of a mounted repository to check out. Its okfit config always comes along:

  ```toml
  [checkouts.shared]
  repo = "acme/shared"
  kind = "submodule"
  path = "okf"
  sparse = ["tooling", "website"]
  ```

* `okfit bundles add` and `okfit bundles mount` get a new submodule with one commit of history.
* `okfit bundles mount` moves a clean submodule forward to the commit that the project records, for example after a pull.

## Bug Fixes

* A knowledge repository can keep its config in `.config/okfit.toml` or `.okfit.toml`. It needs a `[bundle_set]` and a `[contribute]` table there and no `[bundle]`. Before, only a root `okfit.toml` gave a mounted repository its bundles.
* `bundles = [...]` no longer hides the bundles of a repository that keeps them in a subfolder. It chooses bundles, and `sparse` chooses files.
* `okfit bundles mount` works in a second worktree of a project whose main checkout has the submodule.
* `okfit bundles submit` works from a fresh clone whose submodule is behind the followed branch. It was refused because of a commit that nobody had made.
* `okfit sync --staged` works in a pre-commit hook of a project that mounts a submodule. It failed with an error about the git config of the mounted repository.
