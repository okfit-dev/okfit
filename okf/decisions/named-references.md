---
type: Decision
title: A reference to another bundle or to code is name:path, declared per bundle, with four outcomes
description: "A concept refers into another repository or bundle as <name>:<path>, a URI whose scheme the bundle declares under [references] with a repository identity; the consumer maps it to a checkout or to its own repository, and relative links between sibling bundles of one knowledge repository need no declaration. A reference resolves, is not mounted (info), is missing (warn) or is undeclared (warn)."
tags:
  - architecture
  - config
sources:
  - resource: ../../packages/engine/src/validate/references.ts
    title: resolveReference, referenceFindings and referenceValues.
  - resource: ../../packages/engine/src/graph/runSet.ts
    title: The cross-bundle edges, including relative sibling links.
  - resource: ../../packages/core/src/Reference.ts
    title: Reference.parse and the reserved schemes.
  - resource: ../../packages/core/src/RepoIdentity.ts
    title: Repository identities are compared after normalising.
  - resource: ../../packages/core/src/LintTable.ts
    title: The four reference lint codes and their default severities.
  - resource: https://github.com/okfit-dev/okfit/issues/444
    title: The design questions this Decision answers.
  - resource: https://github.com/okfit-dev/okfit/issues/722
    title: How a change to cited code is to be recorded, decided and not built.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: fc47798df335762b
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 7de38f14ccb844d2
    resources:
      '../../packages/engine/src/validate/references.ts': 2c0581bf1b0d3882
      '../../packages/engine/src/graph/runSet.ts': 322d251fb193d2bf
      '../../packages/core/src/Reference.ts': 9fae0fc4e1435d16
      '../../packages/core/src/RepoIdentity.ts': 9ce68ad3c8018670
      '../../packages/core/src/LintTable.ts': fb43ce02ab06021f
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-24T02:21:58Z
  - by: human:spencer
    at: 2026-12-27T17:34:59Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# A reference to another bundle or to code is name:path, declared per bundle, with four outcomes

## Context

OKF v0.3 section 6 says a link or path that resolves outside the bundle root is
external and must not be read from the local filesystem as an OKF link. A
reference between bundles, or from a bundle into the code it describes, is
therefore not an OKF link: okfit resolves it one layer up. The test is
**crawlability for agents**: an agent reading a concept must be able to turn any
reference in it into a file it can open, wherever the bundle is mounted.
Clickability for people is secondary.

## Decision

**The written form** is `<name>:<path>`, for example
`company:packages/api/src/auth.ts` or `kit:decisions/heading-slugs.md`. It is
a URI with the name as its scheme, so OKF treats it as external and other tools
ignore it. okfit reads it in `resource`, `sources[].resource`, every path field
the type declares (the set `okfit mv` rewrites, `x-okfit-renders[].path`
included) and in body links, images and definitions that the graph classes as
`url` or `external`. The path is relative to the root: a leading `/` is dropped,
a `#fragment` or `?query` is dropped, and the written `.md` is part of it. An
empty path names the root directory itself.

**Declaration.** A name is interpreted only when the bundle's own config
declares it:

```toml
[references.company]
repo = "savvy-web/company"      # what "company:" means in this bundle

[references.kit]
repo = "savvy-web/okf-sandbox"
path = "kit"                    # a directory in that repository
```

`repo` is `owner/name` (GitHub) or a git URL; identities are compared after
normalizing, so the `https` and `ssh` forms of one repository are equal. `path`,
when present, is a relative directory inside the repository. A name is
declared by the bundle, not the consumer, so it travels with the bundle.

**Mapping.** The consumer maps the declared repository to a checkout it
declares with the same repository, or to its own repository (the top-level
`repo` key, else the `origin` remote of the project root), where it resolves to
the project root. So a bundle mounted in its subject repository resolves
`okfit:packages/core` to the project root.

**Outcomes**, all per reference, never an error:

- **Resolved.** The root is present and the target exists: a graph edge when it
  is a concept of a loaded bundle, a checked citation when it is a file.
- **Not mounted** (`reference-not-mounted`, `info`). The repository is not
  present here, or its root leaves the repository through a link: the reference
  is not checked.
- **Missing** (`reference-missing`, `warn`). The root is present and the target
  is absent, or leads out of the root. A root whose own `path` names no
  directory in a repository that is present (a typo) is missing too, with a
  message that names the root's `path` and the repository.
- **Undeclared** (`reference-undeclared`, `warn`). A value shaped
  `<valid-name>:<path>`, in a bundle that declares at least one reference, or as a
  Publication's render source in any bundle, whose name no `[references]` table declares. URLs, `mailto:` addresses and drive
  letters are never undeclared references.

A fifth lint, **`reference-local-only`** (`info`), flags a bundle declared in a
committed config that references a concept in a bundle declared only in the
local config file: a clean clone cannot check it, and the name leaks. It is
advice; leaking a name is the author's call.

**Between sibling bundles of one knowledge repository** a plain relative link
(`../kit/decisions/x.md`) is enough, because siblings keep their relative
positions in every mount. okfit resolves it into a `sibling` edge of the graph
when both bundles are loaded, and stays silent when the sibling is absent, as it
does for any external link. Everything else (own bundle to mounted bundle, any
bundle to code) uses the named form.

## Cited code

**Drift of cited code is recorded as a content digest per cited file, not as a
commit id.** The maintainer ruled this on 2026-12-21 (`issue 722`). The digests
are under the key `x-okfit-integrity.verified.resources`, described in
[integrity frontmatter](../interfaces/integrity-frontmatter.md#digests-of-cited-files).
The accepted cost is that a moved or renamed cited file reads as missing, not as
changed. How a change shows is in
[changed code is its own signal](cited-code-changed-signal.md).

## Alternatives rejected

A relative path everywhere works with no tooling but only while both bundles
keep the same relative position, which a mount at another path breaks. A URL to
the bundle's home is spec-clean and clickable but verbose, and okfit would have
to map it to a mount anyway. A scheme of okfit's own, fixed in the tool, would
not say which repository a name means. Letting the consumer declare reference
names would make a bundle's references mean different things in different
repositories.

A commit id of the subject repository, as the record of cited code, needs history
that a shallow CI checkout or a mounted clone may not have, and it changes on every
unrelated commit.

## Consequences

Reading a reference touches the disk only under a reference root that resolved
to a declared checkout or to the consumer's repository (see [A bundle's project
root is its own, and a reference root widens what okfit may read](per-bundle-project-root.md)).
`reference-not-mounted` means "not checked", and never "passed". `okfit mv`
rewrites a named reference that another writable bundle holds to the moved concept, and
lists the ones it leaves (see [okfit CLI](../interfaces/cli-commands.md#okfit-mv)). A
sibling link is a graph edge only; no lint judges it.
