---
"@okfit/engine": minor
---

## Features

* `securityStatus` says what okfit checks in a project and what it does not, as a `SecurityStatus`: whether its bundles are checked for secrets and by which config, whether profile code may run and what decided it, whether `OKFIT_HOOKS` turns the agent plugin's hooks off, and whether there is a local config file and git tracks it. For each bundle it gives its access, its trust, whether a run would check it for secrets and why not, whether its own Betterleaks config runs, and which text of it reaches an agent unfiltered. It loads no bundle and scans nothing.
* `ContextEnvelope` has an optional `security`, and `contextEnvelope` takes it.
* `openSecrets` asks about several bundles with one set of scanners, and `PluginHooks` is where a front end says whether `OKFIT_HOOKS` turned the hooks off.
