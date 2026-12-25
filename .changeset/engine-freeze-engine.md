---
"@okfit/engine": minor
---

## Breaking Changes

* The published declarations no longer offer the writers of the profile-code grants: `recordGrant`, `removeGrant`, `pruneGrants`, `removeAllGrants`, `planTrust` and `applyTrust`. They check nothing about who asks, and only the user grants profile code. Send the user to `okfit trust` and `okfit untrust` instead; `readGrants` and `profileGrantsLayer` still read the grants.
* Every other `@internal` member is out of the published declarations too, such as `ProfileResolverShape.resolveExternal`. Get a resolver from `ProfileResolver.layer`.
* `EngineChange` no longer has `BundlePinned` and `BundleUnpinned`. Dispatch `FolderAdded` and `FolderRemoved` with the project folder instead, or call `run` for one bundle whose config you hold in memory.
* `EngineEvent.references` is gone. The engine builds the reference contexts of a folder's bundles from their config; to pass your own, call `run` with `references`.
* The `BundleInputs` type is no longer exported. `RunOptions` takes the same inputs.
* `EngineBundle.entry` is a `BundleEntry`, not an `Option`: every bundle the engine knows comes from a folder. Read it directly.

## Bug Fixes

* A profile package that pnpm's global virtual store holds is refused with that cause and the setting that turns the store off, `virtualStoreType: project` in `pnpm-workspace.yaml`. The message used to say only that the package resolves outside the repository.
