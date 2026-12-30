---
"@okfit/sdk": minor
---

## Breaking Changes

### `styles` has a new form

A style is a list of rules by name, and `rules.sentence-length` and `rules.avoid` are gone. A plugin that has them does not compile or load.

**Migration:** write each phrase as a rule in `style_rules`, and list it in the style:

```ts
import { definePlugin } from "@okfit/sdk";

export default definePlugin({
  name: "house",
  style_rules: {
    "sign-in": {
      title: "sign in",
      guidance: 'Write "sign in" for the verb.',
      check: { kind: "word", word: "sign in", replaces: { "log in": "report" } },
    },
  },
  styles: {
    docs: { extends: "okfit/plain", rules: { "sign-in": true } },
  },
});
```

## Features

* `style_groups`, `style_rules`, `styles` and `style_graph` hold writing rules in a plugin. A rule can report a word, a regular expression, a long sentence or a long paragraph, or only give advice.
* `defineStyleRule` and `defineStyle` type a rule or a style that has a file of its own.
* The types of these keys are exported, among them `StyleRule`, `StyleDefinition` and `StyleGraphApi`.
* A preferred word, a pattern's `say` and a spelling to report have at most 200 characters. okfit does not load a plugin with a longer one.
