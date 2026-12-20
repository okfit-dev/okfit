---
"@okfit/engine": patch
---

## Refactoring

* The engine's derived values are now held by `@effected/facts`, the kit's memoized derivation graph, in place of the engine's own copy. No report, exit code or exported name changes.
* When the engine hits an internal failure of a derived value, the defect's message now names the value: it read `FactFailure`, and it reads `the fact "<name>[<key>]" failed`.
* A check's failure line that quotes such a message shows the bundle's root as `<bundle>`, and the scrub every failure text goes through (`describeFailure`, the mount, settle and submit messages) turns a control character other than a line break or a tab into a space.
