---
"@okfit/core": minor
---

## Breaking Changes

### A `[styles]` table in a config no longer works

A plugin now holds the writing rules, and a config only selects a style with `[bundle] style`. okfit does not read `[styles]`, and reports it as `config-unknown-key` with what to do instead.

**Migration:** a config that only had `style = "plain"` needs no change. If yours changed the style, move the change to a plugin file such as `tools/house.ts`:

```ts
import { definePlugin } from "@okfit/sdk";

export default definePlugin({
  name: "house",
  styles: {
    docs: {
      extends: "okfit/plain",
      rules: {
        "okfit/simply": false,
        "okfit/sentence-length": {
          guidance: "Keep a sentence to at most 30 words.",
          check: { max_words: 30 },
        },
      },
    },
  },
});
```

Then remove `[styles]`, declare the plugin and select its style:

```toml
[plugins.house]
path = "tools/house.ts"

[bundle]
style = "house/docs"
```

### `styles` of a plugin has a new form

A style is a list of rules by name, with `description`, `extends` and `rules`. The tables `rules.sentence-length` and `rules.avoid` are gone, and a plugin that has them does not load.

**Migration:** write each phrase as a rule in `style_rules` with a check of the kind `word`, and the limit as a rule with a check of the kind `sentence-length`. Then list the rules in the style.

### The exports for styles changed

* `StyleDeclaration`, `StylePhrase`, `StyleConfig`, `Style.guidance`, `OkfitConfig.styles` and `KnownPlugin.styles` are gone.
* `Style.resolve` takes a `StyleBook` and the `[bundle]` table, and `ResolvedStyle` is a list of rules.
* `Style.avoid` and `Style.sentenceLength` take the whole `ResolvedStyle` in place of one rule of it.
* `Style.unknown` takes the `StyleBook` first, then the `[bundle]` table and the plugins.
* `StyleFinding` has `rule`, `message`, `level` and `range`, and the message ends with the id of the rule.
* `unknownConfigKeys` takes the styles as its third argument.
* `ProseSentence` has `asides`, and `words` counts each text in parentheses as one word.

**Migration:** make a book with `StyleBook.of(plugins)`, and pass it to `Style.resolve(book, config.bundle)` and `Style.unknown(book, config.bundle, plugins)`. Pass the style that `Style.resolve` returns to `Style.avoid` and `Style.sentenceLength`. Read what a style asks for from the `guidance` of its rules.

## Features

### Style rules in plugins

A plugin can export `style_groups`, `style_rules`, `styles` and `style_graph`.

* A rule can report a word, a regular expression, a long sentence or a long paragraph, or only give advice. It holds its guidance, its reason and its examples.
* A style can extend one of another plugin, add and remove rules, and change a rule for itself.
* `related` and `contrasts` connect rules, and `style_graph` can do it with code.
* A preferred word, a pattern's `say` and a spelling to report have at most 200 characters, because a finding would cut a longer one. A plugin with a longer one does not load.

### New lint codes

* `style-paragraph-length` reports a paragraph with too many sentences. It is `off` until the selected style has such a rule.
* `plugin-style-invalid` (`warn`) reports rules or styles that do not fit together, such as a style that names a rule which does not exist.
