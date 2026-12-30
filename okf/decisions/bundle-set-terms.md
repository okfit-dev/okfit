---
type: Decision
title: The terms are bundle set, checkout, knowledge repository and reference root, and a name is two to 32 characters
description: okfit calls the bundles one config describes a bundle set, not a workspace; a name for a bundle, checkout or reference is a lowercase letter followed by lowercase letters, digits or hyphens, two to 32 characters in all, and never a URL scheme.
tags:
  - architecture
  - config
sources:
  - resource: ../../packages/core/src/Reference.ts
    title: NAME_PATTERN, RESERVED_SCHEMES and isValidName.
  - resource: ../../packages/core/src/OkfitConfig.ts
    title: The name schema applied to bundle.name and to the keys of bundles, checkouts and references.
  - resource: ../../packages/engine/src/config/set.ts
    title: A discovered directory whose name is not a valid name is skipped with a finding.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: 4f859d53834937bb
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: b4e3afbb17fae6c9
    resources:
      '../../packages/core/src/Reference.ts': 9fae0fc4e1435d16
      '../../packages/core/src/OkfitConfig.ts': 119d3a6344db113f
      '../../packages/engine/src/config/set.ts': bb07e116be7e1efe
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# The terms are bundle set, checkout, knowledge repository and reference root, and a name is two to 32 characters

## Context

The epic needed words for four things, and the obvious one for the first was
taken: pnpm, VS Code and this repository's [ghost
workspace](../glossary/ghost-workspace.md) all use "workspace". A bundle also
needed a name that could double as the scheme of a written reference.

## Decision

The terms, defined in the glossary:

- [Bundle set](../glossary/bundle-set.md): the bundles one config describes.
  Not "workspace".
- [Checkout](../glossary/checkout.md): a repository present at a local path.
- [Knowledge repository](../glossary/knowledge-repository.md): a repository of
  bundles and config only.
- [Reference root](../glossary/reference-root.md): a name a bundle declares for
  a repository that its concepts refer into.

A bundle's name is, in order, its `[bundle] name` key, the key of its
`[bundles.<name>]` table, or the base name of its directory (cleaned of line breaks, controls, bidi controls and TAG characters, and not held to the pattern). The same pattern
governs a bundle name, a checkout name and a reference name: a lowercase
letter, then lowercase letters, digits or hyphens, **two to 32 characters in
all** (`^[a-z][a-z0-9-]{1,31}$`), and **not a URL scheme**. The 32 reserved names
are `http`, `https`, `ftp`, `file`, `mailto`, `git`, `ssh`, `data`, `urn`,
`tel`, `ws`, `wss`, `about`, `javascript`, `magnet`, `sms`, `geo`, `npm`, `doi`,
`blob`, `chrome`, `vscode`, `slack`, `irc`, `xmpp`, `sip`, `news`, `ldap`, `s3`,
`gs`, `jar` and `view-source` (`Reference.RESERVED_SCHEMES`). The pattern is
rejected at config decode, naming the key.

The reasons: a reference is written `<name>:<path>`, so the name is a URI
scheme and must not collide with a scheme that means something else; two
characters minimum so a Windows drive letter (`C:\x`) is never a name; lower
case, digits and hyphens so the name is a valid scheme and a directory name on
every filesystem; a 32-character ceiling to keep a written reference short.

## Alternatives rejected

"Workspace" was rejected for the collisions above. A name declared by the
bundle in its own frontmatter was rejected: a name has to exist before the
bundle loads, to select it with `--bundle` and to report a bundle that is not
mounted. Taking the mount directory as the only name would make a reference
depend on where a bundle was mounted, which the named form exists to avoid.

## Consequences

A directory whose name fails the pattern cannot be a discovered bundle: it is
skipped and reported. A bundle with no `name` and an unusable directory name
needs a `[bundle] name`. The names `bundle`, `set` and similar short words are
legal, so a reference name is not guaranteed to be unambiguous to a reader; the
declaring `[references]` table is the authority.
