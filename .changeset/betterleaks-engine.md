---
"@okfit/engine": minor
---

## Features

* A run checks every Markdown file of a bundle for secrets with Betterleaks, in process, and reports each as `secret-detected` by its rule and place, never its value. The rules are the project's `.config/betterleaks.toml` or `betterleaks.toml`, else the built-in ones. `@betterleaks/sdk` is an optional peer dependency: install it to have the check, which has no macOS build yet.
* A mounted bundle is checked by the project's rules. When its checkout is `trusted`, its own Betterleaks config can add findings and never remove one.
* `Engine.secretsStatus`, `describeSecrets` and `secrets` on each bundle of the JSON report say whether a bundle was checked, and why not. A front end provides the scanner with `betterleaksLayer`.
