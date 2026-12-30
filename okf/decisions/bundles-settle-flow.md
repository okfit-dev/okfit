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
  - resource: ../../packages/engine/src/settle/carried.ts
    title: The commit that holds the working edits while a move is made, and its private ref.
  - resource: ../../packages/engine/src/settle/putBack.ts
    title: How a stopped move's edits are put back.
  - resource: ../../packages/engine/src/settle/restore.ts
    title: What `--restore` writes.
  - resource: ../../packages/engine/src/submit/whole.ts
    title: How an update tells that a file lacks a part of the pull request's change.
  - resource: ../../packages/engine/src/settle/trust.ts
    title: Which recorded commits are held or okfit's own, adoption, and the split of retired commits.
  - resource: ../../packages/engine/src/submit/markers.ts
    title: How a listed conflict path is read, and when it leaves the list.
  - resource: ../../packages/engine/src/submit/leftoverTrees.ts
    title: The removal of a killed run's worktrees and branches.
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
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: 6fd83787d3d79dec
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: be22a83b56473536
    resources:
      '../../packages/engine/src/settle/run.ts': 15b84a457ed03934
      '../../packages/engine/src/settle/entry.ts': 7a05d2dcfd5a5412
      '../../packages/engine/src/settle/rebuild.ts': 957d2ce4b9d839d6
      '../../packages/engine/src/settle/checkout.ts': 7d1e45ebacbd6e9e
      '../../packages/engine/src/settle/moves.ts': 8995d5a5e3849866
      '../../packages/engine/src/settle/carried.ts': b2a4acdf79c5723b
      '../../packages/engine/src/settle/putBack.ts': 2dcf5c38a8a7b573
      '../../packages/engine/src/settle/restore.ts': 86385b2fd2cf62ce
      '../../packages/engine/src/submit/whole.ts': 90dad992083298a1
      '../../packages/engine/src/settle/trust.ts': ffae8a311e0f985a
      '../../packages/engine/src/submit/markers.ts': 6ee45eb19bd16cb2
      '../../packages/engine/src/submit/leftoverTrees.ts': 80c2a76323a20f0a
      '../../packages/engine/src/submit/inflight.ts': b92c67dccc5a5284
      '../../packages/engine/src/submit/lock.ts': dcb12a549370aa22
      '../../packages/engine/src/submit/update.ts': 1b7aad05cbe553cf
      '../../packages/engine/src/submit/settleStep.ts': 984d1dd60d4b82d3
      '../../packages/cli/src/render/settle.ts': 82b266b17e222408
      '../../plugin/src/settle-monitor/main.ts': 123129737c47f48f
verified:
  - by: human:spencer
    at: 2026-12-03T23:14:39Z
  - by: human:spencer
    at: 2026-12-05T23:44:26Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-24T02:21:58Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-27T06:47:27Z
  - by: human:spencer
    at: 2026-12-27T15:41:36Z
  - by: human:spencer
    at: 2026-12-27T17:34:59Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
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
checkout's files, index, `HEAD` or branches, but for the leftovers of a killed
replay (see Known limits); it may fetch, push under the lease, ask for auto-merge
and write the record. `--check` reads only. An action that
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

1. The checkout's git config passes the allowlist, and the record entry is vetted:
   the branch pattern has a namespace (a literal prefix ending in `/`), the topic is
   a topic, the branch is exactly the name okfit gives that topic, and it is not
   the followed branch. The record is a file an agent can edit, so nothing is
   fetched or pushed for an entry that fails.
2. The entry records a pull request, else a refusal. The origin is not a local
   repository.
3. The remote branch holds the recorded `pushedCommit`, else `Foreign`.
4. That commit is exactly one commit beyond the base the tree was built on, and its
   message carries `Okfit-Topic: <topic>` as a trailer line (text anyone can write; the
   lease and the recorded commit are the real guard).
5. The pull request is the one okfit opened for that branch into the followed
   branch in this repository, open, out of the merge queue, and headed at
   `pushedCommit`. Its head must be a branch of the pull request's own repository:
   a pull request whose head is a fork, or a deleted repository (read from
   `headRepo`), is not okfit's and is refused.
6. The push is the explicit lease. A push the lease refuses is `Foreign`. A push that
   reports failure is checked against the branch read again, up to four times over a few
   seconds while that read itself fails, and counted as pushed when the tip is the
   commit okfit made. The record names that commit (`attemptedCommit`) from just before
   the push, so when the branch stays unreadable for longer, the next run that finds the
   pull request headed at it takes it as `pushedCommit` and counts the repair.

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
file has of its own. That is what it held just before the change that conflicted was
applied, plus what that change adds, up to the count of the version of the file that
holds the most, and always at least two below what the file holds right after (or 0),
so a file nobody has touched since is always over its baseline. A path already listed
keeps its lower baseline, so a second move over settle's markers does not raise it. A
path is clear at or below its baseline, so a document that shows a conflict example is
not stuck.

`submit` refuses (`unresolved-conflict`, for any topic) while a listed path holds
more marker lines than its baseline. Marker files are read with a bounded, confined
read. A listed link is judged by its own target text and a file longer than the cap
is read whole; either counts as unresolved when it holds more marker lines than its
baseline or cannot be read, and so does a path behind a directory link that stays in
the checkout. A path that a link in a directory above takes out of the checkout is
dropped from the list and named in the submit's output, but only when git does not
track it and no `needs-resolution` entry names it. Otherwise, or when git cannot say,
it stays listed and refuses: once the directory is put back its markers are in the
checkout again, and a record that had forgotten the path would let a submit push
them. A submit under the topic of a
`needs-resolution` entry, and only that, updates its pull request: the working edits
(the fix) go on top of the entry's change as one commit, pushed through the same
lease, and the caps reset (`Updated`). The old local commit joins the record's
`retired` list until the checkout has been rebuilt onto the new pushed commit.
`--title` replaces the commit's subject and, once the record is written and the checkout
move tried, the pull request's title; the body and the trailers stay. A title GitHub
does not confirm is reported and fails nothing. An update with nothing to push sends no
title and leaves the mark. It names `--drop` as the user's call, after the patches under
`okfit-settle/`, since one of them may hold the only copy of an edit, and once a run has
reported a backup whose move finished, a settle that moves nothing does not name it
again. A submit under another topic is `Held` behind a marked entry, with the topic to
resolve named. `submit` runs a foreground settle first and no longer prunes merged or
closed entries silently: an entry settle could not settle refuses the submit
`unsettled`.

### The checkout is built to the side and nothing is lost

The new state is built in a side tree and switched to in one step. Every carried
working edit is backed up under the git directory's `okfit-settle/` before the
switch. A backup is deleted only when the working tree holds exactly those bytes, or
when the move it was made for was refused before anything moved, so the edits are still
where they were, and nothing there is ever overwritten (a taken name gets a `-<n>`
suffix; a withdrawn or dropped change whose patch is already there, byte for byte, is not written again). The backup a Resolve makes has the topic of its entry in its name
(`unsubmitted-<topic>-<commit>.patch`), and the report prints that topic; any other
backup is `unsubmitted-<commit>.patch`. The report says what was `saved` (this run),
what is `leftover` (backups that may hold edits the working tree lacks), `unapplied`
(saved, to be checked) and `conflicted`. Edits to generated files (`index.md`,
`log.md`) are not saved, since `sync` regenerates them; a replaced one is named
`overwrittenGenerated`. A checkout move that fails leaves its entries in the record as
they were and stops further moves in that run.

Every path about to be applied again is listed in `conflicted` before the switch, and
the first record write after it narrows the list to the paths that hold markers. A run
killed in between therefore leaves no marker file unlisted, where a submit could push
it. Listing too much is harmless, since the next submit takes off a path that holds no
conflict. An index such a run left unmerged is reset by the next foreground settle when
every unmerged path is a listed one; any other unmerged path is the user's own merge
and the move is refused.

A backup of unsubmitted edits opens with a line that says its move stopped and lists
each path with its blob id and mode. `git apply` skips that line. It comes off when the
run that kept the file has made its report, not when the move ends, so a run killed in
between leaves it. Every foreground settle, one with nothing in flight included, names
in `leftover` each file that still has the line while the working tree does not hold
exactly the edits it lists. An update's outcome names no backup, so a backup an update
kept is named the same way. This is a notice and no more: nothing is refused, no
command is printed for the file, okfit never deletes it, and the notice can be needless
once the files are edited further. It is what a stop leaves when nothing is recorded to put back: one of an older okfit, or one whose commit git no longer has.

A move that is stopped is finished, not only reported. Before the switch of every move that carries working edits, okfit writes them into the repository as one commit, points the private ref `refs/worktree/okfit/carried` at it and names it in the record as `carried`. Once the edits are back and the record is written, the record lets go of the commit and the ref is removed. While `carried` is set, the next foreground settle, the one each submit runs first included, puts back what the files lack before it does anything else. It needs no network and no token for that. Each edit is merged three-way into the file as it is, so an edit made since the stop stays. What each file holds decides that, not only where `HEAD` is, since the user can have gone back to the old commit since. A clash gets listed conflict markers where the switch is known to have been made. Elsewhere the user may have typed over the edit, so the file stays. That edit, and one no file can hold (one side deletes the file, a link, binary content, a path outside a sparse checkout), stays in the backup, which that one report names. When no backup of the move holds such an edit any more, because the user deleted or changed the file, okfit first writes a new one from the commit and names that. The commit is let go only once every edit that no file holds is in a backup. If the backup cannot be written, nothing is changed and the next settle tries again. A path the user staged after the stop stays staged as it was, while a later move, like any move, keeps the working version only. A run whose move stopped makes no second move while the edits are set aside, since that one's commit would take the place of the first. A stop in the middle of this is finished by the next run, and a second settle then changes nothing. When it fails, the submit is refused `unsettled`. A background run, a remote-only run and a check only report `finish`, and touch nothing.

The commit holds untracked, deleted, binary and executable files and links as they are. An ignored file is not in it, since no move touches one, nor is an edit to a generated file. It is unsigned, no hook runs for it, and the user's index, stash and branches do not change. Its ref is outside `refs/heads`, so no branch list shows it, and every push okfit makes names its own refspec, so none sends it. The record is a file, so a commit it names is used only when the private ref names it too and it has the shape okfit gives it.

A foreground settle also puts back a recorded, trusted local commit that neither `HEAD`
nor `okf/local` holds, by one rebuild, when no other move of the run rebuilt the
checkout. It does not under `--drop`, while an entry is invalid, or in the settle step
a submit runs: the submit refuses a lost commit itself and, on `okf/local` too, names
this foreground settle as the way to put it back.

### An update never takes a part of the change out unasked

An entry with no local commit has its whole change in the working files, so an update replaces the pull request with what they hold. Before it pushes, submit compares the two file by file, against the last commit okfit pushed. For each file that commit changes, generated ones aside, the change is applied three-way to what the update would push. When that changes the file, the file lacks a part of the change. When it changes nothing, the change is there. A clash means that someone edited those lines, which is a resolution or a fix, so it counts as there too, unless the file is exactly the followed branch's, or exactly what an earlier version of the change makes of it. For that the entry keeps the last 20 commits its own updates replaced (`replaced`): a file that reads as before a pushed fix holds nothing anyone typed since, and `--restore` brings the fix back. A rename is a deletion and a new file, each compared on its own. A followed branch that moved is no difference, since changes are compared and not files.

When a file lacks a part, submit refuses with `change-incomplete`, pushes nothing and leaves the files alone. The message lists the files and gives both readings: the edits were lost, or the followed branch's version, or an earlier one of the change, was kept on purpose. It asks for the list to be checked with the user first, since okfit cannot tell the two apart, and prints a command for each.

`okfit bundles settle <checkout> --restore <topic>` puts the missing part back. It is foreground only and needs exactly one named checkout. It writes only the files the refusal lists, merges into each what it holds now, and saves the edits of those files as a patch first. A clash gets listed markers. Where no file with markers can be written, the file gets the pull request's version, which only happens to a file that held no edit. It does nothing else for that entry, since landing or resolving it would move the change it puts back.

`okfit bundles submit <checkout> --topic <topic> --title <text> --confirm-removed` lets the listed changes go. One flag covers the whole list, and also a file lost after the refusal was read, so the outcome names every file whose change left the pull request. The new commit is the one the next update is compared with, so nothing is asked twice. An agent must not add the flag without the user's answer.

A marked entry with a clean checkout names the restore beside the drop. An entry whose pull request somebody else pushed to is still refused as `foreign-commit`, with or without the flag.

### The unfinished-move gate

When an update pushed and the checkout move after it failed, the old local commit is
kept in `retired`. The next foreground settle or submit finishes that move first and
does nothing else if it fails. A remote-only run, a check run and a submit `--check`
skip or refuse such a checkout: `needs-foreground` with action `finish`, or
`unsettled`.

A `retired` commit marks an unfinished move only while its topic has an entry with no
local commit and a recorded pushed commit. It is then kept whether the checkout holds
it or not: a finish that stopped after its switch leaves it held nowhere, and it still
names the change to finish with. With no such entry it leaves the record when the
checkout does not hold it, or when the followed branch does.

When the checkout does hold it, it is an orphan. Any move would take it out of `HEAD`
with its change saved nowhere, so no move is made, and it gets a row of its own whose
next step is a drop: `--drop <topic>` saves its change as a patch, moves the checkout
off it and removes the record item last. All orphans must be named in one run. A held
`built` commit that no entry accounts for is treated the same way. A submit runs its
settle step for a record that names only such commits too, and is refused `unsettled`
while one is left.

An unfinished entry whose finish keeps failing cannot be dropped while the checkout
holds an orphan or the record an invalid or untrusted entry, and one of those the
checkout holds cannot be dropped without it. So the report first prints one drop that names all the others, which is
enough when the finish then succeeds, and under the unfinished entry a drop that names
them and that entry.

### The record, the lock and the printed text

The in-flight record is version 2 (a version 1 file still reads): each entry adds
`pushedCommit`, `state`, `reason`, `conflictPaths`, `repairs`, `requeues`,
`rejections` and `attemptedCommit`; the file adds `conflicted` and `retired`. Two entries with one valid topic
fail the decode. Settle and submit each hold a lock in the git directory,
`okfit-settle.lock`, for a whole run on one checkout; a second run is `busy`. The lock
is the kit's `AtomicFile.withLock`: the lock file carries a token, and the CLI gives the
engine the real process id, the host's name and a liveness probe, so a dead owner's lock is taken over at
once, and one that another host wrote is judged by its age alone; a lock file that does not parse is judged stale by its modification time, and a
lock dated more than 60 seconds ahead is stale. Before it builds, each checkout move
removes what a killed run left: a worktree at one of okfit's temporary paths, when it is
on the side branch `okfit-settle/checkout`, or detached, clean and without a person's
commit, and then that side branch. One on any other branch stays. A replay's worktree on
its own `okfit-submit/` branch stays here, as it is the only proof that a branch with no
commit of its own is okfit's; the next submit or settle removes the two together (see
Known limits). A commit on the side branch that is neither recorded nor reads as one
settle built refuses the move instead, with nothing removed.

The record is a file an agent can edit and a killed run can leave behind the checkout,
so its commit ids are checked before anything acts on them. A commit is **held** when
it is reachable from `HEAD` or `okf/local`. It is **okfit's own** for an entry when the
last paragraph of its message has the lines `Okfit-Topic: <topic>` and
`Okfit-Branch: <branch>` of that entry, as every local commit okfit makes does.

- **`localCommit`** is trusted when it is held or okfit's own. Otherwise the entry is
  not pushed or rebuilt; it is reported, with `--drop` as the user's call.
- **`built`** ids, the commits a move is about to switch to, leave when they are not
  held, but only while the checkout is on `okf/local` and no move is unfinished, or
  when the followed branch holds them. There is no cap on their number.
- **`retired`** commits follow the unfinished-move gate above.

A git read that fails stops the run; it never counts as "not held", since record items
are removed on that answer. Being held is not required, because an interrupted move
legitimately leaves the record naming commits `HEAD` no longer has: the switch comes
before the record write. A forged commit that carries both trailers passes. That is
accepted, because whoever can write one into the git directory can already run hooks
there, and the lease and its guards still bound what is pushed.

**Adoption** covers the opposite gap, a commit okfit made and never got to write down.
A locked settle, before it moves, pushes or prunes anything, and a submit's update record
that commit for an `open` entry with no local commit and no `retired` item, and for an
entry whose local commit is not held while a `built` commit is its rebuilt copy. The
commit must lie beyond the followed branch, carry both trailers, and either be in
`built` or change exactly what the entry's pushed commit changes: the same paths, each
to the same mode and blob, generated files aside. The trailers are not enough here,
since an amend keeps them: a commit whose content the user changed is not adopted. For an
entry with no local commit, one with only its message amended and both trailers kept is,
since its content is the same. When several commits match, the run refuses and names them.

A commit neither recorded nor adopted refuses every checkout move, as a move would
orphan it, and refuses a new submit on `okf/local`, which would build on it, and an
update, which could push the pull request without its change. The refusals name such
commits and a way on that loses none of them. When no recorded commit is a clean place
to go back to, that way is to save them on a branch, delete `okf/local` and run a
foreground settle, which puts the local commits of the changes still in flight back. It
puts none back while an entry is invalid or names a commit that is not okfit's own, so
the message then says to drop that entry too. A submit that finds a recorded commit
gone, on `okf/local` or together with that branch, names the same settle. An update's
refusal differs in one step, since such a commit may be the resolution itself, committed
by hand: once saved on a branch, the commits are taken back as working edits with a
mixed `git reset` to a commit that holds every recorded one and no other (the fork point
from the followed branch when none is recorded). When `HEAD` has lost the recorded
commit of any entry, and the followed branch does not hold it, no reset is offered: the
files may lack that commit's change, so a reset would turn its undoing into a working
edit and the update would take it out of the pull request. No commit of the user's is
taken as a replacement for the recorded one. An amend carries both trailers, but so does
an older commit okfit made for the same entry, which a branch of the user's can still
hold after an update. An amended commit therefore gets the longer way too. The commit
the reset goes to must leave the followed branch where `HEAD` does, or the branch's
newer changes would read as edits. On a branch of the user's own the same commits are
named. There the reset is offered when `okf/local` holds nothing, or stands on that
commit, which the user then returns to; otherwise the way is back to `okf/local` first.
When only `okf/local` holds such commits and the checkout is elsewhere, the refusal
names them and sends the user back to it. An update never offers to delete that branch
without saving them first. A clean checkout and one with edits get the same answer.
Going back with `reset --keep`, as a new submit advises, would take the resolution out
of the files and the update would push without it. When no reset is offered on
`okf/local`, the way is the branch, the deletion of `okf/local` and the settle above,
then bringing the saved changes back.

The longer way brings changes back with `git cherry-pick -n`, one commit at a time and the
oldest first, never by copying whole files: the files on `okf/local` may hold a later fix
that a file from the user's branch lacks, and a copy would undo it without a word, where a
cherry-pick shows a conflict when both change the same lines. It shows none for what the
user removed from okfit's own commit. An amended commit, or one made after a soft reset,
does not hold the removed part, so the pick brings no removal, and the settle has put that
part back. Whenever `HEAD` lost a recorded commit, the text therefore names the `git diff`
from it to `HEAD` and has the user take the removed part out again by hand. It is said for
every such commit, since one made after a soft reset carries no trailer that shows what it
replaces. The diff also shows what the user's branch never had, such as a later fix, and
the text says that this must stay. An older commit okfit made for an entry in flight is named
apart, to be omitted. It is told by the topic's trailer and by one time for author and
committer, which an amend that resets the author's time keeps too, so the text adds "unless
you amended it". A merge is named apart as well, since it has no change of its own to
pick. When okfit has no local commit of the entry being updated, every way out that saves
commits also says that the files must hold the pull request's whole change, since the
update replaces it with what they hold, and names the pushed commit to see it and to pick
what is missing. A reset leaves the files as they are, and they may never have held that
change: it can be in a stash or on another branch.

The longer way starts only once every change to a tracked file is committed. Until then the
refusal says to commit them, in a commit of their own (`git add -u`, `git commit`), and to
submit again, which then prints the rest. The way back would otherwise undo some of them
without a word: `git switch` takes a deletion, or a staged revert to what the followed
branch has, as already done there, and the settle or a cherry-pick then writes the file
again. Committed, such a change is on the saved branch, among the commits to pick and in the
diff above. An untracked file does not ask for this, since git refuses to write over one. A
reset needs no such commit, as it leaves the files as they are.

An update asks for the same commit when `HEAD` lost the recorded commit of the change it
is for and holds none of the user's, as after `git reset HEAD~1`. The return to
`okf/local`, or the settle, would put back what the user removed there and the update
would push it. The new files of that commit can be untracked then, so every change
counts and the command is `git add -A`; on the followed branch the commit goes on a new
branch. When `git status` cannot be read, the refusal says that there may be uncommitted
changes and asks for the commit too. The commits to pick are all named, not only the
first five, since the one just made is the newest.

An update with nothing to push names the same commits and the same way instead of only
asking for an edit. When the followed branch already holds the change's local commit,
the refusal names the drop instead.

`--drop <topic>` (or `--drop '#<n>'`, the entry's 1-based position, which exists only
for an entry whose topic is not a valid topic) forgets an entry of exactly one
named checkout in a foreground run. The pull request is left open. An entry with a
local commit has its change saved as a patch first, from that commit when okfit made it
or when the drop takes it out of the checkout, else from the pushed commit. Whichever is
tried first, the other is the fallback. When neither can be read the entry still leaves
the record, and the outcome says that nothing was saved. When the patch came from a
commit that carries neither of the entry's trailers, the outcome names that commit. An
unfinished entry is saved from its pushed commit, else from its retired one. An entry
whose change is working edits saves nothing, and those edits stay in the working tree.
An entry whose local commit is not held needs no checkout move, so a commit okfit does
not know does not hold its drop back, unless the checkout holds a rebuilt copy.

Text from the record or GitHub is never printed as it is. The CLI report prints
okfit's fixed phrases plus validated values: a topic, a pull request number, a
sanitized one-line check name, and paths made printable and relative to the
checkout. The session-start line, the Stop reminder and the monitor print fixed
phrases plus a checkout name, a topic and a pull request number only: no check name,
reason or path. The session-start line also names the backup files a settle kept, by the one shape okfit gives them, since that settle may be the only run that names them. A line for an entry whose next step is a drop advises it: dropping is
the user's call, so the line names the command and never orders it. Diagnostic text goes to the CLI's stderr, never into JSON, and no
hook or monitor relays it. `settle` is a reserved
checkout name.

An unfinished move and a pull request that needs a person are also a finding, `checkout-unsettled`, in the editor and in `okfit validate`. Hooks and the monitor speak to an agent, and a person who works without one saw neither. The finding is read from the in-flight record alone and says what the monitor says, in the same words. It decides what is unfinished as settle does, so it goes when settle has finished the move. [What it reports](../interfaces/cli-commands.md#work-a-checkout-has-left-over) is in the CLI contract.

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
- What an update compares is only what okfit pushed. A fix that was never pushed and is discarded is not noticed, and neither is one a stopped move of an older okfit left in its backup, when the user has edited the same lines again. The backup is still named.
- An edit on the same lines counts as a resolution. When a file is taken back to the followed branch's version and those same lines are then edited, the update goes out without the pull request's text there, and nothing is asked. The same goes for a file whose change clashes and that holds only a part of it. A file that is exactly an earlier version of the change is the exception, unless git no longer has that commit or more than 20 updates came after it.
- An edit the user takes out on purpose after a stop, with `git restore` for one, comes back at the next foreground settle, which lists it in `put_back`. Okfit cannot tell it from one the stopped move took out. Take it out again after that settle.
- A run writes the time into the checkout's lock every 5 minutes, so it keeps the lock however long it takes. A lock not written for 15 minutes can be taken over: a machine that slept that long in the middle of a run can lose it to another run.
- A git command that was killed can leave `.git/index.lock` behind. Okfit does not remove it, and every move fails with git's own message until the user does.
- When the commit okfit pushed is neither in the checkout nor on the remote, nothing tells what the change was. An update, a `--restore` and a withdraw then change nothing and fail with `pushed-commit-gone`. The message gives the way out, which is the user's to choose: `--drop` the entry, which can save no patch then, and submit what the checkout holds as a new change. While the remote is only out of reach, the failed fetch is reported and nothing is forgotten.
- An edit made after a stopped move, right beside a line the followed branch changed, can come back with conflict markers although neither side is wrong.
- Nothing checks that the user took a removed part of okfit's own commit out again on the
  longer way out. A user who skips that step gets an `Updated` that still pushes it.
- When only `okf/local` holds commits okfit did not record, and `HEAD` did not lose a recorded
  commit of the change (it has none, or `HEAD` still holds it), an update sends the user back to
  it with `git switch okf/local` and does not ask for a commit first. A tracked file the user
  deleted elsewhere without staging the deletion, and that `okf/local` changes, is then
  written again without a word. Delete it again there before submitting.
- A submit of a new topic does not ask for a commit first either, nor does an update when
  `HEAD` lost only the recorded commit of another change in flight, which okfit itself can
  cause when a move stops halfway. The way back (the switch or the settle) puts that whole
  change into the files, also a part the user had removed and not committed. That change's
  pull request held the part all along. The same holds for a settle run by hand.
- A submit does not look for stopped backups. It lists earlier ones only when its
  settle step moved the checkout, and the one of a move that step finished.
- When an update finds that the base moved again, it pushes nothing and resolves the
  checkout onto the new base. When that Resolve fails, submit says that the checkout was
  left as it is only when it reads the same as before, and gives the move's own reason and what to do about it, with the switch back when `HEAD` is on a branch of the user's. Otherwise part of the edits may
  be only in the backup, so submit says that the files may have changed and sends the
  user to a foreground settle, which puts them back and names a backup of any it cannot. A rebuild or Resolve that fails
  after an update's push says the checkout was left as it is. When the update retired a
  local commit, the next settle finishes the move from it. When the entry had none (the
  conflict route) and the switch was not made, no settle does: submit says that the edits
  are still working changes, to be kept until the pull request is merged, and the settle
  that lands it clears them.
- The baseline is a count. When a document's own example is removed and settle's markers
  stay, the count can match and the markers pass. So can a half-resolved file: when
  settle wrote several conflicts and a counted example was removed, resolving one of
  them can bring the count down to the baseline with another still open. When both
  versions add an example of their own, a resolution that keeps both is refused until
  one is reworded. One that keeps an example the change removed can be refused the same
  way. The refusal names both ways out. A run killed between the switch and the write
  that narrows the list keeps the baseline listed before the switch, the most any
  version holds, without the two lines taken off for settle's own.
- A stopped backup is named although its edits are back when one of its files changed
  since, until the file is deleted. One left by an okfit from before the first line was
  written is listed only by a run that moves the checkout.
- A commit a killed submit made is not adopted when the followed branch changed the same
  file between the push and the checkout's base. It is refused as one okfit did not
  record, with a way on.
- What a killed run left is told apart by shape. A worktree at one of okfit's temporary
  paths goes with its uncommitted files when it is on okfit's own branch
  `okfit-settle/checkout`, where a killed build leaves files of its own that a person's
  cannot be told from. One on an `okfit-submit/` branch is the next point. One on any other
  branch stays, since a person switched it there. A detached one stays when it holds a
  person's work: a changed or untracked file (okfit writes none of its own there), or a
  commit beyond the followed branch that is neither recorded nor okfit's own by its topic
  trailer. It stays too when either cannot be read. A worktree that stays blocks nothing
  and no message names it, though it stands in a temporary directory the operating system
  may clear. An amend that also resets the author's time, of a commit on
  `okfit-settle/checkout` or `okfit-submit/<topic>`, reads as okfit's own.
- A submit, and a settle that may write (`--remote-only` included), remove the
  `okfit-submit/<topic>` branch and temporary worktree a killed run left before they push
  or move anything, when they can tell those are okfit's. A person's commit there keeps
  the branch and its worktree. So does a changed or untracked file beside okfit's own
  commit, since okfit leaves that worktree clean, and a status that cannot be read: no
  edit is lost where okfit can tell. That holds too once the followed branch has okfit's
  commit, after a merge commit or a fast-forward. A squash merge that keeps the message
  leaves such a commit at the followed tip too, so a later replay of the topic starts on
  it; the branch's reflog shows that okfit never committed there, and both go. When the
  reflog cannot show it (switched off, expired, or the run was killed while it made its
  local commit), both stay unless the worktree is clean. It cannot tell in a worktree
  with no commit yet, where the replay's own files are not committed either, nor for a
  file git ignores: those go with the worktree. A run that stops earlier leaves both for
  the next one: a submit with nothing to submit, refused by its first checks or with
  `--check`, and a settle with nothing in flight, with `--check`, or in the background
  behind an unfinished move or a commit left behind. A branch that stays blocks its topic
  with `branch-exists`, which names the branch and the git commands that show its commits,
  keep them and delete it, and says so when a worktree has to be removed first: one with a
  person's commit or edits, or one with no commit whose worktree is already gone.
- The lock is in the git directory, which each linked worktree of a repository has for
  itself, while branches and the list of worktrees are shared. When two linked worktrees
  of one knowledge repository are both checkouts, a run in one can take the live replay of
  the other for a leftover and remove it. That run then fails; its edits stay in its
  checkout.
- A push whose acknowledgement is lost while the remote stays unreadable is reported as a
  failed push. The next settle run recognizes it by the commit in the record. A submit that
  updates a marked pull request records no such commit: its push also holds edits that are
  still in the checkout, and a settle that took it over could rebuild the change without
  them. The branch is `Foreign` after that one.
- A hook the host kills with SIGKILL can leave a foreground settle running (a TERM,
  INT or HUP stops its group and removes its output). Settle is safe to
  interrupt: each move builds to the side and switches once, and a run that stops
  is repeated by the next one.
- GitHub Copilot's session-start `source` is `startup`, `resume` or `new`, as its hooks reference says. Every value but `startup`, an unknown one too,
  runs the background mode, which never changes the checkout's files.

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
released, in `@okfit/cli` 0.21.0, as is submit, which it extends.
