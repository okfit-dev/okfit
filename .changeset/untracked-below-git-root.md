---
"@okfit/engine": patch
---

## Bug Fixes

* In a project that is a directory of its git repository, an untracked `README.md`, `CLAUDE.md` or `AGENTS.md` that names a private bundle's concept is now reported. The untracked files were looked up from the repository's root, so none of them was found below it.
