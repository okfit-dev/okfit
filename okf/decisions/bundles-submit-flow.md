---
type: Decision
title: okfit bundles submit carries a checkout's edits to its knowledge repository by the flow it declares, one pull request in flight per checkout
description: "okfit bundles submit replays a writable checkout's finished edits onto the current remote branch in a temporary worktree, regenerates and validates there, and pushes a new branch with a pull request or pushes directly, per the repository's [contribute] table; submit never resets or moves a checkout holding anything it did not collect, and each in-flight change is a local commit on okf/local."
tags:
  - architecture
  - github
  - security
sources:
  - resource: ../../packages/engine/src/submit/run.ts
    title: submitCheckouts, the preflight order, the outcomes and the in-flight rule.
  - resource: ../../packages/engine/src/submit/policy.ts
    title: The refusal codes, policyOf and the defaults of a [contribute] table.
  - resource: ../../packages/engine/src/submit/edits.ts
    title: collectEdits and the replay worktree.
  - resource: ../../packages/engine/src/submit/publish.ts
    title: The pull-request and push flows and the move onto okf/local.
  - resource: ../../packages/engine/src/submit/github.ts
    title: The token, the GitHub services and the consumer's visibility read.
  - resource: ../../packages/engine/src/submit/inflight.ts
    title: The in-flight record file.
  - resource: ../../packages/engine/src/submit/signing.ts
    title: The sign setting resolved from global and system git config.
  - resource: ../../packages/engine/src/submit/rules.ts
    title: The live branch-rules check and its cache.
  - resource: ../../packages/engine/src/submit/verifyTree.ts
    title: Regeneration and validation of the replayed tree.
  - resource: https://github.com/okfit-dev/okfit/issues/451
    title: The write-and-push task of slice 3 of the multi-bundle epic.
  - resource: conversation with the repository owner
    author: human:spencer
    last_modified: "2026-12-01"
    title: The nine decisions this Decision records.
  - resource: conversation with the repository owner
    author: human:spencer
    last_modified: "2026-12-02"
    title: The consumer trailer only for a public consumer, and submit carrying only files under bundle roots.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: 40bba3151f258446
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 8dc2315096685374
    resources:
      '../../packages/engine/src/submit/run.ts': 5454a7ec741ab3f2
      '../../packages/engine/src/submit/policy.ts': 219d1707ce0c13c7
      '../../packages/engine/src/submit/edits.ts': 04fdbed647425787
      '../../packages/engine/src/submit/publish.ts': 2d94fd57445793aa
      '../../packages/engine/src/submit/github.ts': aae4915cdd8f461a
      '../../packages/engine/src/submit/inflight.ts': b92c67dccc5a5284
      '../../packages/engine/src/submit/signing.ts': 98100bf41494be93
      '../../packages/engine/src/submit/rules.ts': bb4139efc20c7053
      '../../packages/engine/src/submit/verifyTree.ts': e8ae38ae7e03d929
verified:
  - by: human:spencer
    at: 2026-12-03T01:17:04Z
  - by: human:spencer
    at: 2026-12-03T07:39:15Z
  - by: human:spencer
    at: 2026-12-05T23:44:27Z
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# okfit bundles submit carries a checkout's edits to its knowledge repository by the flow it declares, one pull request in flight per checkout

## Context

An agent that finishes a task which changed knowledge in a writable mounted
checkout should get that change into the knowledge repository without a human
step, when the change is valid and the repository's rules allow it. It must not
flood the repository with pull requests, disturb a merge queue, or touch the
consumer repository's history. This is piece 2 of slice 3 of [the multi-bundle
roadmap](../roadmaps/multi-bundle-sets.md); [concurrent
writers](concurrent-writers.md) says why generated files are regenerated, and
[untrusted git](untrusted-checkout-git.md) says how git runs in the checkout.

## Decision

`okfit bundles submit` is one command; its flags, `--check`, exit codes and the
`okfit.bundles.submit/1` JSON document are in [CLI commands](../interfaces/cli-commands.md).
These are the settled calls.

- **Replay, not refuse.** The edits are replayed onto the current
  `origin/<followed branch>`, so edits made against an old pin still go out. A real
  conflict stops and hands back to the agent (`Conflict`, with the paths); the
  checkout is untouched.
- **One pull request in flight per checkout.** A later change is `Held` behind it (exit
  0, edits left as they are), with one exception: a pull request waiting only on a human
  approval does not hold the next change, so a review never blocks routine concept
  edits. A change that touches a path the approval-waiting pull request also touches is
  held, not stacked. The same topic with new edits is held behind its own pull request
  and never pushed onto its branch, with one exception: when `settle` marked that pull
  request's entry `needs-resolution`, a submit under the same topic updates it
  (`Updated`), through settle's lease push and with the repair caps reset, and a submit
  under any other topic is `Held` behind the marked entry. The update applies `--title`
  to the commit and to the pull request; the body stays. The same topic with no new
  edits is `AlreadyOpen`, and names the drop as the user's call when the entry is
  marked. See [bundles settle](bundles-settle-flow.md).
- **Trigger.** The agent runs submit as the last step of its finalize sweep. A Stop
  hook only reminds; it never submits, because Stop fires every turn, not every
  task, and would submit half-done work.
- **GitHub through `@effected/github`.** Locally the user's own identity and token
  are used (an injected token first, then `GH_TOKEN`, `GITHUB_TOKEN`, then `gh auth
  token`; it is never printed or logged). In CI the GitHub App is mandatory
  (slice 5); this piece leaves only the seam.
- **The consumer is named only when it is public.** The knowledge commit always
  carries `Okfit-Topic: <topic>`, and carries `Okfit-Consumer: <repository>` only
  when GitHub says the consumer's repository (its `repo` key, or the `origin` the
  set resolved) is public: the kit's `GitHubRepository.visibility` answers
  `"public"` only when `visibility` and `private` both say so, so an older GitHub
  Enterprise answer with no `visibility` field counts as not public. Private,
  internal or unknown (no repository resolved,
  not on GitHub, no token, a failed or slow read) writes no consumer trailer, so a
  private consumer's name never lands in the knowledge repository's history. The
  visibility is read once per run through the same client; nothing reads the
  trailer back.
- **Signing is an explicit setting with the repository as the floor.** The
  knowledge repository's `[contribute] signed = true` makes every submit sign; a
  user's `[submit] sign = true` raises the bar when it does not; `sign = false`
  never lowers it. Signing uses the user's global and system git setup only, and a
  submit that must sign refuses up front when no key is set.
- **Declared config drives; live rules check.** `[contribute]` (`flow`, `branch`,
  `merge`, `signed`, `needs_approval`) decides what submit does, with the
  defaults `pull-request`, `okf/{topic}`, `auto-squash`, `false` and none. The
  branch rules read from GitHub are only a check: a mismatch that would make the
  submit fail (a push flow while direct pushes are blocked; required signatures
  while the effective sign setting is off) is refused as `rules-mismatch`. When
  the rules cannot be read (no token, not GitHub, offline, no permission) submit
  proceeds on the declared config. The read is cached for about an hour with a
  short timeout.
- **`needs_approval` does not refuse a pull request.** The pull request opens, the
  merge is requested, and the outcome says it waits on approval. It refuses only
  the push flow, which cannot give an approval.
- **No `[contribute]` table refuses; a table with missing keys takes defaults.**
  Access stays as the checkout's resolved access; `[contribute]` does not narrow it.
  The push flow pushes to the checkout's followed branch; `branch` applies only to
  the pull-request flow.
- **Only files under writable bundle roots are carried.** Everything else in a
  writable checkout (its root `okfit.toml`, workflows, scripts, README) is the
  knowledge repository's machinery. Changes are read with rename detection off, so
  each side of a staged rename is judged on its own. A changed path outside the
  root of every bundle the consumer may write, as the boundary resolver placed
  those roots, a link that leaves its bundle root (the bundle confinement rule) and
  a generated file of a read-only bundle are left in place and named
  (`not_carried`), never carried and never a refusal. With nothing carried left,
  or a replay that changes only generated files (the followed branch already holds
  the edits), the outcome is `NothingToSubmit` and no pull request opens; the
  latter names the already-merged edits still in the checkout (`already_on`) and
  says to discard them. What the replay stages is checked again before the commit,
  lexically against the writable roots and physically (no gitlink, no link that
  leaves its bundle). Submit never destroys a byte outside the carried paths, and
  asks the filesystem rather than comparing names, so its case and Unicode folding
  apply: the checkout moves only when no path but a carried or generated one holds
  a tracked change, and, for every path the move writes or removes, each parent
  the filesystem finds is a directory `HEAD` tracks under that exact name and the
  path itself, if found, is one `HEAD` tracks under that exact name. The parent
  check covers carried and generated paths too (a link standing where the target
  writes a generated file keeps the checkout); only the path check exempts them.
  Anything else (an untracked or ignored file, a folded name, a file where a
  directory goes or the reverse) keeps it in place, and the outcome names those
  paths (`checkout_kept_by`) and what to do (`remediation`). Generated `index.md`
  and `log.md` files stay exempt, because sync owns them and blocking on them would
  keep any checkout where `okfit sync` ran from moving, but one whose local content
  the move replaced is named (`overwritten_generated`), never silent. Two limits
  are accepted. The check and the move are separate steps, so a concurrent writer
  (an agent or hook editing while submit runs) that creates a file the target
  writes between them can still lose it; nothing guards that window. And an
  upstream case-only rename (`README.md` to `readme.md`) keeps a clean checkout in
  place on a case-insensitive filesystem, since the old name is found where the
  new one goes, so someone has to move it by hand. (Denying an agent's writes
  there is the access guard's half.)
- **The branch is built off to the side.** Preflight, then the edits are collected
  (tracked changes and untracked, non-ignored files relative to `HEAD`, under a
  writable bundle root; `index.md` and `log.md` inside a bundle root are generated
  and omitted), a temporary worktree outside the checkout is
  added at `origin/<followed>`, the edits are applied three-way, `sync` regenerates the index and log of the
  bundles they touch, and `validate` runs over every bundle the root config finds.
  Only an error in a touched bundle blocks (`Invalid`), as does a set-level
  error or a touched directory that is no longer a bundle; findings elsewhere are
  notes, because the queue's `Validate` is the full gate. Then commit (signed or
  not), push a new branch (never an existing one, except to reuse a remote branch of
  the topic that already holds exactly this change and has an open pull request or
  never had one, and except the update of a `needs-resolution` entry, which goes
  through settle's lease push and is never a plain push; the branch of a closed pull
  request is left as it is and the next number is taken), open the pull request with
  `upsert`, and request auto-merge when `merge = "auto-squash"`. Push flow
  commits and pushes to the followed branch itself, rebuilding on a fresh
  `origin/<followed>` up to three times when it loses a race, then reports
  `Conflict`. A temporary worktree and its branch that a killed run left are removed
  at the start of the next submit, when okfit can tell they are its own ([settle's
  known limits](bundles-settle-flow.md)).
- **In-flight changes are local commits.** After a pull request opens, the checkout
  moves onto the local branch `okf/local`: `origin/<followed>` plus one local
  commit per in-flight change, made with hooks off and never signed or pushed (the
  pushed commit is the one built in the worktree). A later submit collects edits
  relative to that `HEAD` and so sees only new work. Push flow instead
  fast-forwards the checkout to the pushed commit when it still holds exactly the
  submitted edits.
- **The in-flight record is a file in the checkout's git directory,
  `okfit-submit.json`,** version 2, one entry per open pull request: topic, branch,
  pull request number, local commit, paths, the time, the commit okfit pushed, a
  state (`open` or `needs-resolution`), the reason and conflicted paths of a mark,
  the commits its own updates replaced (`replaced`, the last 20), and the repair, re-request and rejection counts; beside the entries it lists the
  conflicted paths and the retired local commits, and, while a checkout move is being made or after one that stopped, the commit that holds the working edits it set aside (`carried`). A version 1 file still reads. It
  is read without the network. A submit to a pull-request checkout with something in flight runs a foreground
  `settle` for it first, inside the command and over the submit's own GitHub session
  (one token, one client), and never prunes an entry itself: an entry whose pull request merged or
  closed and that settle could not move refuses the submit `unsettled`. Submit and
  settle hold one lock per checkout for a whole run (`busy`). The record is
  written before the checkout moves, so a failed move never leaves an open pull
  request unrecorded.
- **`checkout-moved`: never reset what a submit did not collect.** A submit never resets
  an existing `okf/local` that holds commits beyond `origin/<followed>` or an in-flight
  local commit, and never moves a checkout holding anything it did not collect (the move
  onto `okf/local` and the push flow's fast-forward both check that the checkout still
  holds exactly the collected edits). A submit refuses (`checkout-moved`) when an
  in-flight local commit is no longer reachable from `HEAD`, when the checkout has left
  `okf/local` while commits are recorded, or when `okf/local` holds commits beyond
  `origin/<followed>` and the checkout is not on it, or when the checkout is off
  `okf/local` (detached or on a named branch) and `HEAD` holds commits beyond
  `origin/<followed>`, which the move would orphan, or when the checkout is on
  `okf/local` and `HEAD` holds a commit there that the record does not name, which a new
  submit would build on. An update refuses over such a commit wherever it finds it, on
  `HEAD` or on `okf/local` (see [bundles settle](bundles-settle-flow.md)). The checkout
  is moved only when it still holds exactly the edits that were collected (same `HEAD`,
  same paths, same bytes); otherwise it is left as it is.
- **Refusals** happen before any change to the checkout or the remote (the
  in-flight record may be refreshed first), each with a stable code:
  `read-only`, `unmanaged`, `not-present`, `invalid`, `no-contribute`,
  `invalid-contribute`, `untrusted-config`, `signing-not-set-up`, `no-token`,
  `rules-mismatch`, `origin-mismatch`, `mid-operation`, `invalid-topic`,
  `not-github`, `needs-approval`, `local-remote`, `checkout-moved`, and the seven
  settle added: `busy` (another run holds the checkout's lock), `unsettled`,
  `unresolved-conflict` (a path settle wrote markers into still holds more marker
  lines than before), `foreign-commit`, `in-merge-queue` and
  `pull-request-not-open` (these three when an update finds the branch not
  okfit's, queued or no longer open), and `change-incomplete` (the files lack a part of what the pull request changes, so an update would take it out; [settle's Decision](bundles-settle-flow.md) says how it is told and what `--confirm-removed` does). With no
  checkout named, a checkout that is `invalid`, `not-present`, `unmanaged` or
  `read-only` is skipped rather than refused.
- **Outcomes**, one per checkout: `Submitted` (pull request number and URL, or the
  pushed commit), `Updated` (a marked pull request updated), `AlreadyOpen`, `Held`, `NothingToSubmit`, `Refused`, `Conflict`
  (paths), `Invalid` (the findings) and `Failed` (a step's error, with the
  credential, the token and the checkout's path scrubbed). `--check` runs the local
  checks only, with no network and no write, and says what a submit would do.

## Alternatives rejected

Shelling out to `gh` was least code but needs a logged-in `gh` on every machine and
runner, means parsing text output, and runs one more program near an untrusted
checkout. Refusing until the checkout is current would turn every moved
`origin/<branch>` into a stop for the agent. A Stop hook that submits would submit
half-done work, since Stop fires every turn. A pull request per turn or per file,
a second pull request for a task already open, pushing to a branch in a merge queue
(it would dequeue it), and resetting `okf/local` to make a move easier were all
rejected as failures even when they work.

## Consequences

Submit is released. `settle` extends it on a branch that is not yet merged or
released: with it, a merged pull request returns the checkout to its followed
branch and a collision is repaired; without it, a checkout stays on `okf/local`
after a merge and a person returns it by hand. A submit to a repository on this
machine (`local-remote`) is refused unless a test harness allows it.
