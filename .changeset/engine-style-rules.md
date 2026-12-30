---
"@okfit/engine": minor
---

## Breaking Changes

### A `[styles]` table in a config is not read

Writing rules come from plugins, and `[bundle] style` selects a style of one. A bundle whose config has `[styles]` gets a `config-unknown-key` finding.

**Migration:** put your rules in a plugin whose style extends `okfit/plain`, declare it in `[plugins.<name>]`, and write `style = "<plugin>/<style>"`.

### `ContextStyle` is a summary

`style` in the context envelope has `name`, `description`, `limits`, `groups`, `rules` (a number), `lookup`, `origin` and `plugin`. `guidance` is gone, and `name` is the full name, such as `okfit/plain`.

**Migration:** read the text of the rules from `styleEnvelope`.

### Changed exports

* `Composition.styles` is a `StyleBook`, and `owners` has no `styles`.
* `mergeResolvedConfig` takes that book as its third argument.

**Migration:** pass `composition.styles` of the bundle to `mergeResolvedConfig`, or `shippedComposition(builtins, profile).styles` where no bundle was resolved.

## Features

* `styleEnvelope` answers what a bundle's style rules say about a name or a word. `okfit style` and the MCP tool `find_style_rules` both print it.
* A finding of a style rule has the level of that rule. A level in `[lint]` or in an override that differs from the style's holds for every finding of the code.
* `plugin-style-invalid` is reported on the config that declares the plugin, at the level that the bundle's own config gives.
