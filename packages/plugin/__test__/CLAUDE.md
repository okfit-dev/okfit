# Test Directory

The root `vitest.config.ts` lists this package as a Vitest project. Tests live here in
`__test__/`, not co-located in `src/`.

## Directory Structure

```text
__test__/
  utils/              # Shared mocks, helpers, and type utilities for unit tests
  fixtures/           # Static test data and fixture files for unit tests
  *.test.ts           # Unit tests (testTiers.test.ts and testBuilds.test.ts pin the root
                      # lib/scripts/test-tiers.ts and test-builds.ts; lintMarkdown.test.ts runs lib/lint-md.mjs over small projects of its own;
                      # houseStyle.test.ts holds the rules of tools/okf/style.ts to their examples; builtSiblings.test.ts
                      # pins lib/test/built-siblings.mjs against a fake repository;
                      # builtSiblings.e2e.test.ts, also at this level, runs the same hook
                      # against the real @okfit/core and @okfit/profiles builds)

  e2e/
    utils/            # Shared mocks, helpers, and type utilities for e2e tests
    fixtures/         # Static test data and fixture files for e2e tests
    *.e2e.test.ts     # End-to-end tests

  integration/
    utils/            # Shared mocks, helpers, and type utilities for integration tests
    fixtures/         # Static test data and fixture files for integration tests
    *.int.test.ts     # Integration tests
```

## Rules

- **A tag comes from the file, not its name.** A `*.e2e.test.ts` or
  `*.int.test.ts` file starts with a `@module-tag e2e` or `@module-tag int`
  comment. Without it the tests fall back to the fifteen-second timeout and, for
  e2e, lose the CI retries. Keep the suffix and the comment in step.
- **`utils/` and `fixtures/` are excluded from the project's `include`.** Put shared
  mocks, test helpers, builder functions, and type utilities in `utils/`. Put
  static data (JSON, fixtures, sample files) in `fixtures/`.
- **Each test category has its own `utils/` and `fixtures/`.** Unit test
  helpers go in `__test__/utils/`, e2e helpers go in `__test__/e2e/utils/`,
  etc. Do not share helpers across categories — their setup needs differ.
- **Never put test files in `src/`.** All tests belong in `__test__/`.
- **Never inline large test data in test files.** Extract it to `fixtures/`.
- **Never define shared mocks or helper functions in test files.** Extract them
  to the appropriate `utils/` directory so other tests can reuse them.
- **This package's only meaningful tests are e2e, and they run the PACKED
  tarballs (E-6).** The bug this package exists to fix (`@okfit/cli`/`@okfit/mcp`
  declared as auto-installed peer dependencies, which package managers never
  link a `node_modules/.bin` entry for) is invisible to any assertion made
  against `package.json` or the in-memory `OKFIT_BINS` constant. Only
  installing the published artifact and running the bins proves the fix, so
  `e2e/packed-install.e2e.test.ts` uses `@effected/workspaces/testing`'s
  `PackedInstall`: it packs `dist/prod/npm/pkg` for the carrier and its
  closure, installs under npm, pnpm and bun locally (`require: "any"`
  skips a manager that is not installed) and under npm, pnpm and bun in CI
  (`require: "all"`; root `devEngines.runtime` names bun so the runner has it,
  Yarn is not exercised since `@effected/workspaces` 0.48 dropped it), and per consumer runs `okfit --version`, the
  `distribution` stamp, an `okfit-mcp` `McpProbe.initialize` and an
  `okfit-lsp` `LspProbe.initialize` (`@effected/lsp/testing`) through `runCarrierBin`/`carrierCommand`, plus the
  per-manager `binProvenance` table. `allowSharedBins: true` because the front
  ends share the bin names (see the shared-bins Decision).
- **The packed suite needs the PROD build.** `PackedInstall` packs
  `dist/prod/npm/pkg`, which `vitest.setup.ts` builds (the whole workspace under
  the `release` tier and with no tier); the suite
  skips when `PackedInstall.preflight` + `PackedInstall.gate` find the prod
  build absent locally but FAILS under `CI` (a `describe.runIf` guard asserts
  with the gate's message), so a missing build is loud. `workspaceOverrides:
  true` hands the scratch consumers any `file:` sibling build linked in
  `pnpm-workspace.yaml` (a no-op when none is).
  The packed-install files are release-only: `RELEASE_ONLY_TESTS` in
  `lib/scripts/test-tiers.ts` names them, so `ci:test` (the `fast` tier) skips
  them and `ci:test:release` runs them after a whole-workspace build (see
  `okf/decisions/test-tiers.md`). The env sets an
  empty `NODE_OPTIONS`: a pnpm script inherits the workspace's
  `--import=tsx`, which a scratch consumer cannot resolve.
  Its timeout comes from `PackedInstall.closure` + `timeoutBudget`, planned
  with a top-level `await` at module evaluation; the env pins `FORCE_COLOR=0`.
- **This package also holds the workspace-level tests of the test tooling.**
  `testTiers.test.ts` pins the tier rules and `testBuilds.test.ts` pins what each
  tier builds, including that the e2e list covers the bin packages' dependency
  closure, that a non-e2e test file that builds a path to `dist/prod` from `import.meta`
  (itself or through a module it imports) is named, and that an e2e module that does has
  its package in the e2e list. A new e2e file, a
  release-only, depth-aware or okf file, or a bin package changes one of the lists
  those tests read; the rules are in `okf/decisions/test-tiers.md`.
