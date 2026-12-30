---
type: Decision
title: Betterleaks alone judges secrets, by the project's rules in every bundle
description: "okfit has no security rules of its own: one check, secret-detected, runs Betterleaks in process over a bundle's files. The project's Betterleaks config scans every bundle, a trusted mounted bundle's own config can only add findings, and a run that could not scan says so."
status: stable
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
  at: 2026-12-30T18:44:08Z
x-okfit-integrity:
  generated:
    body: be6e3eaf1441be94
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: d1b9a5512b0c26f2
    resources:
      '../../packages/engine/src/secrets/scanner.ts': d5e2285f70359d6a
      '../../packages/engine/src/secrets/betterleaks.ts': 626691bb7da315ac
      '../../packages/engine/src/secrets/describe.ts': abcb6a044dfd8b26
      '../../packages/engine/__test__/secrets/mounted.test.ts': f25bd1d003e12c69
verified:
  - by: human:spencer
    at: 2026-12-23T20:32:27Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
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
- **A bundle from another repository can only add.** Its own Betterleaks config is read when its checkout is `trusted`, and its findings join
  the project's, one for one place. It can raise the level and not lower it. An allow marker in its files is not obeyed by the
  project's scan, because the bundle's author wrote it. Nor can its author hide a file by its name: the built-in rules pass over
  some paths, and okfit scans those files again without the path. A second bundle in the project's own repository is the
  project's: its own `okfit.toml` sets the level and its markers are obeyed.
- **A secret is stopped where it would last.** `okfit sync --staged` refuses a commit that would take one in, since a commit
  stays in history, and [the MCP server masks one](../interfaces/okfit-mcp.md#masked-secrets) in the concept text it returns,
  since a transcript is kept too. Both read by the check's own rules and level.
- **Suppression is Betterleaks's.** Its allow marker and allowlists work inside the scan that reads them. An
  [okfit-disable comment](suppressions.md) cannot cover `secret-detected`.
- **A value is never repeated.** A finding is the rule's id and a place. okfit does not read the matched text, and does not
  show the SDK's error text, which can quote a config.
- **Nothing is sent anywhere.** The SDK's `validate` and `analyze` options, which send a credential to its provider, are never set.
- **The user installs the SDK.** It is an optional peer dependency of the engine, so `@betterleaks/sdk` goes beside okfit in the
  project that wants the check ([why, and what to watch for](../limitations/betterleaks-sdk-install.md)).
- **Not checked is never clean.** The SDK has no build for some platforms, macOS among them. Where it is missing or does not load, or a config is refused or has no rules, `okfit lint`, `okfit validate`, `okfit context`, the editor and the MCP
  server say so with the reason. `--require-secrets` makes it an exit code, for CI.

## Alternatives rejected

- **A posture and okfit's own detectors.** Two rule sets for one question, and okfit would have to keep up with every provider's token shape.
- **The command-line tool.** It needs a binary on the machine, a process per run and a file on disk, so unsaved text could not be scanned.
- **A mounted bundle judged by its own config alone.** The bundle could then switch off the check that protects the project that mounts it.
- **A dependency, required or optional.** Release 2.0.3 lists macOS packages that were never published, and npm's `npm ci` and Yarn
  fail on that even for an optional dependency, so everyone who installs okfit would be hit, whether they want the check or not.
- **Masking everything okfit prints.** It would take a record of every flagged text and a pass over each message, hover and span,
  for a leak nobody has seen: a finding never quotes the value. The question is open again if that happens.
- **Failing the run when secrets were not checked.** Every contributor on a Mac would fail; CI is where it can be required.

## Consequences

A mounted bundle can fail in one project and pass in another, by design, for this code only. `--require-secrets` asks that each bundle was
scanned, not that every file counts: an override that sets `secret_detected = "off"` for some files is the project's own choice. Its own repository should run okfit
with its own config, where the finding can be fixed.

On a Mac the check says it did not run, so CI on Linux is what finds a secret ([measured cost](../measurements/betterleaks-sdk.md)).
Hiding secrets in what the MCP server returns, and stopping a commit that holds one, are separate work.
