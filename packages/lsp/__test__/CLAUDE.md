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

## Holding a read

- `utils/windowEngine.ts`'s `platformWithHeldRead(gate)` is the test platform with one read held at the kit's `MemoryFileSystem.gate` (`@effected/memfs`, a devDependency of this package). Build the gate with `MemoryFileSystem.gate({ path, times: 1 })`, wait on `gate.arrived` for the read to reach it and complete `gate.release` to let it go. A test that holds a config read in flight while the engine resolves a folder uses it; there is no hand-built gate here.

## Set tests

- `utils/setWindow.ts`'s `windowAnswering(answer)` is the registry's `makeWindow` for a test that needs no config on disk: the real window, with every folder resolving to the set `answer` gives.
- `fixtures/mounted-set/` (an own bundle `okf`, read checkout `knowledge` with `infra`, read-write checkout `notes` with `api` and an unparseable `broken`) and `fixtures/hostile-mount/` are copied per test by `utils/sets.ts`; `utils/setHarness.ts` serves one (`makeSetHarnessWith`, with `platform`, `fixture`, `prepare`) and `loaded` waits for a bundle's first revalidate.
- `features/armedCheckout.int.test.ts` runs the real `Git` (`testPlatformWithRealGit`) under `utils/armedCheckout.ts`'s `scratchGitEnv` over a checkout armed with `core.fsmonitor` and `core.hooksPath`; it carries a positive control. Any test that runs git sets `scratchGitEnv` first and never touches the real global git config.
- `e2e/utils/sandbox.ts`'s `makeSandbox(prefix, { fixture: "mounted-set" })` copies the set fixture.
