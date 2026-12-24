---
"@okfit/engine": minor
---

## Breaking Changes

* The published declarations no longer offer the writers of the profile-code grants: `recordGrant`, `removeGrant`, `pruneGrants`, `removeAllGrants`, `planTrust` and `applyTrust`. They check nothing about who asks, and only the user grants profile code. Send the user to `okfit trust` and `okfit untrust` instead; `readGrants` and `profileGrantsLayer` still read the grants.
* Every other `@internal` member is out of the published declarations too, such as `ProfileResolverShape.resolveExternal`. Get a resolver from `ProfileResolver.layer`.

## Bug Fixes

* A profile package that pnpm's global virtual store holds is refused with that cause and the setting that turns the store off, `virtualStoreType: project` in `pnpm-workspace.yaml`. The message used to say only that the package resolves outside the repository.
