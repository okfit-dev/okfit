---
type: Decision
title: okfit bundles settle follows submitted pull requests until they land, repairing by lease-guarded rebuild or handing the conflict to the agent
description: "okfit bundles settle reads the state of every pull request okfit submitted from a writable checkout and acts on it: it lands a merged one, withdraws a closed one as a saved patch, rebuilds a conflicting one on the new base and pushes it under a lease, asks for auto-merge again after a dequeue, and marks a real conflict or a failed required check needs-resolution so the agent fixes the files and submits the same topic. Hooks run it on every host and a monitor runs the remote half where the host has monitors. Every action is bounded, and a checkout is only ever changed by a foreground run."
tags:
  - architecture
  - github
  - security
sources:
  - resource: ../../packages/engine/src/settle/run.ts
    title: settleCheckouts, the per-checkout preflight, the lock and the report.
  - resource: ../../packages/engine/src/settle/entry.ts
    title: settleEntry, the state table, the marks and the caps.
  - resource: ../../packages/engine/src/settle/rebuild.ts
    title: rebuildEntry and the lease push with its guards.
  - resource: ../../packages/engine/src/settle/checkout.ts
    title: rebuildCheckout, the build-to-the-side checkout switch and the backups.
  - resource: ../../packages/engine/src/settle/moves.ts
    title: The Land, Withdraw, Resolve and drop moves and the unfinished-move gate.
  - resource: ../../packages/engine/src/submit/inflight.ts
    title: The version 2 in-flight record.
  - resource: ../../packages/engine/src/submit/lock.ts
    title: The checkout lock settle and submit share.
  - resource: ../../packages/engine/src/submit/update.ts
    title: How submit updates the pull request of a needs-resolution entry.
  - resource: ../../packages/engine/src/submit/settleStep.ts
    title: The foreground settle submit runs first.
  - resource: ../../packages/cli/src/render/settle.ts
    title: What a settle report may print.
  - resource: ../../plugin/src/settle-monitor/main.ts
    title: The monitor's polling and its fixed-text lines.
  - resource: conversation with the repository owner
    author: human:spencer
    last_modified: "2026-12-03"
    title: The five calls this Decision records, and the reason for background signing.
generated:
  by: okfit/claude-code
  at: 2026-12-19T01:11:20Z
status: stable
x-okfit-integrity:
  generated:
    body: b9734efee8e43436
  verified:
    by: human:spencer
    at: 2026-12-05T23:44:26Z
    content: e6b6c0cf0d1b5acd
verified:
  - by: human:spencer
    at: 2026-12-03T23:14:39Z
  - by: human:spencer
    at: 2026-12-05T23:44:26Z
---

# okfit bundles settle follows each submitted pull request until it lands, repairing it by a lease-guarded rebuild and handing real conflicts to the agent

## Context

`okfit bundles submit` opens a pull request and leaves the checkout on `okf/local`
with one local commit and one record entry for it. Nothing cleared that state: a
person returned the checkout to its followed branch after a merge, the next
submit was held behind a pull request that had already merged, and a pull request
that collided with another checkout's change waited for ever. `settle` closes the
loop with no human for the cases that need none, and gives the agent a workable
route for the cases that need judgment. It is piece 3 of slice 3 of [the
multi-bundle roadmap](../roadmaps/multi-bundle-sets.md). [Bundles
submit](bundles-submit-flow.md) says how a change goes out, [concurrent
writers](concurrent-writers.md) why generated files are regenerated, and
[untrusted git](untrusted-checkout-git.md) how git runs in the checkout.

## Decision

`okfit bundles settle` is one idempotent command. Its flags, exit codes and the
`okfit.bundles.settle/1` document are in [CLI
commands](../interfaces/cli-commands.md); the hooks and the monitor that call it are
in the [plugin hooks contract](../interfaces/plugin-hooks-contract.md). These are
the settled calls. The five marked "Spencer's call" were his choice among options.

- **Trigger (Spencer's call).** Hooks run it on every host: session start (a
  foreground run for source `startup`, `--remote-only` for any other source). A
  `submit` to a pull-request checkout with something in flight also runs a foreground
  settle for it first, as part of the command and not as a hook. A monitor polls the remote half where the host has
  monitors. A host without monitors gets none; the hooks cover it. The hooks are
  the baseline and the monitor is a thin poller over the same command; a monitor
  with its own logic would duplicate trust-sensitive code. A checkout with nothing
  in flight makes no network call.
- **A conflict only in generated files is rebuilt and force-pushed under a lease
  (Spencer's call).** The change is rebuilt on the fetched followed branch in a
  side worktree, regenerated with `sync`, validated, committed with the original
  message and pushed over okfit's own `okf/<topic>` branch. One pull request, one
  clean commit. It runs only while the pull request is out of the merge queue.
  Merging or rebasing the branch would add commits to a pull request that is
  squashed anyway; a new pull request would lose the review thread.
- **A real conflict or a failed required check is repaired in place on the same
  pull request (Spencer's call).** A conflict that is not only in generated files
  moves the checkout onto the new base with conflict markers in the clashing
  files and marks the entry `needs-resolution`; a failed check marks it with the
  check's name and moves nothing. The agent fixes the files, removes the markers
  and runs `submit --topic <same topic>`, which updates that pull request. A
  second pull request for the same work would split the review and strand the
  first.
- **A pull request closed without merging is withdrawn, not resubmitted
  (Spencer's call).** The change is taken out of the checkout and saved as a patch
  under the git directory's `okfit-settle/`. Someone closed it on purpose; okfit
  does not reopen what a person closed. The agent can apply the patch and submit
  again.
- **Background signing is on by default, with an opt-out (Spencer's call).**
  `[settle] sign_in_background` (default `true`) lets the monitor make a signed
  repair commit. His reason: signing does not verify knowledge. It proves only that
  the commit came from his control, and the knowledge format hinges on
  verification, which stays human, so signing a regenerated commit unattended
  gives nothing away. The key is read from the consumer's merged config only (the
  user's, the local and the project file); `[settle]` in a mounted bundle's own
  config warns `config-misplaced-key`, so a knowledge repository cannot turn
  signing on. With it off, a repair that must sign is `needs-foreground`. Signing
  runs under a 30-second limit; a timeout or failure pushes nothing and reports
  `needs-foreground`.

### What settle does per state

One run fetches `origin/<followed>` and reads each entry's pull request. A
foreground run is session start on `startup`, a `submit`, or a person or agent
running the command. `--remote-only` (the monitor's mode) never changes the
checkout's files, index, `HEAD` or branches, but may fetch, push under the lease,
ask for auto-merge and write the record. `--check` reads only. An action that
needs the checkout is reported `needs-foreground` by any other mode.

- **merged:** Land (foreground). The checkout is rebuilt to the side: the
  fetched followed branch, then each remaining entry's change as an unsigned,
  hooks-off local commit in submission order, then the unsubmitted working edits.
  With no entry and no local commit left, it returns to the followed branch and
  `okf/local` is deleted. A remaining entry that no longer applies is resolved in
  the same run. The consumer's pin is never touched; pin drift is reported with
  `okfit bundles update` as the next step.
- **closed:** Withdraw (foreground), as above. An entry whose edits are all
  working changes is saved from its pushed commit and its edits stay as
  unsubmitted changes.
- **queued, awaiting checks:** nothing. **Awaiting approval:** reported.
- **conflicting:** rebuild and lease-push in any mode. A clean, valid replay is
  pushed and auto-merge is asked for again. A conflict is Resolve (foreground).
  A replay that does not validate marks the entry `needs-resolution`. A replay
  that changes nothing but generated files means the base already holds the
  change.
- **check-failed:** the entry is marked with the check's name; no checkout move.
- **dequeued** (mergeable, checks passing, no auto-merge request, no queue
  entry): auto-merge is asked for again.

Only a cause the agent must fix by editing files is written to the record as a
mark: a real conflict, a failed required check, a rebuild that does not validate.
Every other cause is reported on each run it holds and never written, so it clears
by itself.

### The lease

The one force push settle makes goes to `refs/heads/<entry.branch>` and nowhere
else. It is never `force: true`; the kit's explicit lease
(`--force-with-lease=refs/heads/<branch>:<pushedCommit>`, an expected commit id)
is used, which needs no tracking ref and so works against a bare URL. Each
guard below is checked, in order, and a failure pushes nothing:

Before the replay: guards 1 and 3 (3 also, again, after it); after the replay,
validation, commit and signing: the rest.

1. The checkout's git config passes the allow-list, and the record entry is vetted:
   the branch pattern has a namespace (a literal prefix ending in `/`), the topic is
   a topic, the branch is exactly the name okfit gives that topic, and it is not
   the followed branch. The record is a file an agent can edit, so nothing is
   fetched or pushed for an entry that fails.
2. The entry records a pull request, else a refusal. The origin is not a local
   repository.
3. The remote branch holds the recorded `pushedCommit`, else `Foreign`.
4. That commit is exactly one commit beyond the base the tree was built on, and its
   message carries `Okfit-Topic: <topic>` as a trailer line.
5. The pull request is the one okfit opened for that branch into the followed
   branch in this repository, open, out of the merge queue, and headed at
   `pushedCommit`. Its head must be a branch of the pull request's own repository:
   a pull request whose head is a fork, or a deleted repository (read from
   `headRepo`), is not okfit's and is refused.
6. The push is the explicit lease. A push the lease refuses is `Foreign`. A push that
   reports failure is checked against the fetched tip and counted as pushed when
   the tip is the commit okfit made.

`Foreign` means the branch holds a commit okfit did not push. Nothing retries, and
the entry is reported with a fixed reason and, for a cap or a foreign commit, the
`--drop` command.

### Bounds

Three repair attempts that pushed or found nothing to push, three auto-merge
re-requests, and ten repair attempts in a row that end without a push (a real
conflict does not count; a push resets it). `repairs` and `requeues` are written
before the attempt, so a crash cannot reset them; `repairs` is given back for every
result but a push or nothing to push. `rejections` is written after the attempt, so
a crash never counts toward the ten. A capped entry is reported and left for a
person. An unbounded loop of repairs is a failure even when
every step works.

### Resolve and the same-topic submit

A Resolve builds the checkout the way Land does, with one difference: the
conflicting entry's change is applied as working changes, with conflict markers in
the clashing files, not as a local commit. The entry keeps `state:
"needs-resolution"`, an empty `localCommit`, the fixed reason and the paths. The
record's `conflicted` list holds each path with a `baseline`: the marker lines the
file held before settle wrote into it. A path is clear at or below its baseline, so
a document that shows a conflict example is not stuck.

`submit` refuses (`unresolved-conflict`, for any topic) while a listed path holds
more marker lines than its baseline. Marker files are read with a bounded, confined
read; a listed file that is a link, leads out of the checkout or is longer than the
cap counts as unresolved. A submit under the topic of a
`needs-resolution` entry, and only that, updates its pull request: the working edits
(the fix) go on top of the entry's change as one commit, pushed through the same
lease, and the caps reset (`Updated`). The old local commit joins the record's
`retired` list until the checkout has been rebuilt onto the new pushed commit. A
submit under another topic is `Held` behind a marked entry, with the topic to
resolve named. `submit` runs a foreground settle first and no longer prunes merged
or closed entries silently: an entry settle could not settle refuses the submit
`unsettled`.

### The checkout is built to the side and nothing is lost

The new state is built in a side tree and switched to in one step. Every carried
working edit is backed up under the git directory's `okfit-settle/` before the
switch. A backup is deleted only when the working tree holds exactly those bytes,
and nothing there is ever overwritten (a taken name gets a `-<n>` suffix). The
report says what was `saved` (this run), what is `leftover` (earlier runs),
`unapplied` (saved, to be checked) and `conflicted`. Edits to generated files
(`index.md`, `log.md`) are not saved, since `sync` regenerates them; a replaced one
is named `overwrittenGenerated`. A checkout move that fails leaves its entries in
the record as they were and stops further moves in that run.

### The unfinished-move gate

When an update pushed and the checkout move after it failed, the old local commit is
kept in `retired`. The next foreground settle or submit finishes that move first and
does nothing else if it fails. A remote-only run, a check run and a submit `--check`
skip or refuse such a checkout: `needs-foreground` with action `finish`, or
`unsettled`.

### The record, the lock and the printed text

The in-flight record is version 2 (a version 1 file still reads): each entry adds
`pushedCommit`, `state`, `reason`, `conflictPaths`, `repairs`, `requeues` and
`rejections`; the file adds `conflicted` and `retired`. Two entries with one valid
topic fail the decode. Settle and submit each hold a lock in the git directory,
`okfit-settle.lock`, for a whole run on one checkout; a second run is `busy`. The
lock is the kit's `AtomicFile.withLock`: the lock file carries a token, and the
CLI gives the engine the real process id and a liveness probe, so a dead owner's
lock is taken over at once; a lock file that does not parse is judged stale by
its modification time, and a lock dated more than 60 seconds ahead is stale.

`--drop <topic>` (or `--drop '#<n>'`, the entry's 1-based position, which exists only
for an entry whose topic is not a valid topic) forgets an entry of exactly one
named checkout in a foreground run. The pull request is left open. An entry with a
local commit has its change saved as a patch first; an entry whose change is working
edits saves nothing, and those edits stay in the working tree.

Text from the record or GitHub is never printed as it is. The CLI report prints
okfit's fixed phrases plus validated values: a topic, a pull request number, a
sanitized one-line check name, and paths made printable and relative to the
checkout. The session-start line, the Stop reminder and the monitor print fixed
phrases plus a checkout name, a topic and a pull request number only: no check name,
reason or path. A line for an entry whose next step is a drop advises it: dropping is
the user's call, so the line names the command and never orders it. Diagnostic text goes to the CLI's stderr, never into JSON, and no
hook or monitor relays it. `settle` is a reserved
checkout name.

### Known limits

These are recorded here, not as a separate Limitation, because each bounds this one
flow.

- A finishing move that keeps failing blocks submits on that checkout until a person
  acts (`okfit bundles settle <checkout>` shows why).
- The switch is the kit's conditional checkout (`checkoutExpecting`), given the blob
  id of each carried path and each changed `index.md` or `log.md`: a write between
  settle's last comparison and the switch is refused, nothing moves and the backup
  of the refused move is removed. A generated file edited after the snapshot refuses
  the move instead of being replaced, and a path settle cannot hash refuses the
  switch instead of being overwritten. What remains, as the kit documents it: a
  write inside that one process between its `lstat` of a path and its write of that
  path (a plain checkout has the same window); a named file deleted after the
  comparison (the target's content is written there: the deletion is lost, no
  content is); a same-size, same-inode write that restores an older mtime within
  the second of the file's previous ctime; and an ignored file at a path expected
  absent. Hooks, fsmonitor and repository filters never run.
- A hook the host kills with SIGKILL can leave a foreground settle running (a TERM,
  INT or HUP stops its group and removes its output). Settle is safe to
  interrupt: each move builds to the side and switches once, and a run that stops
  is repeated by the next one.
- GitHub Copilot's session-start `source` values are unconfirmed. An unknown value
  runs the background mode, which never changes the checkout.

## Alternatives rejected

Hooks only would see a merge mid-session only at the next submit. A monitor only
would not work on a host without monitors and would put a long-lived process near a
checkout. Merging the base into okfit's branch, or opening a second pull request,
was rejected as above. Force-pushing without a lease, or to any branch but okfit's
own, could overwrite a person's commit, and pushing to a branch in the merge queue
would dequeue it; both are failures even when they work. Resubmitting a closed pull
request would undo a person's decision. Letting a knowledge repository's own config
set background signing would let a repository decide what signs on a user's behalf.
Printing a title, body or check output in the monitor would deliver text the
knowledge repository controls to the model.

## Consequences

A merge returns the checkout to its followed branch with no person, a collision in
generated files repairs with no agent, and a real conflict reaches the agent as files
with markers plus one command. Submit and settle share a lock, so two runs never
interleave on one checkout, a record and the lease route. One half-made state can
exist, an update that pushed before its checkout move finished, and the
unfinished-move gate finishes it first. The lease and the caps mean a stuck pull
request ends in a reported entry. Settle is
built and not yet merged or released; submit, which it extends, is released.
