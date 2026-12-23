---
"@okfit/engine": patch
---

## Bug Fixes

* The limits on imported profile code count by the code module's real path instead of the manifest's, so two profiles that share a module share one count: 64 versions of a module, and 256 modules, in one process
* The refusal of a profile manifest that is not valid TOML gives the position as `InvalidValue at 1:13` instead of `InvalidValue at line 1, column 13`
* A profile package whose `package.json` is not valid JSON, or not valid UTF-8, is refused with that reason. A file that was not valid UTF-8 was read before, with the bad bytes replaced
