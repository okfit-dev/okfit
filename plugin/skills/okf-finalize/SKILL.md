---
name: okf-finalize
description: >-
  Branch-end sweep: reconcile every concept the branch's diff touches, run
  okfit validate and fix what it reports, check CLAUDE.md and AGENTS.md pointer coverage,
  and report what changed. Use at the end of a branch of work that touched
  the okf/ bundle or its context files, before handing off to a human for
  commit and changeset. Trigger phrases -- "finalize the bundle", "wrap up
  the okf changes", "reconcile the docs before merging", "sweep the bundle".
allowed-tools: Read, Grep, Glob, Edit, Write, Bash(git diff:*), Bash(okfit validate:*), Bash(pnpm exec okfit validate:*), Bash(npx okfit validate:*), Bash(npx --no-install okfit validate:*), Bash(yarn run okfit validate:*), Bash(bunx --no-install okfit validate:*), Bash(node_modules/.bin/okfit validate:*), Bash(okfit context:*), Bash(pnpm exec okfit context:*), Bash(npx okfit context:*), Bash(npx --no-install okfit context:*), Bash(yarn run okfit context:*), Bash(bunx --no-install okfit context:*), Bash(node_modules/.bin/okfit context:*), Bash(okfit query:*), Bash(pnpm exec okfit query:*), Bash(npx okfit query:*), Bash(npx --no-install okfit query:*), Bash(yarn run okfit query:*), Bash(bunx --no-install okfit query:*), Bash(node_modules/.bin/okfit query:*), Bash(okfit sync:*), Bash(pnpm exec okfit sync:*), Bash(npx okfit sync:*), Bash(npx --no-install okfit sync:*), Bash(yarn run okfit sync:*), Bash(bunx --no-install okfit sync:*), Bash(node_modules/.bin/okfit sync:*), Bash(okfit bundles submit:*), Bash(pnpm exec okfit bundles submit:*), Bash(npx okfit bundles submit:*), Bash(npx --no-install okfit bundles submit:*), Bash(yarn run okfit bundles submit:*), Bash(bunx --no-install okfit bundles submit:*), Bash(node_modules/.bin/okfit bundles submit:*), Bash(okfit bundles settle:*), Bash(pnpm exec okfit bundles settle:*), Bash(npx okfit bundles settle:*), Bash(npx --no-install okfit bundles settle:*), Bash(yarn run okfit bundles settle:*), Bash(bunx --no-install okfit bundles settle:*), Bash(node_modules/.bin/okfit bundles settle:*)
targets:
  copilot:
    allowed-tools: Read, Grep, Glob, Edit, Write, Bash
---

# okf-finalize

## The sweep, in order

Run all seven steps sequentially in one context. There is no `context: fork`
here (M-12) -- design-docs' finalize workflow isolates its bundle-editing,
context-editing, and readme-editing phases across three separate agents
(`FIELDSTUDY:448-457`), and this plugin consciously trades that isolation
for the simplicity of one agent running one skill straight through.

Where a step says `okfit <command>`, the SessionStart context's `Run okfit as:` line gives the exact command for this repository (the bare word is not on PATH when okfit is a project dependency).

1. List the concepts the branch's diff touches: `git diff` against the base
   branch, restricted to bundle paths.
2. Reconcile each touched concept against `okf-authoring`'s twenty-three rules.
3. Run `validate_bundle` — or `okfit validate --format json` when the MCP
   tools are unavailable — and fix what it reports. A `generated-at-drift`
   warning on a concept you just edited is not yours to fix: it clears only
   when `okfit sync` runs after the edit is committed, so step 4's sync,
   before any commit, skips it as dirty. "Clean" means no errors and no other
   warnings. When the report is
   worth quoting, cite its `engine_version` and `okf_version`; a
   different `okfit_version` between the tool and the CLI is each front
   end's own version, not a different engine.
   For findings a rule can fix (`markdown/*`, `hard-wrapped-paragraph`), `okfit lint --fix --dry-run <file>`
   shows the change and `okfit lint --fix <file>` makes it. A fix in a verified
   concept ends its verification: name each concept it lists as drifting.
4. Run `okfit sync` (or `okfit sync --dry-run` first to inspect) to
   regenerate `generated.at`, `x-okfit-integrity.generated.body`, `index.md`, and
   `log.md`. A concept whose recorded digest still matches its body is
   reported `unchanged` and keeps its existing `at`, so a squash-merged
   branch needs no restamp pass. All three are
   derived (`okf-spec`'s reserved-files section plus the
   `generated-at-source` Decision) -- never hand-edit any
   of them. Report what `sync` wrote, left unchanged, or skipped (and why)
   to whoever reads the sweep's output. Agents run non-interactively, so `sync`
   never prompts for them (the human-only `Write N file(s)?` confirm and
   `--yes` do not apply). A concept with uncommitted edits is
   reported skipped (dirty) until it is committed, so give the human the
   order to follow: commit first, then run `okfit sync --dry-run` (as the
   command block in step 6), and make a stamp commit only if it reports
   writes. A pre-commit hook with the SAVVY-OKF section runs
   `okfit sync --staged`, which may already have stamped `generated.at` and
   `x-okfit-integrity.generated.body` and the commit's own `log.md` entry into the
   commit, leaving nothing to stamp. When the hook narrowed to
   `--only generated` (unstaged work under the bundle), the follow-up sync
   may still write `index.md` or `log.md`; commit those as the second
   commit. Never create an empty stamp commit.
   To rename a concept file, run `okfit mv <from> <to>` and then `okfit sync`;
   `mv` rewrites every reference, and a sync regenerates `index.md` and the
   stamps. Never rename by hand.
5. Check CLAUDE.md and AGENTS.md pointer coverage with `okf-context`'s checklist, in both
   directions.
6. Tell the user what changed and, with several bundles, which bundle each
   new concept went into and why. Separately, list any concept step 3's
   `okfit validate` reported as `require-verified-unmet` as "awaiting human
   verification" and stop there — this skill never runs `okfit verify`. Tell
   the human that once they have reviewed a draft, `okfit verify <id>
   --stable` settles it in one write: the attestation and the promotion.
   Also list under "awaiting re-verification" every concept
   `okfit query list --drifted` returns (the same set `validate` reports as
   `verified-drift`; `okfit query get <id> --format json` gives each one's
   `drift` reason and who edited it): the branch edited a verified concept, which
   is fine, and only a human re-verifies it (`okfit verify <id>`, which shows
   the diff since the last verification first). Add the concepts
   `okfit query list --code-changed` returns, whose cited code changed: read each against
   the code and correct what is wrong first. Never re-verify it yourself. If
   `validate` reports stale concepts, suggest the human run `okfit stale
   --verify` too (it exits 64 for an agent). In the report, every command
   the human is to run (each `verify`, `stale --verify`, and step 4's
   `sync --dry-run`) goes in `okf-authoring`'s command block: a `bash` block,
   one complete command per line, never inline in prose.
7. Submit the knowledge edits of a mounted checkout. Run this only when the
   sweep touched a bundle that lives in a writable mounted checkout (a
   `[checkouts.<name>]` with `access = "read-write"`, which `okfit context`
   lists, along with the `[contribute]` rules it found) and step 3 left that
   bundle valid. Choose a kebab-case topic (`fix-stale-links`) and a one-line
   title from the task, then run `okfit bundles submit --topic <slug> --title
   <text>`; name the
   checkout after the options to submit only that one. `--check` first shows
   what a submit would do without the network and writes nothing; it needs
   neither a topic nor a title. A real submit needs a GitHub token
   (`GH_TOKEN`, `GITHUB_TOKEN` or `gh auth token`); without one it is
   `refused` as `no-token`. Report each checkout's outcome as the command prints it
   (`--format json` gives `okfit.bundles.submit/1` rows):
   `submitted` (the pull request or pushed branch), `already-open` and `held`
   (a change is already in flight; give the pull request number and, for `held`, say it waits until that merges),
   `nothing-to-submit`, `conflict` (the replay conflicts with the remote, or the
   push raced: report the `paths` and stop), `invalid` (the edited tree fails validation: report the
   `paths` and stop),
   `failed` (report the message) and `refused` (a usage or access problem;
   exit 64, and it wins over every other code). Exit `0` is submitted,
   already-open, held or nothing-to-submit; `1` is conflict, invalid or
   failed; `3` is an unreadable config. On `conflict` or `invalid`, stop: never retry, force or work
   around it. A `conflict` with no `paths` means the remote branch moved while okfit pushed and nothing was
   pushed: tell the user they can submit again later, and stop. Submit changes the mounted checkout and its knowledge
   repository only. Never commit in the consumer repository. The
   command's flags and outcomes are in the okfit CLI's `bundles submit`
   help.

   The knowledge repository's `[contribute]` decides how a change lands: a pull
   request, perhaps through a merge queue, or a direct push. Assume none of
   them, and never push, merge or approve by hand. A submitted pull request is not on the
   followed branch until it lands, so report it as submitted, not as done. When it waits for a person
   (`waiting on a review` on the submit line, `waiting` for a review from settle), give the user
   its number and stop: submitting again does not help. When a merge queue rejects it, change nothing by hand:
   `okfit bundles settle <checkout>` asks for the merge again (`requeued`), rebuilds
   the change (`repaired`), or says what needs you, as below. `settle --check`
   only reads.

   A session may also start with an `okfit settle:` line about an earlier pull
   request, and `okfit bundles settle` reports what became of each one. Act on
   two of its outcomes here, by its next step: the `next:` line under it, or under a
   later outcome of the same checkout that asks for the same command (in JSON, `next`
   on each outcome).
   For `needs-resolution` whose next step is a submit, run `okfit bundles settle
   <checkout>` to read the reason and the files: the pull request conflicts with the
   followed branch (the clashing files now hold conflict markers in the checkout),
   or the change no longer applies on the followed branch (the files hold markers),
   or a required check failed (the check is named), or okfit's rebuild did not
   validate. Fix the files, remove every `<<<<<<<` and `>>>>>>>` line okfit left,
   then run `okfit bundles submit <checkout> --topic <the same topic> --title <text>`. That
   updates the same pull request; a submit under another topic is `held` behind it,
   and `submit` refuses (`unresolved-conflict`) while a listed file still holds the
   markers. When that submit is `refused` as `change-incomplete`, the files lack a
   part of the pull request's change, and nothing was pushed. Give the user the files the refusal
   lists and ask whether those edits were lost or are meant to leave the pull
   request. Lost: run the `--restore` command it prints, check the files, submit
   again. Only when the user answers that every listed file is meant to go, run the
   `--confirm-removed` command it prints, and report every file its outcome lists.
   Never add `--confirm-removed` on your own, to a first submit, or as a retry.
   When settle or submit names a saved patch, or files whose edits it could not put
   back, tell the user the file: a later run may not name it. For `needs-foreground`, the change needs a run that may move the
   checkout: run `okfit bundles settle <checkout>` and report what it prints. Stop
   and report, never work around it, on `failed`, and on every entry whose next
   step is a drop (`next: okfit bundles settle <checkout> --drop <topic>`, with one
   `--drop` for each entry that has to go in the same run): a pull
   request okfit will not touch because its branch holds a commit okfit did not
   push, a capped entry, an update whose checkout move keeps failing. No submit fixes
   those, and dropping is the user's call. A submit reports what its settle step did
   under its own line (a landed or withdrawn pull request, a saved patch, an edit
   saved to be checked): report those too. Settle changes the mounted checkout and its knowledge repository only;
   it never touches the consumer repository's submodule pin.

## Ends by reporting, never committing

This skill never commits in the consumer repository, never pushes it, and
never creates a changeset -- that stays a human's call (Spencer's standing
rule), restated here because
this is the one skill in the group whose `allowed-tools` includes a
`Bash(...)` grant at all, and therefore the one place the commit boundary
could be crossed by accident. Step 7's `okfit bundles submit` and
`okfit bundles settle` act only on a mounted checkout, through the flow the
knowledge repository declares, and are the writes this skill delegates to the
CLI. The grants above cover `git diff:*` and the six `okfit` subcommands this
sweep runs (`validate`, `context`, `query`, `sync`, `bundles submit`,
`bundles settle`) in every form `Run okfit as:` can print, plus `npx` and
`node_modules/.bin/okfit`. There is no bare `Bash(okfit:*)`
grant: `okfit verify` writes a human's attestation (step 6 defers to a
human), and a pattern that cannot match it backs up the prose. Running this
skill to completion means describing what changed and stopping there.
