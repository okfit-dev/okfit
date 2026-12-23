---
type: Limitation
title: Secrets are not checked on macOS
description: "@betterleaks/sdk 2.0 has no macOS build, so okfit on a Mac reports that secrets were not checked, and only a run on Linux finds one."
x-okfit-bounds: ../interfaces/okfit-config-schema.md
tags:
  - security
  - compat
sources:
  - resource: ../../packages/engine/src/secrets/betterleaks.ts
    title: How a missing build is told from another failure.
  - resource: https://github.com/github/advisory-database/issues/12684
    title: Betterleaks's appeal against the advisories on its macOS packages.
status: draft
generated:
  by: okfit/claude-code
  at: 2026-12-23T21:16:19Z
x-okfit-integrity:
  generated:
    body: e396cf567b629bcf
---

# Secrets are not checked on macOS

## Condition

okfit runs on a Mac, with `secret_detected` not `off`.

## Symptom

`okfit lint` and `okfit validate` print `secrets: not checked (Betterleaks has no build for this platform)` on
stderr and exit as they would without it. `okfit context` lists the check as `unavailable`, and the editor says so on the bundle.
With `--require-secrets` the exit code is 1.

## Why it is acceptable, and what would fix it

GitHub's advisories flag early versions of the macOS packages as malware. Betterleaks disputes them and has
paused publishing for macOS until its appeal is answered, so there is no macOS package of 2.0. okfit does not fall back to the command-line tool, since two scanners could disagree.

Run `okfit lint --require-secrets` in CI on Linux. Nothing in okfit has to change when the packages appear: an
install that finds one uses it.

The VS Code extension's bundled server cannot carry the scanner on any platform, because it is a native file. It says the SDK is
not installed, above the tree when the project has one bundle and in the bundle's tooltip otherwise. A workspace that has `@okfit/plugin` or `@okfit/lsp`, and the SDK, installed runs its own server, which uses the scanner where there is a build.
