---
type: Decision
title: Betterleaks alone judges secrets, by the project's rules in every bundle
description: "okfit has no security rules of its own: one check, secret-detected, runs Betterleaks in process over a bundle's files. The project's Betterleaks config scans every bundle, a trusted mounted bundle's own config can only add findings, and a run that could not scan says so."
status: draft
tags:
  - security
  - config
  - architecture
sources:
  - resource: ../../packages/engine/src/secrets/scanner.ts
    title: Which config scans which bundle, and the state of each scanner.
  - resource: ../../packages/engine/src/secrets/betterleaks.ts
    title: The one file that loads the SDK, and the options it is given.
  - resource: ../../packages/engine/src/secrets/describe.ts
    title: What is said when secrets were not checked.
  - resource: ../../packages/engine/__test__/secrets/mounted.test.ts
    title: What a mounted bundle can and cannot change.
  - resource: https://github.com/okfit-dev/okfit/issues/432
    title: The ticket for the check.
  - resource: https://github.com/okfit-dev/okfit/issues/602
    title: The ticket for mounted bundles.
generated:
  by: okfit/claude-code
  at: 2026-12-23T17:53:41Z
x-okfit-integrity:
  generated:
    body: a5ce5045455a15f5
---

# Betterleaks alone judges secrets, by the project's rules in every bundle

## Context

A knowledge bundle is prose that people and agents paste into, and it is often mounted into other repositories. A token in it
spreads. An earlier plan gave okfit a security posture (levels such as public and private) and detectors of its own. A team
that cares about secrets already has a Betterleaks config, or can have one that serves okfit, CI and its other scans, so a
second model would only disagree with the first.

## Decision

- **One check, no okfit detectors.** The `secrets` check has one code, `secret-detected`, `error` by default whatever the
  confidence of the finding. It runs Betterleaks through its Node SDK, in process, and never the command-line tool. It reads
  the text of each file, so it covers frontmatter, code blocks, indexes and unsaved text in the editor.
- **The project's config is `.config/betterleaks.toml`, else `betterleaks.toml`, at the project root.** With neither, the
  SDK's built-in rules apply. It needs no grant, as `okfit.toml` needs none: it holds rules, not code.
- **The project's rules scan every bundle, a mounted one included.** This is the one exception to [a bundle's own config
  governs validation](config-authority.md). Who may put a secret in front of this project's agents is the project's question.
  The project's `[lint]` and `[overrides]` set the level there too.
- **A mounted bundle can only add.** Its own Betterleaks config is read when its checkout is `trusted`, and its findings join
  the project's, one for one place. It can raise the level and not lower it. An allow marker in its files is not obeyed by the
  project's scan, because the bundle's author wrote it.
- **Suppression is Betterleaks's.** Its allow marker and allow-lists work inside the scan that reads them. An
  [okfit-disable comment](suppressions.md) cannot cover `secret-detected`.
- **A value is never repeated.** A finding is the rule's id and a place. okfit does not read the matched text, and does not
  show the SDK's error text, which can quote a config.
- **Nothing is sent anywhere.** The SDK's `validate` and `analyze` options, which send a credential to its provider, are never set.
- **Not checked is never clean.** The SDK is an optional dependency with no build for some platforms, macOS among them. Where it
  does not load, or a config is refused or has no rules, `okfit lint`, `okfit validate`, `okfit context`, the editor and the MCP
  server say so with the reason. `--require-secrets` makes it an exit code, for CI.

## Alternatives rejected

- **A posture and okfit's own detectors.** Two rule sets for one question, and okfit would have to keep up with every provider's token shape.
- **The command-line tool.** It needs a binary on the machine, a process per run and a file on disk, so unsaved text could not be scanned.
- **A mounted bundle judged by its own config alone.** The bundle could then switch off the check that protects the project that mounts it.
- **A required dependency.** An install would fail, or carry 49 MB, on machines where the scanner cannot run.
- **Failing the run when secrets were not checked.** Every contributor on a Mac would fail; CI is where it can be required.

## Consequences

A mounted bundle can fail in one project and pass in another, by design, for this code only. Its own repository should run okfit
with its own config, where the finding can be fixed.

On a Mac the check says it did not run, so CI on Linux is what finds a secret ([measured cost](../measurements/betterleaks-sdk.md)).
Hiding secrets in what the MCP server returns, and stopping a commit that holds one, are separate work.
