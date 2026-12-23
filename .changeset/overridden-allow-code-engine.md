---
"@okfit/engine": minor
---

## Features

* `resolveBundleSet` reports `config-misplaced-key` on each user-level or system config whose `[profiles] allow_code = true` a config above it overrides. The setting still grants nothing there.
* `ResolvedProjectConfig.allowCodeIgnoredIn` lists those files, each file once and never the config that governs.
* `ResolveProjectConfigInput` takes `systemConfigDir`, so a test can point the system config tier at a directory of its own when it names a config explicitly, as `buildConfigLayer` already allows without one. It is for tests: a front end must not take it from a user.
