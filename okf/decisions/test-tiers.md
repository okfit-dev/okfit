---
type: Decision
title: Tests run in tiers chosen by file name and three named lists, and e2e children run built siblings
description: One environment variable, OKFIT_TEST_TIER, selects the fast, e2e, release or okf run; files leave a tier by each project's include and exclude, the okf tier holds the files that read this repository's own okf/ bundle, the Savvy Web bot's lanes run the fast, e2e and okf tiers on a pull request while the release tier keeps its own workflow, each tier builds only what it reads, and e2e children load @okfit/* siblings from their builds through a resolve hook.
status: stable
tags:
  - testing
  - ci
  - dx
sources:
  - id: test-tiers
    resource: ../../lib/scripts/test-tiers.ts
    title: The tier rules and the three named lists
  - id: test-builds
    resource: ../../lib/scripts/test-builds.ts
    title: What each tier builds
  - id: tier-workflow
    resource: ../../.github/workflows/tier-tests.yml
    title: The release tier's job
  - id: bot-lanes
    resource: https://github.com/okfit-dev/okfit/pull/763
    title: "ci: add the dispatch-only silk workflow for the Savvy Web bot"
  - id: test-shards
    resource: ../../lib/scripts/test-shards.ts
    title: The measured seconds per test file and the shard assignment
  - id: built-siblings
    resource: ../../lib/test/built-siblings.mjs
    title: The resolve hook of the e2e children
  - id: issue-639
    resource: https://github.com/okfit-dev/okfit/issues/639
    title: "Tests: split the CI test run into tiers"
  - id: issue-640
    resource: https://github.com/okfit-dev/okfit/issues/640
    title: "Tests: the fact graph's loop fuzz times out on a CI runner"
  - id: issue-556
    resource: https://github.com/okfit-dev/okfit/issues/556
    title: "ci: run CLI e2e tests in their own job against a built CLI instead of tsx spawns"
generated:
  by: okfit/claude-code
  at: 2026-12-27T14:42:28Z
verified:
  - by: human:spencer
    at: 2026-12-10T03:07:45Z
  - by: human:spencer
    at: 2026-12-14T01:58:28Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-23T18:30:05Z
  - by: human:spencer
    at: 2026-12-24T02:21:58Z
  - by: human:spencer
    at: 2026-12-27T15:41:36Z
x-okfit-integrity:
  generated:
    body: be76a178400c3cd8
  verified:
    by: human:spencer
    at: 2026-12-27T15:41:36Z
    content: 4b797d0645066636
---

# Tests run in tiers chosen by file name and three named lists, and e2e children run built siblings

## Context

`ci:test` built every package and then ran every test of every package in one
job. On one pull request the Tests check took 38 minutes, and `@okfit/cli`
alone accounted for an hour of summed project time, `@okfit/engine` for
twenty-two minutes.[^issue-639] The BATS suite takes under a minute, yet the
Shell Tests check took as long as the Vitest run: BATS is a step after Vitest in
the same Silk job.[^issue-639][^test-builds] Every e2e test spawned the built
bin under tsx, because the bin's `@okfit/*` imports resolved to the siblings'
TypeScript source.[^issue-556] The fact graph's loop fuzz, 2000 seeds in one test,
timed out on a CI runner that shared its cores with the suite.[^issue-640]

## Decision

**Tiers by file name and three named lists.** `OKFIT_TEST_TIER` is `fast`,
`e2e`, `release` or `okf`, or unset for a local run. Which file runs in which
tier follows from its name (`*.e2e.test.{ts,tsx}` is an e2e file) and from
three lists in `lib/scripts/test-tiers.ts`: `RELEASE_ONLY_TESTS`, the three
`packed-install.e2e.test.ts` files; `DEPTH_AWARE_TESTS`, the files whose sample
and full runs differ; and `OKF_TESTS`, the files that read this repository's
own `okf/` bundle.[^test-tiers]

- unset: every file, at full depth, after a whole-workspace build.
- `fast`: every file but the e2e, release-only and okf files, at sample depth.
- `e2e`: every e2e file but the release-only and okf ones.
- `release`: the release-only files and the depth-aware files at full depth.
- `okf`: the okf files, at full depth.

**Files leave a tier by each project's `include` and `exclude`.** The Vitest
config reads the rules from the script and gives each project its own selection;
a project with nothing to run under a tier is dropped. The config refuses to
load when a listed file no longer exists, when a file is both release-only and
depth-aware, when an okf file is also in one of those two lists, or when a
depth-aware file is an e2e file, and an unknown tier value, the empty string
included, throws, so a workflow expression that expands to nothing cannot
run a whole suite in a job meant for one tier.[^test-tiers]
`packages/plugin/__test__/testTiers.test.ts` pins the rules.

**The bundle's readers are a tier of their own.** A test that reads this
repository's own `okf/` goes in a file of its own, named in `OKF_TESTS`, so
that every check of the bundle runs as one CI lane and the other lanes run
without `okf/`. A reader left in another tier fails there, or passes without
having looked. `pnpm ci:okf` is that lane's script: it runs
`okf:check`, then builds and runs the `okf` tier whether or not the check
passed, then runs `test:bats:okf` when the tier passed, and fails when any of
the three fails. `pnpm test:okf` runs the tier alone. Nothing scans for a new
reader, so the list is kept by hand: running the `fast` and `e2e` tiers with
`okf/` removed and comparing the test counts is what finds one.[^test-tiers]

The tier holds Vitest files only. The one BATS case that reads the bundle, in
`plugin/__test__/session-start-orientation.bats`, is tagged `okf`: `test:bats`
leaves it out and `test:bats:okf` runs it. It fails, and does not skip, when the
bundle or the okfit CLI is missing, so it cannot pass without having looked.

**The e2e and okf tiers run apart from the fast tier, and the release tier
apart from all three.** The Savvy Web bot plans a pull request's checks from the recipe
`npm-library@1` and dispatches `.github/workflows/silk.yml` on `main` once per
lane. The lanes run side by side, so they cost the slowest and not their sum:
`Quality` (Conventional Commits, PR Title, DCO, Markdown, Code Quality),
`Build` (`ci:build`), `Shell Tests` (`test:bats`, with no build before it),
`Test` 1 to 3 (`ci:test --shard=i/3`), `E2E` 1 to 3
(`ci:test:e2e --shard=i/3`) and the OKF lane (`ci:okf`), the one lane that runs
okfit's checks of `okf/`. The shard counts are recipe settings the bot holds,
not this repository. The bot reports one summary check, `Savvy Web`, and also
runs the recipe on each push to `main`; those runs fill the shared Turbo cache.
The `Build` lane type-checks
every package, test files included, and builds it, which the tiers do not do
because `fast` builds only the engine and `e2e` only the bins and their
closure.[^bot-lanes]

The recipe takes `okf/` out of the checkout of every lane but `Quality` and the
OKF lane (`ignore: ["okf/**"]`), and a push that changes only `okf/` lets the
other lanes keep their earlier pass.

**Shards are balanced by measured time.** Vitest's own `--shard` splits the
files into equal counts by a hash of their path, and a few dozen files take most
of the time, so its shards differ by a factor of three. The sequencer in
`lib/scripts/test-sequencer.ts` instead gives each file, slowest first, to the
shard with the least time so far, and starts each shard's slowest file first. A
run without `--shard` keeps Vitest's order. The seconds are the table in
`lib/scripts/test-shards.ts`: the files that took 20 or more on CI, every other
file counting as one. Refresh it from the per-file times of a recent CI run when
the lanes of a tier have grown uneven. A wrong or missing number costs time and
never a test; a listed file that no longer exists fails
`packages/plugin/__test__/testShards.test.ts`.[^test-shards]

`ci:test:release` is the `Release Tests` job of
`.github/workflows/tier-tests.yml`. It runs only on the release pull request
(`changeset-release/main`) and on dispatch, and reports as skipped on other pull
requests; the bot does not run it yet.[^tier-workflow] The old release
workflow (`release.yml`), which ran its own serial validation as well, is gone:
the bot replaces it.[^bot-lanes] The Silk App makes the release pull request
([pnpm Plugin](../modules/pnpm-plugin.md#catalog-sync)).

**Each tier builds only what it reads.** `lib/scripts/test-builds.ts` names the
packages: `fast` builds what its non-e2e tests read from `dist` (the engine, for
`boundaries.test.ts`); `e2e` builds the packages whose bins the e2e files spawn
and their `@okfit/*` dependency closure; `okf` builds the `okfit` and
`okfit-mcp` bins and what they load (`OKF_BUILDS`), and a test fails when one of
its files reads a build outside that list; unset and `release` build the whole
workspace, because the packed-install tests pack several packages.
`vitest.setup.ts` runs the tier's build. A guard test fails when a non-e2e test
file builds a path to `dist/prod` from its own location (`import.meta`), itself
or through a module it imports, and is not named there, and when an e2e module
does and its package is not in the e2e list, so a missing entry cannot pass on a
machine that built earlier and fail on a clean runner. It sees only that shape:
a test that finds a build another way is added to the lists by hand.[^test-builds]

**Depth-aware tests read one variable.** The config sets `OKFIT_TEST_DEPTH` from
the tier (`sample` under `fast`, `full` otherwise), and tests read it through
`packages/engine/__test__/utils/testDepth.ts`. The depth-aware tests are the
runner's three fuzzes over random events: two compare it with a scan of every
check, over one root and over two, and one with an engine that has no history
(`runnerFresh.test.ts`). Each walks its seeds counting up from
1, so a sample is the first seeds of the full run and a seed in a failure message
names the same case at either depth. The fact graph's own loop fuzz lives in the
kit's `@effected/facts` package. A test that reads the depth must be named in
`DEPTH_AWARE_TESTS`.

**E2E children run the built siblings.** [The programs are bundled](programs-are-bundled.md), so a child finds its siblings inside the bin; the hook below still serves the library entries. Every e2e child preloads
`lib/test/built-siblings.mjs`, a resolve hook that maps `@okfit/<name>` to
`packages/<name>/dist/prod/npm/pkg`. It has no source fallback: a missing build
throws a message that says to build first. `lib/test/e2e-siblings.mjs` is the
shared switch, and `OKFIT_E2E_SIBLINGS=source` selects the old tsx spawn for
quick local iteration. The pty cleanup suite keeps tsx because it spawns a
TypeScript driver.[^built-siblings]

## Alternatives rejected

- **One job with everything.** It is the shape that took 38 minutes and made the
  loop fuzz time out, and it makes every pull request pay for the tests that gate
  only a release.[^issue-639]
- **A tag filter.** Selecting by tag would stop the `fast` run being a full run
  of the files it keeps. Each tier is a different set of files through
  `include` and `exclude`, and nothing in a file's content moves it between
  tiers.
- **A packed install per e2e run.** Installing the packed CLI for every e2e file is
  the other way the issue offered to give the children real code.[^issue-556] The
  packed artifact is proven by the three packed-install files, which run in the
  release tier; the other e2e files spawn the workspace's own build, through the
  hook, with no install step.
- **A custom export condition in the source manifests.** The hook maps the
  `@okfit/*` imports of the e2e children alone and leaves every source
  `package.json`, and the way the rest of the workspace resolves siblings to
  source, as they are.

## Consequences

- A new e2e file is named `*.e2e.test.ts` and carries the `e2e` module tag, which
  also gives it the longer timeouts and the CI retries.
- A non-e2e test file that builds a path to `dist/prod` from `import.meta`, itself
  or through a module it imports, is named in `FAST_BUILD_READS` in
  `lib/scripts/test-builds.ts`.
- A file that only a release should run, or whose depth changes what it checks, is
  added to `RELEASE_ONLY_TESTS` or `DEPTH_AWARE_TESTS` in
  `lib/scripts/test-tiers.ts`.
- A test that reads this repository's own `okf/` goes in a file of its own,
  added to `OKF_TESTS` in the same script. A BATS case that does is tagged
  `okf`; `test:bats:okf` searches every BATS file under `plugin/__test__/` for
  the tag.
- A new package whose bin an e2e file spawns, or a new `@okfit/*` dependency of one,
  is added to `E2E_BUILDS` in `lib/scripts/test-builds.ts`; a test fails when the
  list misses a package in the bins' dependency closure.
- A new package with tests is collected only once it is listed in `PROJECTS` in
  `lib/scripts/test-tiers.ts`.
- An e2e child needs the siblings built. After editing a sibling, rebuild it, or
  set `OKFIT_E2E_SIBLINGS=source` for the run.

[^test-tiers]: `lib/scripts/test-tiers.ts`
[^test-builds]: `lib/scripts/test-builds.ts`
[^tier-workflow]: `.github/workflows/tier-tests.yml`
[^bot-lanes]: <https://github.com/okfit-dev/okfit/pull/763>
[^test-shards]: `lib/scripts/test-shards.ts`
[^built-siblings]: `lib/test/built-siblings.mjs`
[^issue-639]: `issue 639`
[^issue-640]: `issue 640`
[^issue-556]: `issue 556`
