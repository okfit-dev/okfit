---
type: Decision
title: Markdown outside the bundles is linted only where the project's config asks
description: "[markdown] files in the project's own config names Markdown files outside every bundle. okfit lint, its --fix and the language server judge them by the rules that are true of any Markdown file, as files of kind file; without the key nothing changes. lint_text judges a text in hand by the same rules."
status: stable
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
  at: 2026-12-30T18:44:08Z
x-okfit-integrity:
  generated:
    body: c37f3d453b55d4e4
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 802737e609889d98
    resources:
      '../../packages/engine/src/repository/files.ts': 40322e58786df9ca
      '../../packages/engine/src/repository/lint.ts': 3f95a88312c43688
      '../../packages/engine/src/repository/fix.ts': 4d5b9af9b0333ccf
      '../../packages/engine/src/config/set.ts': bb07e116be7e1efe
      '../../packages/mcp/src/tools/lintText.ts': 43a3ce81cf51ad7c
verified:
  - by: human:spencer
    at: 2026-12-24T02:23:16Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# Markdown outside the bundles is linted only where the project's config asks

## Context

okfit has the Markdown rules, their levels per file, the suppression comments and the fixes, for the files of a bundle. A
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

The walk is also what a project gets when git is not installed and no `.git` is above it. It enters neither a directory that one glob of `exclude` omits whole nor another repository. With a `.git` above, a missing git is a failure, since what is ignored cannot be known. Globs that cannot be compiled together are a failure too. A project directory that git ignores gives no file, and the report says that this is why.

A bundle's root is known on disk by its own spelling as well as the config's, so on a disk that ignores case `path = "KB"` still holds the files of `kb`, and a read-only one is never written.

**Every such file is of kind `file`,** an `index.md` included, so `[overrides.<id>] kinds = ["file"]` sets levels and rule
settings for all of them. The levels are the project's config's.

**Only the checks that are true of any Markdown file run:** the `markdown/*` rules and [`hard-wrapped-paragraph`](../interfaces/okfit-config-schema.md#hard_wrapped_paragraph), with the suppression comments and the findings about those. A check says so itself, with `documents: "all"`. A file outside a bundle is no concept: no frontmatter, link or secret check runs on it.

**One evaluator, pure over the text.** The engine judges a text with the same checks the graph runs, with no disk and no git.
The command line, the fixes, the editor's buffers and `lint_text` all ask it.

**Only `okfit lint` reports the files.** `validate`, `validate_bundle` and the plugin's hook are about bundles. The findings come under a
heading of their own after the bundles, and in JSON without a `bundle`, with an `outside` key that says how many files were
read and which could not be. A file that is over 1 MiB, unreadable or unparsable is named and does not change the exit code.
A target may be a path or a glob of such files; when all are, no bundle is run. `--bundle` leaves the scope out.

**`--require-secrets` never passes for these files.** It asks that everything was checked for secrets, and they are not. With only such files in the run it is a usage error, before anything is written. Beside a bundle, stderr says that they were not checked.

**`--fix` writes them with [the one writer](fixes-on-diagnostics.md),** confined to the project root instead of a bundle's, with the same
refusals. A file outside the scope is never written.

A file that is gone by its write is refused and the rest go on. A write that fails comes after the bundles were written, so the run still reports, carries the failure in `lint_fixes.outside.failed` and exits `3`.

**Over MCP `apply_lint_fixes` with `outside: true` writes the same fixes** to the same files, and no other ([one tool per kind of change](mcp-writes-only-safe-fixes.md)).

**The language server judges open documents only,** as a keystroke changes them. It asks which files are in the scope on
open, on save, on a watched change and when a folder's set is resolved, never on a keystroke. A Markdown file outside the bundles and the scope still gets nothing.

Of several workspace folders over a file, the bundle of any wins, then the nearest project whose scope takes the file in. A document that comes into a bundle, or leaves one, has the findings of its new place without an edit. A buffer over the size the command line reads is left alone, as the file would be. The VS Code client attaches to `.mdx` and `.markdown` files by name, since an editor may give them another language.

**`lint_text` takes a text and gives findings.** `path` says which file it is meant for and picks the rules; it is never read. The
text has a size limit, as has the number of findings. The answer says how many rules are on, since no finding from no rule is
no news. A message can quote the text, so when the text holds a secret the messages come from a run over the text with the secret
crossed out, and none is quoted when the scanner still finds one in that text. The path has a length limit, and may not hold a `..` between slashes or backslashes. The path need not be in the scope: asking for a text is asking for it to be judged.

**A project's own rules judge the same files.** `[markdown.custom_rules.<id>]` names a module of [rules the project wrote](../interfaces/okfit-config-schema.md#markdowncustom_rulesid) and the files they judge, by globs relative to the project root. They run on the project's own bundle and on the files of this scope, never on a mounted bundle, whose files another repository's rules must not judge. The module is code, so it runs where [a plugin of the same config would](declared-plugins.md#what-still-keeps-a-plugin-from-running), and `load_plugins = false` keeps it off too. Every rule stays `off` until a level names it.

The kit runs a rule as a plain function and does not catch what it throws, so okfit runs each custom rule on its own: one that throws is one finding on that file. Nothing can stop a rule that never returns.

## Alternatives rejected

- **A pseudo-bundle at the project root in the fact graph.** Every bundle-level check, signal and report would have needed an
  exception for a root that is no bundle, to save parses that a file read once per run does not repeat.
- **A default such as `README.md` and `docs/**`.** An upgrade would add findings to repositories that never asked.
- **A command of its own.** The rules, levels, comments and fixes are `lint`'s, and CI would need a second step.
- **Asking git nothing under `--skip-provenance`.** The list would then hold ignored files, and the same command would judge
  other files with the flag than without.

## Consequences

- With a scope declared, `override-unmatched` judges only the globs that lie under the bundle's directory, so a mistyped glob
  meant for repository files is not reported.
- A dot directory is selected only by a glob that names it, such as `.github/**`.
- `private-concept-named` keeps its own list of files and does not read the scope.
- A project whose own bundle is declared and absent fails as before, whatever the scope holds.
