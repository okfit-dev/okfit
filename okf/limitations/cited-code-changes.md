---
type: Limitation
title: Some changes to cited code are seen late or not at all
description: "okfit compares a cited file with what it was at the last verification, but a cited directory is not compared, a commit in one repository does not check concepts in another, and the editor sees a code edit only at its next check."
x-okfit-bounds: ../interfaces/integrity-frontmatter.md
tags:
  - architecture
sources:
  - resource: ../../packages/engine/src/cited/files.ts
    title: readCited takes regular files only.
  - resource: ../../packages/engine/src/checks/engineChecks.ts
    title: The cited-code check does not run on an edit event.
  - resource: https://github.com/okfit-dev/okfit/issues/722
    title: The design question.
generated:
  by: okfit/claude-code
  at: 2026-12-27T17:55:11Z
status: stable
x-okfit-integrity:
  generated:
    body: 5f5d9234fef3b748
  verified:
    by: human:spencer
    at: 2026-12-27T18:21:11Z
    content: 86679d89ab566b75
    resources:
      '../../packages/engine/src/cited/files.ts': 5c33ed4a1ab7f895
      '../../packages/engine/src/checks/engineChecks.ts': 2be79e4e2929b9e9
verified:
  - by: human:spencer
    at: 2026-12-27T17:35:02Z
  - by: human:spencer
    at: 2026-12-27T18:21:11Z
---

# Some changes to cited code are seen late or not at all

## Condition

A concept that a human verified cites code that then changes, in one of these ways:

- The concept cites a directory, not a file.
- The code is in one repository and the concept in another.
- The code is edited in VS Code while the concept is open.
- The version that was verified was never committed.

## Symptom

- **A directory.** Nothing is recorded and nothing is reported, whatever changes inside it. The same holds for a glob.
- **Two repositories.** `okfit sync --staged` in the code's repository says nothing about the concepts elsewhere that cite the code. `resource-changed` appears when `okfit validate` next runs where the bundle is.
- **The editor.** The extension watches Markdown and config files, not code. The finding appears when a concept of the bundle is next opened or saved, or on the refresh command. The finding compares files as saved, not an unsaved buffer.
- **No commit has the version.** `okfit verify` compares with the last commit before the verification instead, and says so. The patch can then show changes the person had already seen.

## Why this is acceptable

The signal is advice at `info`, and `okfit validate` always reads the files as they are. A digest of a directory would change with every file in it, so it would be true all the time and tell nobody anything. Watching every file of a workspace would cost far more than a hint is worth.

## What to do

- Cite the files that matter, not their directory.
- Run `okfit validate` in the repository that holds the bundle, for example in its CI.
- Run `okfit query list --code-changed` for the list.
