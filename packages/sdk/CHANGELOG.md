# @okfit/sdk

## 0.2.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.27.0 | 0.28.0 |

## 0.2.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.26.0 | 0.27.0 |

## 0.2.0

### Breaking Changes

#### `styles` has a new form

- A style is a list of rules by name, and `rules.sentence-length` and `rules.avoid` are gone. A plugin that has them does not compile or load.

- **Migration:** write each phrase as a rule in `style_rules`, and list it in the style:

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

#### `definePlugin` returns another type

- In the returned type, `checks` is `PluginChecks` and `style_graph` is `PluginStyleGraph`. Every other key keeps the type you wrote, and the value is the same.

- **Migration:** code that relied on the exact type of your own `checks` function must keep that function in a constant of its own.

### Features

- `style_groups`, `style_rules`, `styles` and `style_graph` hold writing rules in a plugin. A rule can report a word, a regular expression, a long sentence or a long paragraph, or only give advice.
- `defineStyleRule` and `defineStyle` type a rule or a style that has a file of its own.
- The types of these keys are exported, among them `StyleRule`, `StyleDefinition` and `StyleGraphApi`.
- A preferred word, a pattern's `say` and a spelling to report have at most 200 characters. okfit does not load a plugin with a longer one.

### Bug Fixes

- A plugin with `checks` or `style_graph` compiles when `declaration` is on in `tsconfig.json`. TypeScript reported `TS2883` for it before. [#844][#844]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.25.0 | 0.26.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#844]: https://github.com/okfit-dev/okfit/pull/844

## 0.1.0

### Features

- This package is what an okfit plugin is written with. A plugin is one module whose default export comes from `definePlugin`. It can add concept types, tags, writing styles, codes, checks and profiles.

```ts
import { definePlugin } from "@okfit/sdk";

export default definePlugin({
  name: "recipes",
  description: "A collection of recipes.",
  types: { Recipe: { description: "One dish.", required: ["serves"] } },
  profiles: {
    cookbook: { description: "A cookbook.", types: ["Recipe"] },
  },
});
```

- `definePlugin` checks a plugin at compile time: a key that does not exist, and a type or a tag that a profile lists and the plugin does not define, do not compile. The error for an unknown key names the key, through the public type `UnknownKey`.
- `defineProfile` types a profile that has a file of its own.
- The package imports nothing at run time. Bundle it into a plugin you publish: `okfit plugins install` refuses a package that has `dependencies`. [#835][#835]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.24.0 | 0.25.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#835]: https://github.com/okfit-dev/okfit/pull/835
