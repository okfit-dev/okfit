---
"@okfit/cli": minor
---

## Features

* `okfit markdown import <path>` prints the `okfit.toml` tables that lint Markdown as a markdownlint or `markdownlint-cli2` options file does. A setting okfit has no equivalent of is named in a comment. It writes nothing, and never runs a `.cjs` or `.mjs` config.
* `okfit lint`, `validate` and `context` cover the project's own markdown rules (`[markdown.custom_rules.<id>]`). `okfit trust` shows their module and pins it beside the profiles, and each entry of its JSON `profiles` has a `kind`.
