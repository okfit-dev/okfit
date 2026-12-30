---
"@okfit/mcp": minor
---

## Breaking Changes

### A `[styles]` table in a config is not read

`validate_bundle` reports it as `config-unknown-key`.

**Migration:** put your rules in a plugin whose style extends `okfit/plain`, declare it in `[plugins.<name>]`, and write `style = "<plugin>/<style>"` under `[bundle]`.

## Features

### `find_style_rules`

A new read-only tool says what a bundle's writing rules say. With `word` it gives the rules that know a word or a phrase, with `name` one rule, group or style, and with neither the whole style. An agent can ask before it chooses a word, and after a finding that names a rule.

* A `name` that no rule has answers `ok: false` with `StyleNameError` and the names near it.
* `describe_vocabulary` has `style`, a summary of the style the bundle selects.

### More findings for a bundle that selects `plain`

`validate_bundle` reports what the 44 rules of `plain` find: words at `warn`, and long sentences, long paragraphs and "since" after a comma at `info`.
