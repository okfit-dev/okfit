---
type: Limitation
title: A project that adds the Betterleaks SDK can fail to install with npm ci or Yarn
description: "@betterleaks/sdk 2.0.3 lists macOS packages that are not on npm, so npm ci (npm 11 and 12) and Yarn fail in a project that adds it; pnpm works. okfit does not install it, so a project without it is not affected."
x-okfit-bounds: ../modules/engine.md
tags:
  - security
  - deps
  - compat
sources:
  - resource: ../../packages/engine/package.json
    title: The SDK as an optional peer dependency.
  - resource: https://github.com/github/advisory-database/issues/12684
    title: Betterleaks's appeal against the advisories on its macOS packages.
status: draft
generated:
  by: okfit/claude-code
  at: 2026-12-23T21:16:19Z
x-okfit-integrity:
  generated:
    body: 28819524fb230ecf
---

# A project that adds the Betterleaks SDK can fail to install with npm ci or Yarn

## Condition

A project adds `@betterleaks/sdk` 2.0.3 to have okfit check for secrets, and installs with npm 11 or 12, or Yarn.

## Symptom

`npm install` works, then `npm ci` stops with `Missing: @betterleaks/sdk-darwin-arm64@ from lock file`. Yarn 1
says `Couldn't find any versions for "@betterleaks/sdk-darwin-x64"`, and Yarn 4 `YN0082`. Measured on 2026-12-23. pnpm, npm 10 and
Bun install it.

## Why it is acceptable, and what would fix it

The SDK lists its two macOS packages as optional dependencies, and they are [not published](secrets-on-macos.md).
As a dependency of okfit it would break every okfit install of those clients, so the engine names it as an optional peer: nothing
installs it, and okfit says `the Betterleaks SDK is not installed` until the project adds it.

With npm, install it in the CI job that checks for secrets, after `npm ci`:
`npm install --no-save @betterleaks/sdk@2.0.3`. The limit goes when the packages are published. okfit could then depend on the SDK itself.
