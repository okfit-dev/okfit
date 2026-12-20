---
"@okfit/core": patch
---

## Dependencies

`@okfit/core` now peers `@effected/files`, from which it takes only `OpenFile.truePath`, the real path of an open file (the confined open itself is core's own). Install it next to the other `@effected/*` peers.

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/files | peerDependency | added | — | ^0.15.0 |
