---
type: Decision
title: Markdown outside the bundles is linted only where the project's config asks
description: "[markdown] files in the project's own config names Markdown files outside every bundle. okfit lint, its --fix and the language server judge them by the markdown rules only, as files of kind file; without the key nothing changes. lint_text judges a text in hand by the same rules."
status: draft
tags:
  - architecture
  - config
  - docs
  - dx
sources:
  - resource: ../../packages/engine/src/repository/files.ts
    title: Which files are listed, and by whom.
  - resource: ../../packages/engine/src/repository/lint.ts
    title: The pure evaluator every front end shares.
  - resource: ../../packages/engine/src/repository/fix.ts
    title: The fixes, confined to the project root.
  - resource: ../../packages/engine/src/config/set.ts
    title: What drops the keys from a config that is not the project's.
  - resource: ../../packages/mcp/src/tools/lintText.ts
    title: The tool that judges a text.
  - resource: https://github.com/okfit-dev/okfit/issues/740
    title: The ticket for the files.
  - resource: https://github.com/okfit-dev/okfit/issues/753
    title: The ticket for the text.
generated:
  by: okfit/claude-code
  at: 2026-12-23T23:37:37Z
x-okfit-integrity:
  generated:
    body: c956c1687ac66781
---

# Markdown outside the bundles is linted only where the project's config asks

## Context

okfit has the markdown rules, their levels per file, the suppression comments and the fixes, for the files of a bundle. A
project's README and `docs/` need the same rules, and a second linter with a second config is what people use today. okfit is
a tool for bundles, though: nobody who runs it over one expects it to start judging the rest of the repository.

## Decision

**The project's config opens the scope.** `[markdown] files` is a list of globs relative to the project root and `exclude`
takes files out again. Without `files` there is no scope: nothing is listed, and git is not asked. Only the project's own file and
its local overlay may hold the keys. In a mounted bundle's config or a user-level one they are dropped and reported as
`config-misplaced-key`, since [a bundle's config governs its own files](config-authority.md) and a user's file must not
change what a repository's check says. A profile cannot declare them either.

**What is in it.** Files named `.md`, `.markdown` or `.mdx` below the project root that a glob selects, less those in a
bundle root, in a declared checkout, in `.git` or in `node_modules`. In a repository git lists the files, tracked and untracked
but not ignored. Elsewhere a walk does, entering only a directory a glob can match and stopping with a failure at a depth cap.
No link is followed or listed. A listing that fails ends the run with exit `3`: a shorter list would read as a clean report.

**Every such file is of kind `file`,** an `index.md` included, so `[overrides.<id>] kinds = ["file"]` sets levels and rule
settings for all of them. The levels are the project's config's.

**Only the `markdown/*` rules run,** with the suppression comments and the findings about those. A file outside a bundle is no
concept: no front matter, link or secret check runs on it.

**One evaluator, pure over the text.** The engine judges a text with the same checks the graph runs, with no disk and no git.
The command line, the fixes, the editor's buffers and `lint_text` all ask it.

**Only `okfit lint` reports the files.** `validate`, `validate_bundle` and the plugin's hook are about bundles. The findings come under a
heading of their own after the bundles, and in JSON without a `bundle`, with a `repository` key that says how many files were
read and which could not be. A file that is over 1 MiB, unreadable or unparsable is named and does not change the exit code.
A target may be a path or a glob of such files; when all are, no bundle is run. `--bundle` leaves the scope out.

**`--fix` writes them with [the one writer](fixes-on-diagnostics.md),** confined to the project root instead of a bundle's, with the same
refusals. A file outside the scope is never written.

**The language server judges open documents only,** as a keystroke changes them. It asks which files are in the scope on
open, on save, on a watched change and when a folder's set is resolved, never on a keystroke. A Markdown file outside the bundles and the scope still gets nothing.

**`lint_text` takes a text and gives findings.** `path` says which file it is meant for and picks the rules; it is never read. The
text has a size limit, as has the number of findings. The answer says how many rules are on, since no finding from no rule is
no news. A message can quote the text, so when the text holds a secret the messages come from a run over the text with the secret
crossed out. The path need not be in the scope: asking for a text is asking for it to be judged.

## Alternatives rejected

- **A pseudo-bundle at the project root in the fact graph.** Every bundle-level check, signal and report would have needed an
  exception for a root that is no bundle, to save parses that a file read once per run does not repeat.
- **A default such as `README.md` and `docs/**`.** An upgrade would add findings to repositories that never asked.
- **A command of its own.** The rules, levels, comments and fixes are `lint`'s, and CI would need a second step.
- **Asking git nothing under `--skip-provenance`.** The list would then hold ignored files, and the same command would judge
  other files with the flag than without.
- **A write tool for these fixes over MCP.** [The server writes only the migration's fixes](mcp-writes-only-safe-fixes.md); an agent that
  has the text can edit it.

## Consequences

- With a scope declared, `override-unmatched` judges only the globs that lie under the bundle's directory, so a mistyped glob
  meant for repository files is not reported.
- A dot directory is selected only by a glob that names it, such as `.github/**`.
- `private-concept-named` keeps its own list of files and does not read the scope.
- A project whose own bundle is declared and absent fails as before, whatever the scope holds.
