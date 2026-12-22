---
"@okfit/cli": patch
---

## Bug Fixes

* `okfit lint --bundle <name>` and `okfit validate --bundle <name>` give the same answer beside a bundle that cannot be read: both load the named bundle and the ones its references point into, and nothing else
* With `--bundle` and targets, both load another bundle only to say which one holds a target the named bundle does not, and pass over one that cannot be read
* `okfit lint` reads each bundle once
* `okfit graph` lists a repeated link between two bundles once
* `okfit query list` accepts `--type` and `--tag` names declared by different bundles of the run
