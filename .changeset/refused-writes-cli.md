---
"@okfit/cli": minor
---

## Breaking Changes

* A command that refuses a write now exits `64` instead of `3`; `3` is left for a file, the config or git that could not be read or written. This changes `okfit init` over a link or over an existing file, every refusal of `okfit verify` and `verify --revoke` (an alias, an unknown or changed concept, an identity `[actors].humans` does not list, an unknown status, a `generated.at` that is too late, nothing to revoke, frontmatter it cannot edit), and `okfit sync --publication` over a link or a malformed `x-okfit-renders` list. A `verify` over several bundles exits `64` when one of them refuses you. The messages are unchanged; a script that tests for `3` on these must test for `64`.
