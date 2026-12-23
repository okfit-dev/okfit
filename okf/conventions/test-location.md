---
type: Convention
title: Tests live in __test__/, never in src/
description: Every package's tests sit under __test__/; nothing under src/ is a test file.
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-23T12:30:39Z
tags:
  - testing
stale_after: "2027-03-23T00:00:00Z"
x-okfit-integrity:
  generated:
    body: a3a5ca7414e38358
---

# Tests live in __test__/, never in src/

## Rule

Every package's tests sit under `__test__/`, never under `src/` (root
`CLAUDE.md:60`). This applies uniformly across the workspace, including the
okfit agent plugin's own BATS suite (`plugin/__test__/*.bats`).

## Adding a test file

Where a file sits and what it is called decides which tier runs it (see [Tests
run in tiers](../decisions/test-tiers.md)):

- An e2e file is named `*.e2e.test.ts` (or `.tsx`) and carries the `e2e` module
  tag. The `e2e` tier runs it, unless it is listed as release-only or as an
  `okf` file (below); the `fast` tier does not.
- A test that is not an e2e file and builds a path to `dist/prod` from
  `import.meta`, itself or through a module it imports, is named in
  `FAST_BUILD_READS` in `lib/scripts/test-builds.ts`, so the `fast` tier builds
  the package it reads. A guard test in `@okfit/plugin` fails when it is missing.
- A file that only a release should run, or whose depth changes what it checks,
  is added to `RELEASE_ONLY_TESTS` or `DEPTH_AWARE_TESTS` in
  `lib/scripts/test-tiers.ts`.
- A test that reads this repository's own `okf/` goes in a file of its own,
  added to `OKF_TESTS` in `lib/scripts/test-tiers.ts`: it belongs to the `okf`
  tier. The bot's recipe for this repository has `ignore: ["okf/**"]`, so the
  Build, Shell Tests, Test and E2E lanes have no `okf/` Markdown in their
  checkout, while the Quality and OKF lanes see every file. A reader left in
  another tier fails there or, if it skips on a missing file, passes for want of
  input. Nothing scans for a reader that is not listed. A BATS case that reads
  the bundle is tagged `okf` instead, and `test:bats:okf` runs it.

## Why

Keeping `src/` test-free means the published `dist/prod` output
never carries test-only code, and keeps each package's own
`__test__/CLAUDE.md` the one place to look for that package's test
conventions rather than scattering them next to the implementation (root
`CLAUDE.md:50`).

## Where stated

`packages/core/CLAUDE.md:127` (`@effect/vitest`, `@effected/memfs`, fixtures
under `__test__/fixtures/`); `packages/cli/CLAUDE.md:265,315` (tests live in
`__test__/`, never in `src/`); `packages/profiles/CLAUDE.md:55` (same rule,
package-specific `__test__/CLAUDE.md`).

## Enforcement

Not mechanically enforced today — unlike the process-boundary convention
(`cli-process-reads.md`), which is backed by a real test, this
one is a code-review convention so far.
