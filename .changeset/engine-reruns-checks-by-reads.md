---
"@okfit/engine": minor
---

## Breaking Changes

Every lint now runs as a check, and the coarse validate step is gone. `okfit validate`, `okfit lint`, the MCP server and the language server report the same findings in the same order as before, with one change noted below.

* `lintResources`, `lintSurfaces`, `lintUntrackedResources` and `lintReferences` are removed. The lints are the engine's `resources`, `surfaces`, `untracked` and `references` checks.
* `EngineOptions.untracked` is replaced by `disabledChecks`, a set of check ids that are `unavailable` for the engine: not run and reporting nothing. The language server passes `untracked` and `config-local-tracked`. `untracked: false` becomes those two ids, and `untracked: true` becomes no option.
* `RunOptions.bundle`, `skipProvenance`, `skipUntracked` and `moved` are removed, and so are the skip flags of `SetRunOptions`. `RunOptions` and `SetRunOptions` take `tier` (`full` by default; `edit` is what `--skip-provenance` asks for: no git command runs). `skipUntracked` becomes a `disabledChecks` set holding `untracked`.
* `untracked` no longer judges a file behind a named reference. `okfit validate` never judged one, because it passed no reference context, so no report changes.

**Migration:** pass `tier: "edit"` where you passed `skipProvenance: true`, and `disabledChecks: new Set(["untracked"])` where you passed `skipUntracked: true`. A caller that loaded a bundle itself and passed it as `RunOptions.bundle` lets the engine read the bundle.

## Features

### Check status

`describeChecks` lists the checks a profile runs with each one's id, source, scope, codes, kind, severity, `requires` and status (`implemented`, `planned`, `unavailable`, `disabled-by-config` or `disabled-by-front-end`), and `describeConfigStates` lists each config file as `committed` or `rejected` with its reason. `ContextEnvelope` gains `checks` and `config_states`, which `contextEnvelope` takes as optional inputs. `Engine.checkStatus(root)` adds the age and reason of each check's last run. The types `CheckStatusEntry`, `CheckLastRun`, `ConfigSourceState` and `DescribeChecksInput` are exported, and so are `EngineServices` (what `run` and `runSet` need) and `BundleInputs.name`.

### Edits reparse one file

The engine now keeps each bundle's documents as sources and facts: one source per file's text and one for the walk. An edit reparses only the edited file, and the bundle is assembled from the parsed files instead of being loaded again.

### Checks rerun by what they read

A check runner reruns a check only when what it read changed. A memoized check runs again when the revision of a fact it read moved, or the severity of one of its codes. A reparse that gives an equal link graph does not rerun `broken-links`, and a config edit reruns only the checks that read the part of the config it touched. The clock is a fact: a keystroke does not rerun `stale` or `generated-at-future`, and the next full event does.

### Git and disk state is served per revision

A check that declares `requires: ["git"]` or `["disk"]` is given the engine's `GitFacts` or `DiskFacts`, kept per work-tree revision, so the checks that read git or the disk share one answer per event. The revision is read lazily, so an `edit` event (a keystroke) and a bundle no check asks git about spawn no git command. The revision stamps the git index file by its mtime, size and inode, which is a heuristic: an index change that keeps all three is not seen until a refresh request.

### Refresh requests

* A check that requires git or disk never runs on an `edit` event and keeps its last result through it.
* `EngineEvent.refresh` runs every opaque check, and every check that requires git or disk, again for that one event, against fresh git and disk answers.

### A failed check is one diagnostic

A check whose run fails, by a typed failure or a defect, is stored as one diagnostic that names the check. It uses the first of the check's codes that is not `off`, at that code's configured severity, and the other checks still report. A diagnostic whose code the check did not declare is dropped and replaced by the same kind of failure.

### Telemetry

Each check run is a `Check.run` span carrying the check's id, scope and whether a refresh asked for it. It carries no project paths. The `Validate.run` span now ends after the bundle's checks have run, so it may end after `Engine.bundleStep`, and its `okfit.diagnostics.count` counts the diagnostics the bundle reports, check findings included.

## Bug Fixes

* A git failure in the provenance check no longer fails the bundle. It is reported as a `generated-at-drift` finding under that code's configured severity, in `okfit validate`, the language server and the MCP server. A refusal of the repository's git config is still a trust refusal that fails the call.
* Outside a git repository, tier-1 `generated-at-drift` findings are now reported. See the `@okfit/profiles` entry.
