# Test Directory

The root `vitest.config.ts` lists this package as a Vitest project. Tests live here in
`__test__/`, not co-located in `src/`.

## Directory Structure

```text
__test__/
  utils/
    shapes.ts                     # `shapeOf(type)`, `bodyOf(line)` (a body from a `REAL_HEADINGS` line) and `departures(type, body)`
    softwareProject.ts            # the `PluginApi` built from core's values, the plugin's checks by id, `configOf(plugin, profile)` and `runCheck(id, bundle, off?)`
    styleRules.ts                 # `bookOf(...plugins)`, `foundIn(rules, text)` and `styleProblems(book, style)`, which `packages/plugin/__test__/houseStyle.test.ts` uses too
  fixtures/
    realHeadings.ts               # the section headings of this repository's 124 concepts of the ten shaped types, a static copy
    software-project/             # clean bundle: zero conformance and lint diagnostics under the merged profile config
    bad/                          # module-no-kind, module-kind-unknown, decision-unverified, reference-no-sources,
                                  # interface-no-kind, two-projects, project-in-subdir, no-project,
                                  # reference-empty-sources, project-multiple-nested
  index.test.ts                   # barrel inventory
  SoftwareProject.contract.test.ts # `okfitPlugin` decodes through `Plugin.decode`, code defaults, its checks report every code it declares, the `builtin` subpath
  SoftwareProject.test.ts         # round-trip, README TOML fence, type table, layout/types, guidance style guards
  SoftwareProject.shapes.test.ts  # the ten shapes: what each requires, no notes, the profile's own scaffold and presets, the five departures of the real headings
  styles.test.ts                  # the shipped style rules: sound, grouped, and each spelling and pattern proved by an example
  SoftwareProject.check.test.ts   # the project check and the conformance tier over the fixture bundles (the lints those bundles raise are asserted in @okfit/engine)
```

## Rules

- **A tag comes from the file, not its name.** A `*.e2e.test.ts` or
  `*.int.test.ts` file starts with a `@module-tag e2e` or `@module-tag int`
  comment. Without it the tests fall back to the fifteen-second timeout and, for
  e2e, lose the CI retries. Keep the suffix and the comment in step.
- **`utils/` and `fixtures/` are excluded from the project's `include`.** Put shared
  helpers in `utils/` and static data in `fixtures/`.
- **`@effect/platform-node` is test-only (P-29).** `SoftwareProject.check.test.ts` loads the static fixture bundles with
  `NodeFileSystem.layer` + `NodePath.layer`. No suite here spawns a process: the git code and its tests are in
  `packages/engine/__test__/provenance/`.
- **`@effect/vitest` only.** `it`, `it.effect`, `assert`; `expect` is banned
  (P-35, D-37).
- **Never put test files in `src/`.** All tests belong in `__test__/`.
- **Never inline large test data in test files.** Extract it to `fixtures/`.
- **Never define shared mocks or helper functions in test files.** Extract them
  to `utils/` so other tests can reuse them.
