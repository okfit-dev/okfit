---
"@okfit/sdk": minor
---

## Features

This package is what an okfit plugin is written with. A plugin is one module whose default export comes from `definePlugin`. It can add concept types, tags, writing styles, codes, checks and profiles.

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

* `definePlugin` checks a plugin at compile time: a key that does not exist, and a type or a tag that a profile lists and the plugin does not define, do not compile. The error for an unknown key names the key, through the public type `UnknownKey`.
* `defineProfile` types a profile that has a file of its own.
* The package imports nothing at run time. Bundle it into a plugin you publish: `okfit plugins install` refuses a package that has `dependencies`.
