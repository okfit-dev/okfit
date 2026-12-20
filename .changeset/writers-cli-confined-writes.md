---
"@okfit/cli": minor
---

## Features

Every file okfit reads or writes under a bundle is now confined to the bundle root, so a symbolic link cannot lead a read or a write outside it. A file the CLI refuses because of a link is a skip with a reason (`symlinked` or `symlink-escape`), and is never written through the link.

### Link refusals in `sync`, `verify` and `mv`

* `okfit sync` and `okfit verify` name a file that is, or sits under, a link that stays inside the bundle with a new `symlinked` sentence: the file was not read or written, and the person should sync or verify the file the link points to. A `symlinked` entry also appears in the JSON `skipped` list.
* A link that leaves the bundle or cannot be resolved is `symlink-escape`, in sync and now in verify too: `okfit verify` and `okfit verify --revoke` skip such a file with `skipped <id>: is, or sits under, a symbolic link that leaves the bundle, so okfit never writes through it`, and a single id that names one fails with `error: "<id>" is, or sits under, a symbolic link that leaves the bundle, so okfit never reads or writes through it`. Neither sends the person to a file the link points to. The JSON `skipped` list carries `symlink-escape`.
* `okfit sync --publication` on a Publication that is a link, or sits under one, exits 3 for a link in the bundle and for a link out of it, as verify does. Every other refusal of a Publication stays at 64.
* `okfit verify --revoke` with several ids skips a file a link reached part-way through, prints `skipped <id>: ...` on stderr, and writes the rest, where it used to stop after the first file without saying which. With a single id, the JSON output is the one result; with several, it is a list, whether or not one was skipped.
* `okfit mv` refuses a file it would have to write through a link, and a reserved name in any letter case. It checks the destination directory, and every directory above it, for a link before it creates any directory. It refuses to move a file that an in-bundle link names, listing the links one per line, because the move would leave each pointing at nothing; a dry run refuses too.
* `okfit sync` keeps the `##` sections of `log.md` whose heading is not a date, right after the dated group above them, where it used to drop them.

### `okfit init` refuses to write through a link

`okfit init` stops with a one-line error and exit code 3, writing nothing, when a file it would create is a link (a dangling one included, which it used to create the target of), or sits under a directory link that leaves the project or dangles. A bundle directory that is a link to another directory of the same project is still followed.

### `okfit context --index-text`

`--index-text` makes `okfit context` read the bundle's root `index.md` once, confined to the bundle, and return its text. With `--format json` the envelope gains `index_text` (the first 2,000,000 bytes), `index_bytes` (the real size) and, when the file exists but cannot be read, `index_unreadable: true`. The agent plugin's session hook uses it.

## Bug Fixes

* A dry-run `okfit sync` says `would write <id>` and `would migrate <id>` on its per-file lines, where it said `wrote` and `migrated`.
* A refusal whose message quotes a value taken from an argument or a file name now prints on one line, and `TargetResolutionError` no longer prints its class name.
* A link loop, or a dangling link whose text leads back to itself, at a path `okfit verify`, `okfit sync --publication` or `okfit mv` checks is refused as a link that leaves the bundle, where the check used to fail with the loop's error. `okfit init` refuses one above a file it would write, where it used to let it pass.

## Other

### What is not closed

* A link swapped in after the last check of a write and before its rename can still redirect that rename in the cases the kit's confined write documents, and a directory swapped for a link above a file during a read can still redirect the read on macOS and Windows. Linux closes the second.
* `okfit mv` checks the destination's directories before it makes any and again after; a directory link swapped in between the two can still get empty directories created through it, outside the bundle. Nothing is written through it. The final rename acts on both the source and the destination path and is checked on the destination side only: a parent of the source swapped for a link after the confined write of the moved file is the same class of race.
* `okfit verify <id>` for a link that leaves the bundle still answers "no concept" with exit 64, because the target resolver every concept command shares rejects the id before verify runs. The `symlink-escape` message of a single id reaches you through the engine's API and through `okfit sync --publication`.
* `okfit init` checks its targets for a link and then writes them, as two steps: a link swapped in between the two, by another process on the same machine, can still redirect a write. A check that fails for a reason other than "nothing is there yet" refuses the init, so an error is never read as "no link".
* `okfit mv` refuses a link with exit 64, where verify and `sync --publication` exit 3.
