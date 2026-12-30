---
type: Decision
title: mount holds a submodule's pin, update moves and stages it, and okfit never commits in the consumer repository
description: "okfit bundles mount makes a checkout present at the commit its pin names and never moves a pin; okfit bundles update fast-forwards and, for a submodule, stages the new gitlink; neither command commits, pushes, resets, cleans or discards local work, and a checkout it cannot vouch for is skipped, not an error. Only okfit bundles submit and okfit bundles settle commit and push, in a writable checkout's own repository, and settle never moves the consumer's pin."
tags:
  - architecture
  - security
sources:
  - resource: ../../packages/engine/src/mounts/plumbing.ts
    title: mount, update, the skip reasons and the staged pin.
  - resource: ../../packages/cli/src/commands/bundles.ts
    title: The bundles, bundles mount, bundles update and bundles add commands.
  - resource: ../../packages/engine/src/submit/publish.ts
    title: The local okf/local commit and the push, the one place okfit commits in a checkout.
  - resource: https://github.com/okfit-dev/okfit/issues/447
    title: The mounts slice of the multi-bundle epic.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: d0aab5b01dff6add
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 60d6457f7c1df12b
    resources:
      '../../packages/engine/src/mounts/plumbing.ts': a89a3554a81c83e5
      '../../packages/cli/src/commands/bundles.ts': 6dc33be403dd0965
      '../../packages/engine/src/submit/publish.ts': 2d94fd57445793aa
verified:
  - by: human:spencer
    at: 2026-11-30T20:02:32Z
  - by: human:spencer
    at: 2026-12-03T23:14:35Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# mount holds a submodule's pin, update moves and stages it, and okfit never commits in the consumer repository

## Context

A submodule's pin is a commit the consumer repository recorded on purpose, so CI
reads the same knowledge a reviewer saw. A clone has no pin. Two operations
could be one: "make it present and current". They are two because a fresh
checkout of a project must not silently change what the project's history says.

## Decision

- **`okfit bundles mount [name...]`** makes each managed checkout present: it
  clones a missing `kind = "clone"` and adds or initializes a missing
  `kind = "submodule"`. A submodule already there stays at its pinned commit;
  `mount` never moves a pin. A clone gets a `.git/info/exclude` entry so git
  ignores it. The new `.gitmodules` entry and gitlink are staged, never
  committed.
- **`okfit bundles update [name...]`** fast-forwards each managed checkout to the
  remote branch it follows (the declared `branch`, else the remote's default).
  For a submodule it stages the new commit as the new pin. The user commits.
- **okfit never commits, stages or pushes in the consumer repository.** `mount`
  and `update` run no `reset`, `clean`, `stash`, forced checkout, `commit` or
  `push`, and stage nothing but a pin. The two commands that commit and push
  are `okfit bundles submit` and `okfit bundles settle`, and only inside a
  writable checkout's own repository (see [bundles
  submit](bundles-submit-flow.md) and [bundles settle](bundles-settle-flow.md)):
  submit pushes the submitted change, and records each in-flight change as a
  local, unsigned commit on the checkout's `okf/local` branch, so the agent keeps
  reading what it wrote. Settle rebuilds those local commits when a pull request
  merges, closes or conflicts, and returns the checkout to its followed branch
  once nothing is in flight. It never moves the consumer's pin: when the
  checkout's commit differs from the gitlink the consumer records, it reports the
  drift and names `okfit bundles update`, which stays the only command that moves
  and stages a pin. A checkout that is dirty, ahead,
  diverged, on another branch, detached, wired to another remote, mid-operation,
  has a leftover module directory, is unborn, has no followed branch, or whose
  own git config okfit cannot vouch for (see [the untrusted-git
  rules](untrusted-checkout-git.md)) is skipped with its reason. A skip is a note
  and exit 0, because a developer's unfinished work is not a failure.
- **A refusal by the remote is `unavailable`, exit 0.** A job without access to a
  private bundle gets the same result as a public clone without the mount, and
  `okfit validate` then reads what is present (see [A missing mount is not
  mounted](missing-mounts.md)).

## Alternatives rejected

One `sync`-style command that mounts and moves the pin would change recorded
history on a plain `git clone` plus `okfit bundles`. Letting okfit commit the
new pin would take a decision away from review and put a commit in a repository
whose hooks and signing okfit does not control. Resetting or cleaning a dirty
checkout to make it current would discard a contributor's work in a mounted
bundle, which is where people write.

## Consequences

Keeping a pin current is two steps: `update`, then commit the staged gitlink.
Exit codes are in [CLI exit codes](cli-exit-codes.md): `1` is a git failure on
one checkout or a named invalid checkout, never a skip.
Related: [managed checkouts](managed-checkouts.md).
