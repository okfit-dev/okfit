---
"@okfit/core": minor
---

## Features

* `[markdown.custom_rules.<id>]` names a module of the project's own markdown rules and the files they judge. A finding is `markdown/<alias>`, with levels, overrides and suppression comments as for a built-in rule.
* `readCustomMarkdownRules` reads the rules a module exports, and `customMarkdownCheck` makes the check that runs them.
* `markdown_rules_skipped` (default `info`) says that such a module was not allowed to run, and `markdown_rules_unloadable` (default `error`) that it did not load.
