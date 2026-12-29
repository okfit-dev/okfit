# @okfit/sdk

Write a plugin for [okfit](https://github.com/okfit-dev/okfit). A plugin is one module: it defines concept types, tags, writing styles, codes and checks, and the profiles a bundle can choose.

> **Pre-release.** Part of the `@okfit/*` packages, in early development.

## Write a plugin

Add the SDK to your project with its package manager, for example `pnpm add -D @okfit/sdk`, and write the plugin as `tools/recipes.ts`:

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
      run: ({ values: { document } }) => {
        const page = document.concept;
        if (page?.frontmatter.type !== "Recipe" || page.frontmatter.extensions.photo !== undefined) {
          return okfit.Effect.succeed([]);
        }
        return okfit.Effect.succeed([
          okfit.Diagnostic.make({
            file: page.path,
            code: "recipes/missing-photo",
            severity: "warning",
            message: "The recipe has no photo",
          }),
        ]);
      },
    }),
  ],
});
```

The top level is what the plugin defines. A profile is what a bundle gets when it chooses it: `types` and `tags` are names the plugin defines, and a profile that leaves one out brings all of them. Severities for okfit's own checks belong in a profile's `lint`, never at the top level.

A profile that names a type or a tag the plugin does not define does not compile. `defineProfile` types a profile you write in a file of its own.

Build your checks with what okfit passes to `checks`, never with a copy of `effect` or `@okfit/core` that you import. okfit cannot run an Effect that another copy made. `source: "profile"` and `status: "implemented"` are the same for every plugin's check.

## Declare it and run it

Declare the plugin in `okfit.toml` under its own name, and choose its profile for the bundle:

```toml
[plugins.recipes]
path = "tools/recipes.ts"

[bundle]
path = "okf"
profile = "recipes/cookbook"
```

okfit loads a `.ts` file as it is, so there is no build step. Give it a bundle to read, first `okf/index.md`:

```markdown
---
okf_version: "0.3"
---

# Recipes

* [Soup](soup.md) - A soup.
```

and then `okf/soup.md`:

```markdown
---
type: Recipe
title: Soup
description: A soup.
status: stable
---

# Soup

Boil the water.
```

`okfit context` says whether the plugin loaded, and why not when it did not. `okfit validate` runs its checks:

```console
$ okfit validate
soup.md warning recipes/missing-photo The recipe has no photo
soup.md:1:1 error required-key-missing Required key "serves" is missing
1 errors, 1 warnings, 0 info in 1 concepts (okf)
```

Add `serves: 4` and `photo: soup.jpg` to the frontmatter of `soup.md`, and both findings go. To silence the photo check instead, write `missing_photo = "off"` under `[lint.recipes]`.

Declaring a plugin is trusting it: okfit runs its code with your permissions, for everyone who runs okfit in the project.

## Publish it

A plugin can be an npm package too. Its entry must be JavaScript, because Node reads no TypeScript inside `node_modules`. Bundle everything it imports into that entry, `@okfit/sdk` included, and list those packages in `devDependencies`. okfit does not download a package that has `dependencies`, `optionalDependencies` or a peer that is not optional.

A project declares it by name:

```toml
[plugins.recipes]
package = "@acme/okfit-recipes"
version = "1.2.0"
```

Then it adds the package with its own package manager, or runs `okfit plugins install`, which downloads it into okfit's own cache.

`version` is exact, and okfit runs no other version. A project that has the package in `node_modules` can leave it out and follow its lock file. `okfit plugins install` needs it. For a private registry the project adds `registry`, and each user keeps the credentials in their own npm settings.

## What it installs

At run time the SDK imports nothing, so bundling it into a plugin adds two small functions. Its types come from `@okfit/core`, which is a dependency for that reason alone.

## License

[MIT](LICENSE)
