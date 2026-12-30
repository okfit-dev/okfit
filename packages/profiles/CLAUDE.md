# @okfit/profiles

Opinionated layer over `@okfit/core`. Ships the plugin `okfit`, a `definePlugin` of `@okfit/sdk` like any other plugin's
(types, tags, writing-style rules and styles, codes, checks), with its one profile `software-project` (lint severities, docs presets, layout),
and the names and Publication helpers it shares with the engine. Provenance, trust and the git code are the engine's
(`packages/engine/src/provenance/`). Core stays opinion-free; everything that
says what a bundle *should* contain lives here.

## Layout

```text
src/
  index.ts            -- public barrel: the field names and the Publication helpers
  builtin.ts          -- `BUILTIN_PLUGINS` (the subpath `@okfit/profiles/builtin`): the plugins okfit ships, which the front ends
                         (cli, mcp, lsp) hand to the engine's `configServicesLayer` or `PluginResolver.layer`; the engine does not import this subpath
  okfit/              -- the built-in plugin, on core's contract:
    plugin.ts           -- `okfitPlugin`: the definition (`types` with the Project scaffold and ten document shapes, `tags`, `style_groups`, `style_rules`, `styles`, `codes`, `checks`) and its profile `software-project` (`concepts`, `bundle.non_concepts`,
                         `lint` with the six shape codes `off`, `docs_presets`, `layout`); the README's TOML fence decodes to its definition tables
    styles/             -- the writing-style rules, one file per group or two (`preferred` in `word.ts` makes the rule of one word); `index.ts` holds `STYLE_GROUPS`, `STYLE_RULES` and `PLAIN`,
                         the style `plain` that has all of them: declared, selected by nobody, in our own words. A project's own spelling choices belong in its own plugin, as in `bundles/tooling/style.ts` of `okfit-dev/okf`
    project.ts          -- the `okfit/project` check, built from what `checks(okfit)` receives, never core imported by value (bundle scope, memoized, reads `Facts.Bundle`): `project-missing`, `project-multiple`, `project-not-at-root`
    publications.ts     -- the `okfit/publications` check (bundle scope, memoized, reads `Facts.Bundle` and `Facts.ReferencedConcepts`, needs Digest): `publication-drift` (a named source, `Publications.isNamedSource`, by the digest that fact holds, named only as the page wrote it), `publication-orphan` (never for a named source: the engine's `references` check reports it);
                         honours `off` per code, so a code set to `off` hashes no source
    presets/            -- the docs presets as data (`DOCS_PRESETS`, one file per preset family)
  Publications.ts     -- Publications facade: `resolveRef`, `isNamedSource` (a `<name>:<path>` source) and `rendersOf` (what a Publication renders), `bodyOf` and `bodyDigest` (what a stamp records of a source, and what the engine records of a generated body), SURFACE_TYPE and PUBLICATION_TYPE; the check itself is `okfit/publications`
```

Tests live in `__test__/`, never in `src/`; see `__test__/CLAUDE.md`.

## Rules

- Effect v4 only, at the version in `catalog:effected`. `@okfit/core`, `@effected/markdown` and `effect` are peers (Convention A; a body digest hashes through core's `Digest` service); nothing under `src/` imports `@effect/platform-node` or `node:child_process`, and nothing runs git.
- `src/okfit/` is reachable only through `@okfit/profiles/builtin`, never from `src/index.ts`: a front end imports `BUILTIN_PLUGINS`, and the engine never names a plugin or a profile. `@okfit/sdk` is a dependency, not a peer: `definePlugin` runs, and imports nothing.
- The codes are the plugin's, so they have its name (`okfit/publication-drift`) and configured in `[lint.okfit]`; the old bare codes (`publication-drift`, `project-missing`, ...) and the top-level `[lint]` keys `publication_drift` and `publication_orphan` are gone with no alias.
- No `process.cwd()` and no environment reads anywhere in `src/`.
- Relative imports use `.js` extensions; built-ins use `node:`; type imports are separate `import type` statements; TSDoc `@public` on every export from `src/`; tab indentation.
- `software-project` sets `bundle.non_concepts` to `**/README.md`, `**/AGENTS.md`, `**/CONTRIBUTING.md`, `**/SKILL.md` (`**/` matches the bundle root too); core's `non-concept-unlisted` lint reads it.
- The `README.md` TOML fence is a test fixture: `__test__/SoftwareProject.test.ts` decodes it and deep-equals it against the `software-project` profile's definition tables. Change both together.
