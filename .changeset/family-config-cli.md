---
"@okfit/cli": minor
---

## Breaking Changes

* A config that already has a top-level `markdown` or `overrides` key of the wrong shape (`markdown = "x"`) no longer loads, and every command that reads it reports a malformed config. It was an unknown key with a warning. Correct the key or rename it.

## Bug Fixes

* `okfit validate` and `okfit lint` report a `[lint.<namespace>]` table, or a key in one, that sets nothing: a misspelt code, or the table of a profile the bundle does not use. They also report the unknown keys of a config that only mounts bundles and has none of its own. Both were silent.
* The unknown keys of a config with no bundle of its own are a finding of the bundle set, so `validate`, `lint`, `stale`, `sync`, `graph`, `query list` and `context` print them under `project` when they run over the set. `sync` and `stale` count them in their exit code, as `validate` and `lint` do. A command that names one bundle with `--bundle` prints none.
* These are `config-unknown-key` warnings, so new ones can appear for a config that did not change. `[lint] config_unknown_key` sets their level. A project with `config_unknown_key = "error"` can start to fail on a typo that was silent, and `okfit bundles submit` can refuse an edit of a knowledge repository whose config is so set.
