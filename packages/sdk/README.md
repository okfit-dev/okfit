# @okfit/sdk

Write a plugin for [okfit](https://github.com/okfit-dev/okfit). A plugin is one module: it defines concept types, tags, writing rules and styles, codes and checks, and the profiles a bundle can choose.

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

## Write style rules

A plugin can also hold rules for how your documentation is written. This one is `tools/house.ts`. It has a rule about one word of your product, and a style that adds the rule to `plain`, the style okfit ships:

```ts
import { definePlugin } from "@okfit/sdk";

export default definePlugin({
  name: "house",
  description: "How our team writes.",
  style_groups: {
    accounts: { title: "Accounts" },
  },
  style_rules: {
    "sign-in": {
      title: "sign in",
      group: "accounts",
      guidance: 'Write "sign in" for the verb.',
      why: "The button has that text.",
      examples: [{ bad: "Log in to the dashboard.", good: "Sign in to the dashboard." }],
      check: {
        kind: "word",
        word: "sign in",
        part: "verb",
        meaning: "Open a session with an account.",
        replaces: { "log in": "report", "log on": "report", authenticate: "advise" },
      },
    },
  },
  styles: {
    docs: {
      description: "Plain English with the words of our product.",
      extends: "okfit/plain",
      rules: {
        "sign-in": true,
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

A style starts from the one it `extends`. In `rules`, `true` adds a rule, `false` removes one, and an object changes one for this style only. A rule of your own plugin needs no prefix, and a rule of okfit's is `okfit/<name>`.

Declare the plugin and select the style:

```toml
[plugins.house]
path = "tools/house.ts"

[bundle]
path = "okf"
style = "house/docs"
```

`okfit validate` now reports the spellings marked `"report"`. This is what it says of a page `okf/dashboard.md` with the sentence `Log in to the dashboard in order to see the report.`:

```console
$ okfit validate
dashboard.md:10:1 warning style-avoid "log in": write "sign in" (house/sign-in)
dashboard.md:10:25 warning style-avoid "in order to": write "to" (okfit/to)
0 errors, 2 warnings, 0 info in 2 concepts (okf)
```

A spelling marked `"advise"` gives no finding. Use it for a word that is wrong only in one of its senses. A lookup still finds it:

```console
$ okfit style --word authenticate
"authenticate": write "sign in", as advice (house/sign-in)
  verb: Open a session with an account.
  Write "sign in" for the verb.
```

`okfit style --check` tests your rules on their own examples. Each `bad` text must give a finding, and each `good` text none:

```console
$ okfit style --check
12 rules with examples, 0 failures
```

A `word` rule lists spellings, and each form is one of them: `log in` does not find `logs in`. For what a list cannot say, a rule can have the check `{ kind: "pattern", patterns: [{ find: /, since\b/i, say: 'write "because" for a reason' }] }`. okfit puts no time limit on a pattern, so keep it short and do not put one repetition inside another. The kinds `sentence-length` and `paragraph-length` set a limit. A rule with no `check` only advises.

`defineStyleRule` and `defineStyle` type a rule or a style that you write in a file of its own.

### Connect rules with code

`related` and `contrasts` on a rule name other rules that a reader should see beside it. When a program can work out such links better than you can write them, add `style_graph`. okfit calls it with Effect's `Graph` and `Option` modules and the graph of all the rules so far, and uses the graph it returns. This plugin links each of three rules to the other two:

```ts
import { definePlugin } from "@okfit/sdk";

export default definePlugin({
  name: "house",
  style_rules: {
    "sign-in": { title: "sign in", guidance: 'Write "sign in" for the verb.' },
    "sign-out": { title: "sign out", guidance: 'Write "sign out" for the verb.' },
    "sign-up": { title: "sign up", guidance: 'Write "sign up" for the verb.' },
  },
  styles: {
    docs: {
      extends: "okfit/plain",
      rules: { "sign-in": true, "sign-out": true, "sign-up": true },
    },
  },
  style_graph: ({ Graph, Option }, graph) => {
    const rules = ["house/sign-in", "house/sign-out", "house/sign-up"].map((id) =>
      Option.getOrThrow(Graph.findNode(graph, (node) => node.kind === "rule" && node.id === id)),
    );
    return Graph.mutate(graph, (mutable) => {
      for (const from of rules) {
        for (const to of rules) {
          if (from < to) Graph.addEdge(mutable, from, to, { kind: "contrasts" });
        }
      }
    });
  },
});
```

```console
$ okfit style sign-up
house/sign-up  sign up
guidance: Write "sign up" for the verb.
checks: nothing, this rule only advises
contrasts: house/sign-in  sign in, house/sign-out  sign out
styles: house/docs
the bundle's style includes it
```

The function can add, change and remove what belongs to its own plugin, and nothing else. Effect marks `Graph` as unstable, so a new version of okfit can change what the function gets. If your `tsconfig.json` turns on `declaration`, TypeScript asks for a type here: write `const plugin: PluginDefinition = definePlugin({ ... })` and export that.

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

At run time the SDK imports nothing, so bundling it into a plugin adds four small functions. Its types come from `@okfit/core`, which is a dependency for that reason alone.

## License

[MIT](LICENSE)
