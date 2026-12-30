---
type: Decision
title: A CLI command with no target acts on every bundle it may act on, and refuses before anything interactive
description: "verify, stale --verify, validate --fix and --document, query browse and sync --publication take no bundle-choosing step: with no target they act on every present bundle the command may write (or read), --bundle narrows, a bundle that refuses the user is one stderr line and its exit code, and a refusal comes before a picker opens; the engine plans, the existing one-bundle writers write."
tags:
  - architecture
  - dx
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
sources:
  - resource: ../../packages/engine/src/verify/plan.ts
    title: planVerifySet, the per-bundle plan of a verify run.
  - resource: ../../packages/cli/src/internal/bundle-set.ts
    title: actingBundles, holdingBundle, publicationHolder and documentBundle.
  - resource: ../../packages/cli/src/internal/per-bundle.ts
    title: The shared run-per-bundle loop.
  - resource: ../../packages/cli/src/commands/verify-set.ts
    title: planFor, verifyPicked and verifyBatched.
x-okfit-integrity:
  generated:
    body: c0c195135c430e46
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: cabff531b6536c09
    resources:
      '../../packages/engine/src/verify/plan.ts': 70bd1cc765dd2663
      '../../packages/cli/src/internal/bundle-set.ts': 65acfbeb00ae87fa
      '../../packages/cli/src/internal/per-bundle.ts': 280cfd9e48eee64b
      '../../packages/cli/src/commands/verify-set.ts': 4e45d55f7583f271
verified:
  - by: human:spencer
    at: 2026-12-05T23:43:57Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-27T18:21:11Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# A CLI command with no target acts on every bundle it may act on, and refuses before anything interactive

## Context

Before this choice, `verify --all`, the interactive `verify` picker, `stale --verify`,
`validate --fix`, `validate --document`, `query browse` and `sync --publication` acted on
one bundle and answered a project with several present bundles with a usage error that
asked for `--bundle`. Verification exists to catch errors in what the bundles say, so
being harder to reach in a project with a mounted bundle than in one without works
against it. The reports (`validate`, `lint`, `stale`, `query list`) already ran over
every present bundle, and the access guard of [bundle
access](bundle-access.md) already refuses a write into a read-only bundle in the engine.
This is the third piece of slice 4 of [the multi-bundle
roadmap](../roadmaps/multi-bundle-sets.md).

## Decision

**One path, no bundle-choosing step.** A command that takes no target acts on every
present bundle it may act on (`actingBundles`); `--bundle <name>` narrows it to one. A
command that takes a target acts on the one bundle that holds it (`holdingBundle`).
There is no prompt that asks which bundle, in a terminal or out of one, so an
interactive run and a scripted run follow the same rule. A project with one present
bundle behaves exactly as it did, byte for byte in JSON.

**The engine plans, the one-bundle writers write.** For verification
`planVerifySet` says, for each bundle, who the user is there (each bundle's verifying
identity is read from that bundle's own repository's git config, `okfit.actor` else
`user.name` and `user.email`, by a plain value read that the checkout trust rules do not
gate: only someone who can write that checkout's local git config can set it, and cloned
content cannot) and whether
the bundle accepts them: `Ready` with the concepts they could verify, or `Refused` with
a reason (`read-only`, `no-identity`, `actor-not-allowed`, `unreadable`), one cleaned
line and the exit code the failure carries. It never fails typed, so one bundle's
refusal never stops the others. The writes themselves stay the engine's one-bundle
writers (`runVerifyIds`, `runVerifyBatch`, `applyMigrationFixes`), each guarded by the
access check, called once per bundle by the CLI. The CLI holds the per-bundle loop
(`perBundle`), not the engine, so no set-level writer exists to keep consistent with the
one-bundle ones.

**Refuse before anything interactive.** A read-only bundle that is named, or is the only
bundle, is refused with exit `64` before the picker opens, so a person never fills in a
screen that cannot be written. Among several bundles, in the picker a refused bundle is a
footer line, never a row, and only the footer lines the screen had to cut are printed to
stderr when it closes; "skipped with a note on stderr" is the batch (`--all`, `--type`).

**Stdout is for results.** A bundle skipped as read-only or refused by the plan is one
line on stderr and nothing on stdout; a bundle written is introduced by its heading on
stdout when the run covers several. The process exit is the highest code any bundle
gave, and a read-only skip gives `0`. JSON is the bare object for one present bundle and
an array (verify) or a documented several-bundle form (`validate --fix`'s `by_bundle`) for
several, each entry naming its bundle.

**One picker, with the diff revealed.** The picker lists every writable bundle grouped
by bundle, each heading carrying the identity that bundle will attest as. Its drift
preview comes from a bundle that may be another repository, so it shows invisible, bidi
and control characters as `<U+XXXX>` markers instead of removing them: a person
attesting a changed concept must be able to see a character that would otherwise be
hidden. A confirm screen summarizes each bundle; when the terminal is too short for the
summary it scrolls, and yes is unavailable until its last line has been shown, so nothing
is written without having been seen.

**What stays one-bundle.** An id that several bundles hold (`verify <ids>`, `query get`,
`query neighbors`), `mv`, and the `--document` and `--publication` ambiguity errors still
ask for `--bundle`, because the id alone does not say which bundle is meant.
`okfit new` makes one file, so it acts on one bundle too: the one `--bundle` names, else the
project's own, else the only present one (the engine's `chooseBundle`, as the MCP server chooses),
and asks for `--bundle` when several are present and none is the project's own.

## Alternatives rejected

- **A bundle-choosing step** (a prompt or a required flag). It adds a screen to every
  run, has no equivalent for a script, and a human who has several writable bundles
  usually means all of them. The refusal rule already protects the bundles the user may
  not write.
- **Refusing a several-bundle set** (the earlier behavior). It made the commands that
  attest and repair unreachable exactly where a drifted mounted bundle is most likely.
- **A walk bundle by bundle with its own prompts**, or **a set-level writer in the
  engine**. The first asks the same questions once per bundle; the second would need a
  second all-or-nothing write that agrees with the one-bundle writers' guard. Planning
  in the engine and writing through the existing writers keeps one write path.
- **Qualified ids** (`bundle:id`). A concept id stays the bundle-relative path, as in
  [the MCP server](mcp-one-bundle-per-call.md); where an id is ambiguous the command
  names the bundles and asks for `--bundle`.

## Consequences

- A read-only bundle is skipped, not an error, in a run over every bundle; a run that
  names it is refused. There is no config option for what a refused bundle does to the
  exit code, and none is planned: a read-only skip stays `0`, every other refusal gives its
  own code, and the run exits with the highest. Verify is a human act at a terminal, and
  `validate --fix` in CI runs scoped with `--bundle`, so the option has no caller; a
  per-project key would be a contract to keep with no user. If a caller appears, it is one
  optional key added then.
- `sync --publication` resolves a render source written `<name>:<path>` through the
  `[references]` of the bundle that holds the Publication, so a source in another mounted
  bundle is stamped, and one that is not mounted keeps its digest.
- The picker reads the drift previews of every `Ready` bundle before its first frame.
- `verify --type <T>` over several bundles skips a bundle whose config does not declare
  `T` with one `note: skipped bundle "<name>": type "<T>" is not declared` line on stderr
  (and no JSON envelope), acts on the others and exits by them; it is a usage error (`64`)
  only when no acting bundle declares `T`. One bundle, or `--bundle`, keeps the one-bundle
  message and `64`.
- Ctrl-C between bundles leaves the earlier bundles written and the later ones untouched,
  and exits `130`.
- The picker carries the file text each row was made from into the write, and a concept
  that changed or was removed since is skipped as `changed-since-shown`. So is one whose cited code changed since its preview.
- A lone read-only bundle is a usage error (`64`), while several read-only bundles are
  skipped and the run exits `0`: read-only is a declared state, not a failure.

See [okfit CLI](../interfaces/cli-commands.md) for the behavior per command and
[Some commands still need one bundle](../limitations/one-bundle-commands.md) for what
remains.
