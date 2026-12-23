---
type: Runbook
title: Mount bundles in CI
description: "Give a CI job git access to the repositories whose bundles a project mounts, run okfit bundles mount, then okfit validate; a job without access sees the mounts as unavailable, exits 0 and validates what is present."
status: draft
tags:
  - ci
  - bundle
sources:
  - resource: ../../packages/cli/src/commands/bundles.ts
    title: The bundles mount command and its exit codes.
generated:
  by: okfit/claude-code
  at: 2026-12-23T20:56:09Z
x-okfit-integrity:
  generated:
    body: 143c8307f0f3d160
---

# Mount bundles in CI

## Trigger

A continuous integration job (or any fresh clone) validates a project that
declares `[checkouts.<name>]` tables with `kind = "submodule"` or `kind =
"clone"`, and some of those repositories are private. See [mount
pins](../decisions/mount-pins.md) for what `mount` does and does not move.

## Steps

1. Check out the project. Do not rely on the checkout step to initialise
   submodules; `okfit bundles mount` does that for the checkouts the config
   declares, at the pinned commit.
2. Give git access to the knowledge repositories, in the job's own git config
   (not in the project's files and not in a checkout's local config, which
   okfit would skip as `local-config`). okfit compares a checkout's origin as
   written in its config, so a global rewrite and a credential helper both work
   for `mount` and `update`; a credential helper is the more robust form. Either
   rewrite the base URL with a token:

   ```bash
   git config --global url."https://x-access-token:${KNOWLEDGE_TOKEN}@github.com/".insteadOf "https://github.com/"
   ```

   or install a credential helper that supplies the token for the host. Keep the
   token in the CI system's secret store and never write it into `okfit.toml`:
   a `--url` that carries a credential is refused for the project config.
3. Run `okfit bundles mount`. It makes each declared, managed checkout present;
   a submodule stays on its pinned commit. Read its output: each checkout is
   `mounted`, `cloned`, `unchanged`, `skipped <reason>` or `unavailable <git's
   line>`.
4. Run `okfit validate`. It validates every present bundle and the references
   between them.

For a job that runs a review agent, [Run a review agent in CI over mounted
bundles](review-agents-in-ci.md) says which bundles to mount and what to tell it.

## A job without access

When the token is absent or lacks access, git refuses the clone or fetch and
`okfit bundles mount` reports `unavailable <name>: <git's line>` for that
checkout and exits 0. The checkout stays not mounted, and `okfit validate` runs
on the bundles that are present: a not-mounted bundle is a note, and a reference
into it is `reference-not-mounted`, never an error (see [A missing mount is not
mounted](../decisions/missing-mounts.md)). A pull request from a fork gets this
result without any special step.

## Observable end state

- With access: `okfit bundles mount` exits 0 and prints each checkout as
  present; `okfit bundles` (no flags, offline) lists it as `present`; `okfit
  validate` reports on every bundle of the set.
- Without access: `okfit bundles mount` exits 0 with `unavailable` rows,
  `okfit validate` reports only the present bundles.
- Exit `1` means a git failure other than a refusal by the remote; exit `64`
  means a config or usage error, including a checkout that can never be
  mounted as declared (an `invalid` row: every other checkout was still
  processed, so a job fails on it and still passes on `unavailable`; see [CLI
  exit codes](../decisions/cli-exit-codes.md)).
