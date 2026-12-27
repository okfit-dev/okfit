---
type: Decision
title: A bundle's project root is its own, and a reference root widens what okfit may read
description: A bundle with its own okfit.toml has its own project root, the directory of that file, in a set run and a standalone run alike; the read boundary of repository-resources widens, per bundle, by exactly the reference roots that resolve to a declared checkout or the consumer's repository, each held to real-path containment, and containment that cannot be proved reads as missing or not mounted, never as an error.
tags:
  - architecture
  - security
sources:
  - resource: ../../packages/engine/src/config/set.ts
    title: "rootWithin and referencesOf: a reference root is local only when its real path stays inside the real checkout or project root."
  - resource: ../../packages/engine/src/validate/references.ts
    title: "resolveReference: the lexical check, then confinedReal; the escaped target is never stat'ed, read or passed to git."
  - resource: ../../packages/engine/src/validate/repository.ts
    title: confinedReal and realOrAbsent.
  - resource: ../../packages/core/src/OkfitConfig.ts
    title: "A reference root's path is rejected at decode unless it is a relative directory inside its repository."
  - resource: https://github.com/okfit-dev/okfit/issues/444
    title: The design questions this Decision answers.
generated:
  by: okfit/claude-code
  at: 2026-12-27T10:46:59Z
status: stable
x-okfit-integrity:
  generated:
    body: c6e3a19655cda979
  verified:
    by: human:spencer
    at: 2026-12-27T12:59:52Z
    content: b57d32a672494340
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-27T12:59:52Z
---

# A bundle's project root is its own, and a reference root widens what okfit may read

## Context

[Repository resources are classified by where they
resolve](repository-resources.md) draws one line: okfit may stat, list and ask
git about a file inside the project root and never touches one outside it. With
several bundles from several repositories, "the project root" has to say whose
root it is, and a bundle that cites code in another repository needs a way to
reach it without letting a hostile bundle walk the machine.

## Decision

**Each bundle has its own project root.** For the project's own `[bundle]`
bundle it is the consumer's root, as before. For a bundle with its own
`okfit.toml` it is the directory of that file (the bundle's directory), in a set
run and in a standalone run alike. So a mounted bundle's relative path that
climbs out of it is `resource-outside-project` (`info`) in both runs, and such a
bundle names code through `[references]`. This keeps "the same findings alone".

**A mounted code repository's own bundle keeps its repository as its root.** Such a bundle has no `okfit.toml` of its own: [the checkout's project config names it](config-authority.md), and its project root is the checkout's directory, as it is at home. So a path such as `../../src/index.ts` is checked rather than reported as outside the project. The checkout is still the boundary: a `[bundle] path` that leaves it, in its text or through a link, makes the bundle `invalid`, and nothing outside is read.

**The read boundary widens by exactly the reference roots that resolved.**
okfit may stat, list and ask git about a file outside a bundle's project root
only under a reference root that resolved to a declared, present checkout or to
the consumer's own repository. Each root is held to real-path containment on its
own. Anything else outside the project root is still never touched.

**A reference root is a directory inside its repository.** Two layers hold it:

- At decode, a reference's `path` must be relative, with no leading `/` or drive
  letter, no backslash, no NUL, no empty value and no `.` or `..` segment. A
  value that fails rejects the config naming the key, so the bundle is `invalid`.
- At resolution, the real path of the root must stay inside the real path of the
  checkout directory (or the project root) and be an existing directory;
  otherwise the root is not local. When the repository is present and the root's
  directory is absent or not a directory inside it, the reference is `missing`
  (a typo in `path`); a root that leaves the repository through a link, or
  through a link stored in a declared checkout that leaves it, stays not
  mounted, and its note says the root's path is a link that leaves the
  repository. A written reference is checked lexically
  first and then by `confinedReal`; a target that climbs out of its root, or
  whose real path leaves it through a link, is `missing` and is never stat'ed,
  read or passed to git.

**A checkout's content is untrusted, and one rule holds it.** A symbolic link
that physically lives inside a declared checkout may not lead outside that
checkout. A symbolic link that lives anywhere else belongs to the consumer and
is followed. Where a link lives is the real path of the directory that holds it,
inside the real path of the checkout's directory; it does not depend on how a
path was spelled, who named it in config or which table it came from. Checkout
content is untrusted, consumer content is trusted, and a link is content of
wherever it is stored.

One resolver in the engine applies the rule to every path okfit treats as a
checkout directory, a bundle root (a checkout's listed or discovered bundle, a
`[bundles.<n>]` entry, a `bundle_set` discovery and the consumer's own
`[bundle]`, with no exemption), a bundle's or a checkout's `okfit.toml`, or a
reference root, and `okfit init` places every path it would stat or write by it
too. It walks the path one segment at a time and makes three kinds of call: an
`lstat` of each prefix, the `realPath` of a link a checkout holds (which must
land inside the innermost checkout that holds it; a link to another declared
checkout's directory leaves too), and the `readLink` of a consumer's link, whose
text it then walks, so a chain that passes through a checkout's link holds that
link to its checkout. A `..` in a link's text steps from the real directory the
walk reached; a `..` in a config path is folded lexically before the walk. A
path that goes through a link that leaves, or cannot be resolved, is refused,
and no path okfit derives from config (a bundle root, a config file, a reference
root, a discovery walk, `init`'s targets) reaches anything under the link's
target: nothing there is stat'ed, read, listed, passed to git or written. The
bundle is `invalid` with one `bundle-config-invalid` finding that names the
checkout and the link, and a checkout whose own path leaves another checkout
contributes no bundles and one set-level finding. Every discovery walk, the
consumer's own included, refuses to traverse such a link. A bundle's config must
also stay inside the bundle's directory when a checkout contains the bundle. No
front end hands an `invalid` bundle, or a `not-mounted` one, to a loader, a stat
or a read; the MCP server and the language server, which serve every present
bundle of the set, place each one by the same rule first, and `okfit init` refuses
such a target (exit 64) before it creates anything. A path a person types on the
command line (a `verify` or `mv` target) is checked for existence and real path
only to find the present bundle that holds it. A directory swapped for a link
while a command runs is the exposure a single bundle has always had.

**A checkout cannot fail a command by making its own content unreadable.** A
filesystem failure while judging a path the walk has already entered a checkout
for (a directory the checkout makes unreadable, a root config or discovery walk
it makes fail) means containment cannot be proved: the bundle or checkout is
`invalid` with the finding and the command carries on with the rest of the set.
The same failure in the consumer's own territory, before the walk enters any
checkout, propagates as before (exit 3).

**A checkout may not be the project root or contain it.** A declared checkout
whose real directory is the project root or an ancestor of it (`path = "."`,
`path = ".."`) would make the consumer's own config and files checkout content;
it is a `BundleSetConfigError` naming the checkout (exit 64). A checkout outside
the project, such as `../private-okf`, is allowed.

A checkout must be declared for its content to be treated as untrusted: an
undeclared submodule is just the consumer's files. The consumer may point
`[bundle] path` or `[bundles.<n>] path` anywhere through its own links, outside
the project included. Bundles may not be nested, whatever their access, so one
bundle never loads another's files as its own; nesting and duplicates compare
the real paths the resolver gives.

**Containment that cannot be proved is a negative answer, not an error.** A
failed resolution of the candidate's real path (absent, a dangling link, a
loop, a permission failure) reads as `missing` or `not-mounted`, as
[repository-resources](repository-resources.md) already says of a path whose
real path cannot be resolved. Only a failure after containment is proved (an
`exists`, `isDirectory` or read of the confined real path) propagates. Only the
base itself, the trusted checkout or project root, propagates a failure other
than absence.

## Alternatives rejected

Treating the consumer's root as the project root of every mounted bundle would
let a mounted bundle cite `../../..` into the consumer, which it cannot do in its
home repository, so a bundle would validate differently mounted than alone.
Widening the boundary to any declared path would turn a bundle from another
repository into a way to probe the machine. Trusting the written path without a
real-path check lets a link inside a checkout lead anywhere. Making a failed
containment check an error would fail a run for a repository the user does not
have.

## Consequences

A mounted bundle with its own `okfit.toml` cannot cite code by a relative path out of itself; it uses
`[references]`. An unreadable directory inside a reference root reads as missing
rather than failing, which is acceptable. This Decision widens the boundary of
[repository-resources](repository-resources.md) and does not change its three
places.
