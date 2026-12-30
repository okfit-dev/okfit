---
"@okfit/cli": minor
---

## Breaking Changes

### A `[styles]` table in `okfit.toml` no longer works

okfit reports it as `config-unknown-key`, and the changes it made to a style have no effect.

**Migration:** move them to a plugin whose style extends `okfit/plain`, declare the plugin in `[plugins.<name>]` and write `style = "<plugin>/<style>"` under `[bundle]`. The README of `@okfit/sdk` has an example. A config that only selects `plain` needs no change.

### `style` of `okfit context --format json` is a summary

`guidance` is gone. `limits`, `groups`, `rules` and `lookup` are new, and `name` is the full name, such as `okfit/plain`.

**Migration:** run `okfit style --format json` for the rules.

## Features

### `okfit style`

Look up a writing rule, or a word before you choose it:

```console
$ okfit style --word "in order to"
"in order to": write "to" (okfit/to)
  particle: Gives the purpose of an action.
  Write "to" alone before the verb.
```

* `okfit style` lists the rules of the selected style, and `okfit style <name>` prints one rule, group or style.
* `okfit style --check` runs the rules on their own examples, and exits `1` when one is wrong.
* `okfit style --graph mermaid` (or `dot`) prints the rules and their connections as a diagram.

### More findings for a bundle that selects `plain`

`plain` has 44 rules in place of four phrases and a limit. `okfit validate` and `okfit lint` can report new words as `warn`. New at `info` are a paragraph of more than eight sentences and "since" after a comma. A text in parentheses counts as one word of its sentence and is measured on its own. Each message ends with the name of its rule. To keep a kind of finding out, set `style_avoid`, `style_sentence_length` or `style_paragraph_length` to `"off"` in `[lint]`.
