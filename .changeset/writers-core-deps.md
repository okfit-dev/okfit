---
"@okfit/core": patch
---

## Dependencies

`@okfit/core` now peers `@effected/files`, which provides the confined open and the open file's real path. Install it next to the other `@effected/*` peers.

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/files | peerDependency | added | — | ^0.14.0 |
