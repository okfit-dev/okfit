---
"@okfit/cli": minor
---

## Features

* With `@betterleaks/sdk` installed in your project, `okfit validate` and `okfit lint` report secrets in a bundle with `secret-detected`, an `error` by default, so a bundle that holds one now exits `1`. The rules are your `.config/betterleaks.toml` or `betterleaks.toml`, else Betterleaks's built-in ones.
* `secrets: not checked (<reason>)` on stderr says when a bundle was not checked, as when the SDK is not installed, or on macOS, where Betterleaks has no build yet. `--require-secrets` makes that exit `1`, for CI.
