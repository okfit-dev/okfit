# Test Directory

The root `vitest.config.ts` lists this package as a Vitest project. Tests live here in
`__test__/`, not co-located in `src/`.

## Directory Structure

```text
__test__/
  utils/              # Shared mocks, helpers, and type utilities for unit tests
  fixtures/           # Static test data and fixture files for unit tests
  *.test.ts           # Unit tests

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
- **A case that reads this repository's own mounted pages goes in a file named in
  `OKF_TESTS`** (`lib/scripts/test-tiers.ts`): `e2e/server-lifecycleBundle.e2e.test.ts`
  holds those of the lifecycle suite, and only the `okf` tier (`pnpm ci:okf`) runs
  it. The two share `e2e/utils/session.ts`.
- **A limit on a child counts real time.** `it.effect` runs on a test clock that stands still, so a limit on that clock never fires (#812). `exitedWithin` in `e2e/utils/session.ts` uses the real clock itself; any other limit needs `it.live`.
- **One packed smoke, everything else on the workspace build.** The lifecycle and
  crash-guard suites spawn the built bin from `e2e/utils/bins.ts` under its
  `SIBLINGS_IMPORT` (the built `@okfit/*` siblings, through `lib/test/built-siblings.mjs`;
  `OKFIT_E2E_SIBLINGS=source` selects tsx; fast, many cases, test-only injection knobs). `e2e/packed-install.e2e.test.ts` installs the packed `@okfit/mcp`
  tarballs under every available package manager (npm, pnpm and bun, all required in
  `CI`) and runs `McpProbe.initialize`
  against `consumer.command` (`PackedInstall`; needs the prod build; the
  `preflight` + `gate` pair skips without it locally and fails under `CI`).
