---
"@okfit/lsp": minor
---

## Breaking Changes

### A `[styles]` table in a config is not read

The editor shows a `config-unknown-key` finding for it.

**Migration:** put your rules in a plugin whose style extends `okfit/plain`, declare it in `[plugins.<name>]`, and write `style = "<plugin>/<style>"` under `[bundle]`.

## Features

* The editor shows the findings of style rules from plugins, each with the name of its rule at the end of the message.
* A bundle that selects `plain` gets more of them: words at `warn`, and long sentences, long paragraphs and "since" after a comma at `info`.
* `plugin-style-invalid` shows rules or styles of a plugin that do not fit together.
