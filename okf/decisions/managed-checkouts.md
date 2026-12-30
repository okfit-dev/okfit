---
type: Decision
title: okfit manages only the checkouts that declare a kind, and shares nothing with silk's .repos/
description: "A checkout is okfit's to change only when its table sets kind to submodule or clone; kind path or no kind is reported and never written to, and okfit's checkouts and silk's vendored .repos/ are separate things with no shared manifest."
tags:
  - architecture
  - config
sources:
  - resource: ../../packages/engine/src/mounts/run.ts
    title: inspectCheckouts, mountCheckouts and updateCheckouts map declared checkouts onto the plumbing; an unmanaged one is inspected only.
  - resource: ../../packages/engine/src/mounts/plumbing.ts
    title: The only code that runs git commands which change a checkout.
  - resource: https://github.com/okfit-dev/okfit/issues/447
    title: The mounts slice of the multi-bundle epic.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: aa66b33977d36181
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: d8cc322062ac3522
    resources:
      '../../packages/engine/src/mounts/run.ts': 4c2f0eaf0be0a704
      '../../packages/engine/src/mounts/plumbing.ts': a89a3554a81c83e5
verified:
  - by: human:spencer
    at: 2026-11-30T20:02:31Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# okfit manages only the checkouts that declare a kind, and shares nothing with silk's .repos/

## Context

Slice 2 of [the multi-bundle epic](../roadmaps/multi-bundle-sets.md) lets
okfit make a declared checkout present and bring it current. A repository can
already hold other checkouts that okfit did not make: a hand-made submodule, a
clone someone keeps for reference, and the vendored `.repos/` directory that
silk's `savvy repos` manages. okfit must not rewrite any of those because a
`[checkouts.<name>]` table happens to point at one.

## Decision

- **`kind` is the consent.** A checkout is okfit-managed only when its table
  sets `kind = "submodule"` or `kind = "clone"`. A `kind = "path"` checkout, or
  one with no `kind`, is read and reported (`not managed by okfit`) and never
  written to, and `okfit bundles mount` and `update` say so. It is also never
  fetched, even with `--fetch`.
- **No shared manifest.** okfit's checkouts live in `okfit.toml` (or the local
  file) and silk's live in `.repos/config.json`. The two tools manage separate
  things and need not agree; neither reads the other's file. A silk-managed
  directory can still be declared as a `kind = "path"` checkout so okfit reads
  its bundles without ever touching it.
- **One module runs the git.** The code that changes a checkout lives in the
  engine's `mounts/` module, whose input is plain plumbing (URL, path, kind,
  sparse selection, branch) and which knows nothing of bundles or config, so it
  can be lifted into a shared submodule package later.

## Alternatives rejected

Delegating to `savvy repos` would make okfit depend on a tool most consumers do
not install, and silk's manifest would become a second source of truth beside
`okfit.toml`. Managing every declared checkout whatever its kind would let a
reference-only declaration move a pin or fast-forward a clone nobody asked okfit
to touch. Printing the git commands and leaving them to the user fails the
one-command goal and gives CI and agents nothing to call.

## Consequences

Declaring a checkout does not authorize okfit to write it: the author states the
kind. Slice 1 configs, which accepted `kind` and ignored it, keep their meaning
until someone adds `submodule` or `clone`. A shared format with silk waits for
the later extraction; until then a repository that uses both tools declares each
checkout in one place.
Related: [A bundle is a path, and a mount is how it gets
there](bundle-mounts.md), [mount pins](mount-pins.md).
