---
"@okfit/engine": minor
---

## Breaking Changes

Every file `@okfit/engine` reads or writes under a bundle is now confined to the bundle root, so a symbolic link cannot lead a read or a write outside it. A file okfit refuses because of a link is a skip with a reason, and is never written through the link. That adds members to several unions and changes one return type, so TypeScript code that matches on them can stop compiling.

### New members of the skip and refusal reasons

* `SkipReason`, and the `skipped[].reason` of the `sync` JSON output, gain `"symlinked"`: the file is, or sits under, a link that stays inside the bundle (an alias of another file). A link that leaves the bundle or dangles stays `"symlink-escape"`.
* `VerifyBatchSkipReason`, and the `skipped[].reason` of `VerifyBatchEnvelope`, gain `"symlinked"` and `"symlink-escape"`, as sync's skips do: `symlinked` for a file that is, or sits under, a link that stays inside the bundle, `symlink-escape` for one that leaves it or cannot be resolved. A verify batch never lists a link out of the bundle (the loader drops it), so `symlink-escape` there means a link swapped in after the plan.
* `VerifyConceptNotFoundError.reason` gains `"symlinked"` and `"symlink-escape"` (exit 3). A single id, an id list or a revoke that names a link out of the bundle now gets `symlink-escape`, where it got `not-a-concept`; its message does not send the person to a file the link points to, because there is none inside the bundle.
* `PublicationNotFoundError.reason` gains `"symlinked"` and `"symlink-escape"`, and both exit 3 where every other reason of this error stays 64: a Publication that is refused because of a link is a file that exists, the same exit as verify gives for a link.
* `runRevokeIds`' `skipped` entries can carry `"symlinked"` or `"symlink-escape"`.
* `MoveError.reason` gains `"symlinked"` (a file the move would write is, or sits under, a link; refused at plan time, dry runs included), `"write-refused"` (a link appeared after the plan; nothing was moved) and `"aliased"` (a file in the bundle is a link to the file being moved, so the move would leave it pointing at nothing; refused at plan time, dry runs included, with the aliases listed one per line). `MoveError.list` is a new static helper that turns a list of paths into the one-item-per-line `detail` those reasons use.
* The error union of `stampPublication` gains `SyncPlanStaleError`: the Publication changed between the load and the write, nothing was written, and the edit stands.

**Migration:** add the new members to an exhaustive `switch`, a `Record<SkipReason, ...>` or a `Match` on these types. Handle `"symlinked"` as a file that was not read or written because it is an alias of another file in the bundle: the person should sync, verify or move the file the link points to instead. Handle `"symlink-escape"` as a link out of the bundle: there is no file to name instead. Handle `"aliased"` as a refusal to move a file that other files link to. Match on the `PublicationNotFoundError` exit code through its `reason`, which now decides between 3 and 64. Handle `SyncPlanStaleError` from `stampPublication` by running the stamp again.

### `runRevokeIds` returns `{ revoked, skipped }`

`runRevokeIds` used to return an array of results. A link that appears after the plan used to abort the call after the first file had been written, without saying which. It now leaves that file alone, names it in `skipped`, and writes the rest.

```ts
// before
const results = yield* runRevokeIds(options);
// after
const { revoked, skipped } = yield* runRevokeIds(options);
```

**Migration:** read `revoked` where you read the array. Report `skipped`, whose entries are `{ id, reason }` with `reason` `"symlinked"` or `"symlink-escape"`.

## Features

### Writes never go through a link

* `sync` (concepts, index, log), `sync --publication`, `verify` and `verify --revoke`, and `mv` write through a confined, atomic write. A file that is, or sits under, a link is a skip with a reason (`symlinked` or `symlink-escape`), including a link that appears after the plan was made.
* `applySyncPlan` moves a refused write out of `written` into `skipped` under its reason. `--staged` no longer stages a file whose write was refused.
* In a verify batch or an id list, a file that became a link after the plan is a skip and the rest are written. It is not a failure that stops the run half way.
* `mv` reads the files it rewrites confined, refuses a source or a file with a link to it that is an alias, and checks the destination directory, and every directory above it, for a link before it creates any directory, then again after creating them and just before the rename. It refuses to move a file that an in-bundle link names (`aliased`). It also refuses a reserved name (`index.md`, `log.md`) in any letter case, as a destination file or as a directory of the destination.

### `okfit context` can return the index text

`ContextRunOptions.withIndexText` makes `runContext` read the bundle's root `index.md` once, confined to the bundle. `ContextResult` gains `indexText` (the first 2,000,000 bytes as UTF-8), `indexBytes` (the file's real size) and `indexUnreadable` (the index exists but could not be read). `ContextEnvelope` gains the optional `index_text`, `index_bytes` and `index_unreadable` keys, omitted when absent. An index that is a link out of the bundle is reported as absent, and one that cannot be read as unreadable, never as missing.

## Bug Fixes

* `mergeLog` keeps what an author wrote in `log.md` that is not a dated day: the title and any text under it, and every `##` section whose heading is not a date, which stays as written right after the dated group above it. It used to drop those sections when sync rewrote the file.
* A write or a confined read that a link refuses says whether the link leads inside the bundle (`symlinked`) or out of it (`symlink-escape`) from the refusal itself, so a link loop on such a file is a `symlink-escape` skip rather than a failure, and a link swapped away again before the refusal is reported is no longer called `changed-during-read`.
* A link loop, and a dangling link whose text leads back to itself (`alias -> missing/../alias`), is a `symlink-escape` skip everywhere, `classifyLink` and the pre-checks that use it included: it used to fail the call with the `PlatformError` of the loop or a `NotFound`. `classifyLink` now reads the answer and the real location off one `checkConfined` call.
* A read that would otherwise take a whole very large `index.md` into memory stops at 2,000,000 bytes.

## Other

### What is not closed

Okfit does not write through a link, with these windows left, all of them races against another process on the same machine:

* The kit's confined write checks the file just before the rename. A link that appears after that last check and before the rename is replaced, not followed, when it sits at the file itself. A parent directory moved out of the bundle and linked back in that window can still redirect the rename.
* On macOS and Windows, a directory above a file swapped for a link during a read can still redirect that read. Linux closes this by checking the open file's real path.
* The stale check of `sync` reads its targets without the confinement. A link swapped in after the plan whose destination holds different text fails with `SyncPlanStaleError` (exit 3) and nothing is written; one whose destination holds the same text is a skip.
* `mv` checks the destination's directories for a link before it makes any, and again after. A directory link swapped in between those two checks can still get empty directories created through it, outside the bundle; nothing is written through it.
* `mv`'s final rename acts on both the source and the destination path, and only the destination's directory is checked just before it: a parent of the source swapped for a link after the confined write of the moved file is the same class of race.
