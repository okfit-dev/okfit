---
"@okfit/cli": minor
---

## Features

* `okfit context` says which required keys `okfit new` leaves to add by hand: `types[].pending` with `--format json`, and `; add by hand: sources` at the end of a type's `scaffold:` line.
* `okfit context --format json` has `profile_source.code_owner_note`. It says when the owner of the working directory was taken to be the user, because the platform reports no user id. It is `null` otherwise.
