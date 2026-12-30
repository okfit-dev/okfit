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
- **`@effect/vitest` throughout; `expect` is banned (K-42).** Use `it`,
  `it.effect`, `describe`, and `assert` from `@effect/vitest`, never `expect`
  from plain `vitest`. "Snapshot" anywhere in the design spec means
  capture-and-check: `assert` on an exact string, `assert.deepStrictEqual` on
  parsed JSON, an exact numeric exit code — never a fuzzy or approximate
  comparison.
- **Fixture-copy exception (K-44).** This package owns no fixture bundles of
  its own. Every e2e test that needs a bundle on disk copies one at test time
  from `packages/core/__test__/fixtures/okf/*` (`acme_retail`,
  `crypto_bitcoin`, `ga4`, `stackoverflow`), `packages/core/__test__/fixtures/{bad,lint,config}`,
  or `packages/profiles/__test__/fixtures/*`, resolved by absolute path from
  `import.meta.dirname` and copied through `e2e/utils/fixtures.ts`'s
  `copyFixtureInto`. Never run `okfit validate`/`okfit init` directly against
  a fixture source tree — `init` writes files, and a stray write would
  corrupt the shared fixture for every other package's tests. K-44 also allows
  writing the in-memory seeds of `packages/engine/__test__/fixtures/bundles.ts`
  (`V03_PROJECT` and friends) into a sandbox with `e2e/utils/fixtures.ts`'s
  `writeSeedInto`; the CLI imports them by relative path, which is why
  `tsconfig.json` sets `rootDir` to `..`.
- **`OKFIT_NOW` is a test hook, not user-facing (K-47).** `bin.ts` reads it as
  an ISO-8601 timestamp and uses it in place of the wall clock for the whole
  command tree. Set it in an e2e test's `env` (through `e2e/utils/okfit.ts`'s
  `runOkfit`) whenever a test asserts on a `stale`-diagnostic or a `log.md`
  date; never document it outside this file.
- **E2E always spawns the built bin, over built siblings.**
  `dist/prod/npm/pkg/bin/okfit.js`, built by the root `vitest.setup.ts`'s
  `globalSetup` before any test file runs: the whole workspace with no tier, the
  e2e tier's packages (`E2E_BUILDS` in `lib/scripts/test-builds.ts`) under
  `OKFIT_TEST_TIER=e2e`. `e2e/utils/okfit.ts`'s `BIN` resolves that
  path from `import.meta.dirname`; no e2e test hand-builds the path itself.
  The built bin imports its workspace siblings by bare `@okfit/*` specifier, and
  every spawn passes `SIBLINGS_IMPORT` (from `lib/test/e2e-siblings.mjs`) ahead of
  the bin. By default that is `lib/test/built-siblings.mjs`, a resolve hook that
  maps `@okfit/<name>` to `packages/<name>/dist/prod/npm/pkg`, so the child runs
  the built siblings with no loader; a missing build throws a build-first
  message, with no source fallback. `OKFIT_E2E_SIBLINGS=source` selects tsx
  instead, for quick iteration with no rebuild of a sibling. The hermetic env
  inherits no `nodeOptions`. `e2e/pty-cleanup.e2e.test.ts` keeps tsx, because it
  spawns a TypeScript driver. `okfit.ts`'s `CHILD_ENGINE_VERSION` is the engine
  version a built child reports (the engine's source `package.json` version, which the build
  stamps, not this process's `0.0.0` source placeholder); assert on it, not on `ENGINE_VERSION`.
- **The pty suite drives the interactive screens (#231).**
  `e2e/pty.e2e.test.ts` runs the built bin under a real pseudo-terminal through
  the system `script` (no dependency): `e2e/utils/pty.ts`'s
  `runPty(args, { cwd, env, cols, rows, steps })` waits for each step's
  `waitFor` text in the ANSI-stripped output, then sends its keys (`KEYS`).
  Always pass `--human` (an agent shell would otherwise detect as an agent).
  The suite is `describe.skipIf(!ptyAvailable)`, so a host without `script`
  skips it. Gotchas: BSD `script` (macOS) rejects Node's socket stdin, so the
  helper pipes keystrokes through `cat`; Ink paints before it attaches its key
  handler, so each send waits 200 ms; the exit code is read from an
  `__PTY_EXIT__:$?` sentinel rather than from `script`. Linux uses
  `script -qfec` (written for CI, not run on macOS). `init` has two screens
  while one profile is registered. The same file proves, with
  `e2e/utils/resolve-tracer.mjs` (`module.registerHooks` writing specifiers to
  `OKFIT_TRACE_FILE`), that `--help` never resolves `ink` or `react`.
  The helper tracks live process groups and kills them on SIGINT, SIGTERM and
  exit, because `detached: true` cuts them off from the terminal's SIGINT
  (#270); `e2e/pty-cleanup.e2e.test.ts` proves it through
  `e2e/utils/pty-hang-driver.ts`.
  The helper has two timeouts and no retry (#457). `startupTimeoutMs`
  (default 30000) bounds the first wait from the spawn: step 1's text, or
  the exit when there are no steps. `timeoutMs` (default 10000) bounds each
  later wait, and the exit after the last step, from the previous match.
  `limitPtyWaits(ms)` also ends every wait within `ms` of the call, across
  all the runs that follow; `pty.e2e.test.ts` and `pty-cleanup.e2e.test.ts`
  call it in `beforeEach` with 5 s less than their test timeout, so a hung
  pty run is reported by the helper before vitest's timeout. A new pty test
  file must call it too. A wait it cuts short says so after its `M ms`.
  Each failure message below is followed by `--- output so far ---` and the
  stripped terminal output, which is the evidence to read first:
  - `exited before step N (text) (exit C)`: the bin ended with code C
    before step N matched. For step 1 the text never appeared. For a later
    step it can be in the output, when the bin ended inside the 200 ms wait
    after the previous match, or when the text arrived before that match was
    made (a match discards everything read so far).
  - `timed out waiting for <text, or the process to exit> after M ms`: that
    wait ran out and the helper killed the process group.
  - `no exit sentinel in pty output`: the pipeline closed without printing
    `__PTY_EXIT__:`, so there is no exit code.

  `e2e/pty-cleanup.e2e.test.ts` also pins the first two messages, the budget
  cut, and which timeout applies to the first step, a later step, the exit
  after the last step and the exit of a run with no steps.
- **The system tier is moved by a preload, never by the bin.** The bin reads
  `/etc/okfit/config.toml` and nothing a user can set moves it. A test that needs a
  system config passes `nodeArgs: ["--import", <utils/systemTier.mjs>]` and names a
  temp directory in `OKFIT_TEST_SYSTEM_TIER`, a variable only that preload reads
  (`e2e/system-tier.e2e.test.ts`).
- **A limit on a child counts real time.** `it.effect` runs on a test clock that stands still, so a limit on that clock never ends a child (#812). `runOkfit`'s `timeout` uses the real clock itself and ends a hung child with `SIGKILL`; `e2e/run-limit.e2e.test.ts` proves it. Any other limit needs `it.live`.
- **E2E is hermetic.** Every e2e test that touches config discovery or XDG
  paths uses `e2e/utils/fixtures.ts`'s `makeSandbox()` for a fresh `HOME`,
  `XDG_CONFIG_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME`, `XDG_DATA_HOME`, and
  passes that sandbox's `env` to `runOkfit` — never the host's own
  environment, and never `extendEnv`.
- **One deliberate exception to the hermetic-sandbox rule
  (dogfood decisions.md F-13).** `e2e/dogfood.e2e.test.ts` is a
  structural smoke check of okfit's own already-committed `okf/` bundle and `.config/okfit.toml`
  at the real repository root (resolved from `import.meta.dirname`,
  never `process.cwd()`) — it is not testing
  config discovery, so it never builds a `Sandbox`. It passes the real
  `PATH`/`HOME` through explicitly (never `...process.env` wholesale)
  plus `NO_COLOR=1`, and, like every other e2e suite here, never invokes
  `okfit init` against the live bundle — only the read-only `validate`
  subcommand and `@okfit/core`'s read-only `Bundle.load`. It asserts exit 0,
  zero errors, a concept-count floor, `project.md` as a `Project`, and index
  completeness -- never warnings, diagnostics, exact totals, or staleness.
  Bundle content is gated by `pnpm okf:check` (#381). It reads the bundle, so it
  is in `OKF_TESTS` (`lib/scripts/test-tiers.ts`): only the `okf` tier runs it,
  through `pnpm ci:okf`, never `e2e`.
- **One packed smoke, everything else on the workspace build.** The many fast cases
  here run the built bin through `runOkfit`; only
  `e2e/packed-install.e2e.test.ts` installs the packed `@okfit/cli` tarballs
  under every available package manager (npm, pnpm and bun, all required in `CI`;
  `PackedInstall`, needs the prod
  build; the `preflight` + `gate` pair skips without it locally and fails under `CI`) and proves the published artifact. `runOkfit`
  defaults `FORCE_COLOR=0` under the caller's env (it beats `NO_COLOR` since
  `@effected/cli-kit` 0.11); the packed suite pins it the same way.
