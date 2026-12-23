---
type: Decision
title: The config marks a bundle private, and okfit never looks its visibility up
description: "A bundle is private when the project's config says private = true on its [bundles] or [checkouts] entry, and any true wins. okfit asks no server who may read a repository. What the mark does is one finding: a public CLAUDE.md, AGENTS.md or README.md names one of its concepts, reported without what it named."
status: draft
tags:
  - security
  - config
  - bundle
sources:
  - resource: ../../packages/engine/src/config/set.ts
    title: How the entries that name a bundle decide whether it is private.
  - resource: ../../packages/engine/src/validate/privateNames.ts
    title: The finding, what it reads and what counts as naming a concept.
  - resource: ../../packages/engine/__test__/config/private.test.ts
    title: What each config file can and cannot change.
  - resource: https://github.com/okfit-dev/okfit/issues/735
    title: The ticket.
generated:
  by: okfit/claude-code
  at: 2026-12-23T21:20:19Z
x-okfit-integrity:
  generated:
    body: 2b523e69df2203a2
---

# The config marks a bundle private, and okfit never looks its visibility up

## Context

A public repository can mount a private bundle, in a clone git ignores or a submodule few can fetch. An agent that has read
it then writes `CLAUDE.md` or a README, and a link such as `decisions/<what we are about to do>.md` tells every reader of
the public repository that the concept exists. The id alone is often the secret.

## Decision

- **The config says it.** `private = true` goes on `[bundles.<name>]` or `[checkouts.<name>]`, default `false`. A private
  checkout makes every bundle in it private. `[bundle]`, the project's own bundle, has no such key: it is as public as the
  project.
- **Any `true` wins.** No other entry, no local file and no config inside the mounted repository can undo one. [The local
  file](local-config-file.md) may add one, for a bundle only that file declares or for one user's caution.
- **One finding reads it.** `private-concept-named`, `warn` by default, is about [the bundle set](../glossary/bundle-set.md),
  as `config-local-tracked` is. It reads `CLAUDE.md`, `AGENTS.md` and `README.md` at any depth of the project, outside every
  bundle and checkout, and not what git ignores. A link, an `@path` import, a named reference or an id in a code span counts
  when it resolves to a concept of a private bundle that is present.
- **The way in may be public.** A link to the bundle's root or its root `index.md` is not reported: it says that a bundle
  exists, which the committed config says too. An id that a bundle that is not private also holds is not reported.
- **The report repeats nothing.** CI logs of a public repository are public. The message gives the file, the place and how
  the mention is written, and never the id, the path, the title or the link's text. It names the bundle only when the
  project's committed config writes the name; otherwise it says "a private bundle".

## Alternatives rejected

- **Asking the host whether the repository is private.** It needs the network and a login, so a run would answer differently
  offline, in CI and for each user, and it works only where okfit knows the host's API. A repository's visibility is also not
  the question: a team may keep a bundle's contents out of its README while the repository is still open to the company.
- **Treating a bundle that only the local file declares as private.** People use that file for their own mounts of public
  bundles too, and a rule nobody wrote is hard to switch off.
- **A posture with levels.** One boolean answers the one question asked, as with [secrets](secrets-through-betterleaks.md).
- **Quoting the mention to make it easier to find.** The file and the range are enough, and the quote would be the leak.

## Consequences

A checkout of the public repository alone, CI's as a rule, has no private bundle present, so nothing is judged there: the
finding is for the machine that holds both, before the push. A bundle nobody marked is not protected. The language server
does not show the finding, since listing the files asks git and an edit to a README outside every bundle revalidates nothing.
