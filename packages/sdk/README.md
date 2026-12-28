# @okfit/sdk

Write a plugin for [okfit](https://github.com/okfit-dev/okfit). A plugin is one module: it defines concept types, tags, writing styles, codes and checks, and the profiles a bundle can choose.

> **Pre-release.** Part of the `@okfit/*` packages, in early development.

## Write a plugin

```ts
import { definePlugin } from "@okfit/sdk";

export default definePlugin({
  name: "recipes",
  description: "A collection of recipes.",
  types: {
    Recipe: { description: "One dish.", required: ["serves"] },
  },
  codes: {
    "missing-photo": { description: "A recipe with no photo.", default: "warn" },
  },
  profiles: {
    cookbook: {
      description: "A cookbook.",
      types: ["Recipe"],
      concepts: { required: ["title", "description"] },
    },
  },
  checks: (okfit) => [
    okfit.Check.make({
      id: "recipes/photos",
      codes: ["recipes/missing-photo"],
      source: "profile",
      scope: "document",
      status: "implemented",
      kind: "memoized",
      reads: { document: okfit.Facts.Document },
      run: () => okfit.Effect.succeed([]),
    }),
  ],
});
```

The top level is what the plugin defines. A profile is what a bundle gets when it chooses it: `types` and `tags` are names the plugin defines, and a profile that leaves one out brings all of them. Severities for okfit's own checks belong in a profile's `lint`, never at the top level.

A profile that names a type or a tag the plugin does not define does not compile. `defineProfile` types a profile you write in a file of its own.

Build your checks with what okfit passes to `checks`, never with a copy of `effect` or `@okfit/core` that you import. okfit cannot run an Effect that another copy made.

## What it installs

At run time the SDK imports nothing, so bundling it into a plugin adds two small functions. Its types come from `@okfit/core`, which is a dependency for that reason alone.

## License

[MIT](LICENSE)
