---
"@okfit/profiles": minor
---

## Breaking Changes

The lints of `@okfit/profiles` run as checks that `@okfit/engine` runs, and their functions are removed.

* `Provenance.lint` and its `skipGitTier` option are removed. `okfit validate --skip-provenance` still skips the git tier, as the engine's `edit` tier.
* `Trust.lint` is removed. `Trust.signals` and `Trust.evaluate` stay.
* `Publications.lint` is removed.

**Migration:** run the engine (`@okfit/engine`'s `run`, or an engine built with `makeEngine`) over the bundle. Its report carries `generated-at-drift`, `verified-drift`, `publication-drift` and `publication-orphan` findings at the severities `[lint]` sets.

## Features

* `Provenance.bodyCheck` is the recorded-digest tier of `generated-at-drift` as a check: memoized, one document at a time, needing `Digest` and no git.
* `Provenance.gitCheck` is the git-history tier as a check: memoized, one document at a time, declaring `requires: ["git"]`, so it reads the engine's `GitFacts` and runs on a full event, never on a keystroke.
* `Trust.check` reports `verified-drift` as a check under every profile. `Publications.check` reports `publication-drift` and `publication-orphan` for the software-project profile.

## Bug Fixes

* Outside a git repository, tier-1 (recorded-digest) `generated-at-drift` findings are now reported. Before, the lint returned nothing at the first concept that needed git and dropped the tier-1 findings it had already collected.
