---
type: Decision
title: Profile code runs only where the consumer's own config lets it, and false wins
description: Who may switch the code of a profile that is not built in on or off, which bundles may run it, what okfit reports when it does not run, and what the switch cannot protect against.
tags:
  - architecture
  - config
  - security
sources:
  - resource: ../../packages/engine/src/config/resolve.ts
    title: The switch is read from the project's file and its local overlay, false wins.
  - resource: ../../packages/engine/src/config/set.ts
    title: codeFor decides the code state of a bundle from the consumer's config and its checkout; the profile-code-skipped finding.
  - resource: ../../packages/engine/src/profiles/external.ts
    title: ProfileScope.code withholds the module; the manifest still loads.
generated:
  by: okfit/claude-code
  at: 2026-12-20T19:50:19Z
status: draft
x-okfit-integrity:
  generated:
    body: bace15fa2620e223
---

# Profile code runs only where the consumer's own config lets it, and false wins

## Context

A profile named by `path` or `package` is a manifest and a code module, and the module
is a program: it runs on this machine with the permissions of whoever ran okfit. A
checkout, a mounted bundle and the profile itself are other people's content. The
decision of whether their code runs must come from the one place they cannot write: the
consumer's own config files.

## Decision

- **The switch is `[profiles] allow_code`**, a boolean, absent meaning `true`. It is read
  from the project's config file and its local overlay (`okfit.local.toml`), and from
  nowhere else. `false` wins: if either file says `false`, code is off, so a tracked
  `true` never undoes an untracked `false` and a tracked `false` cannot be undone by a
  local `true`. This is not the ordinary merge, where the local file would override.
- **`--no-local` never undoes a refusal.** The flag drops the local overlay's content and its
  grants for a run, so the result is what CI sees, but the overlay is still read for what it
  withholds: a local `allow_code = false` or `trusted = false` still holds the code, and a local
  `allow_code = true` or `trusted = true` grants nothing. A local file that cannot be read is no
  failure under the flag (that is what the flag is for) but it holds the code, since nothing is
  known about what it forbids; without the flag it fails the command as before.
- **A user-level or system config has no say.** `[profiles]` there can neither allow nor
  forbid code: it is ignored and reported as `config-misplaced-key`. A config outside the
  project also cannot name a profile by path or package at all, and cannot trust a
  checkout (see [A profile resolves from a path or a package](profile-resolution.md)).
- **A mounted bundle's own config has no say either.** `[profiles]` and `[checkouts]` there
  are `config-misplaced-key` and ignored ([which config governs](config-authority.md)). A
  profile's manifest cannot carry `[profiles]` or trust: the manifest schema is closed and
  refuses it, and no profile may default `profile-code-skipped`.
- **A checkout is trusted by the consumer, per checkout.** `[checkouts.<name>] trusted =
  true` in the project file or the local overlay; absent means `false`. The local file's value
  wins, so it can grant or withdraw. A misspelt key under `[checkouts.<name>]` is a
  `config-unknown-key`, and `trusted` in a user-level or system config is reported as misplaced. Trust covers the code of a
  profile that a bundle in the checkout names; it never covers git inside the checkout,
  which stays in untrusted mode ([git in a checkout](untrusted-checkout-git.md)).
- **Which bundle may run its profile's code.**

  | Bundle | Runs when |
  | --- | --- |
  | The project's own, and any bundle in the consumer's repository that no declared checkout holds (a `[bundles.x]` path in the repository, a gitignored clone) | `allow_code` is not `false` |
  | A bundle in a declared checkout, including an undeclared repository inside it | every declared checkout that contains it is `trusted` (a nested checkout runs only when its outer ones are too) and `allow_code` is not `false` |
  | Any bundle, profile built in | always: a built-in is okfit's own code, exempt from all of it |

  Both rows also need the project's config to lie inside the working repository (next bullet).
  A bundle in a repository that no checkout declares, lying inside a trusted checkout, takes
  that checkout's trust: the consumer trusted the directory.
- **A config above the working directory runs no code.** A project file found by walking up
  to an ancestor directory (`/tmp/okfit.toml`) is a "project" config by resolver name only: the user
  stood below it and never chose it. Profile code of any profile that is not built in, and a
  trust grant, count only when the config that names them lies inside the git repository that
  holds the working directory (the repository root or below, decided by real paths) or, when no
  repository holds it, in the working directory itself. Otherwise the code is held as
  `untrusted` (the status is `checkout-untrusted`, though no checkout is involved: it means the code's
  source is not trusted to run) and one `profile-code-skipped` finding says the config is outside the working repository. An explicit
  `--config` is not exempt. The repository root is the nearest directory with a `.git` entry,
  found by walking the file system, never by running git, so a `.git` planted in a shared
  ancestor counts as a root (git's own ownership check is not applied).

  A profile that resolves outside the repository that names it (outside the consumer's
  project root, or for a bundle in a checkout, outside that checkout) is refused before
  any read as `profile-unloadable`, trusted or not: trust widens who runs code, never where
  a profile may be read from.
- **What a withheld profile does.** Its manifest still loads, so its vocabulary applies;
  its module is never imported and `checks` is empty. Its code state is `disallowed`
  (the switch is off, or the governing config is not a project's) or `untrusted` (the checkout holds no
  trust, or the project's config is outside the working repository); when both apply, `disallowed` is reported, as the stronger statement. Each check the manifest
  declares is listed by `okfit context` and `describe_vocabulary` with status
  `profile-code-disallowed` or `checkout-untrusted`, and one `profile-code-skipped`
  finding (default `info`, never a profile's to default) is made on the config file that
  names the profile, saying why (naming the file that said `false`) and how many checks do not
  run. Its severity, and that of `profile-unloadable` and `profile-contract-unsupported` for a bundle in
  a checkout, come from the consumer's `[lint]`, never the checkout's own: a checkout cannot silence
  the note that its code did not run.

## A reload is judged again

A profile whose manifest or module is edited is read, confined and judged again against all of the
above on the next run, with no restart: `allow_code = false` written after a profile loaded stops
every later import of its module and, because the retained "last good" profile is kept per code
state, a held state never runs the code a run state kept. Code that was already imported cannot be
unloaded; it stays in the process (see [how a profile resolves](profile-resolution.md)).

## The default is on

`allow_code` defaults to `true`, per the design. So a project whose own config names a path or package
profile runs that profile's code on every `okfit validate` and `okfit context`. Cloning a repository and
running okfit in it runs the code of whatever profile its `okfit.toml` names, with your permissions. The
protection is the explicit switch (`allow_code = false` in the local overlay, which a clone does not
bring) and the checkout rule above; it is not a sandbox. A user who opens a repository they do not
trust should set it before running okfit there, and a front end that wants the safe default can set it
for them.

## Consequences

Profile code is fully trusted code once it runs. These are known limits, not bugs:

- A module that blocks the thread (a synchronous loop) or keeps the event loop alive (a
  timer, an open handle) can hang the process. The five-second limit covers the import
  promise only. Turning code off before the import is the only protection.
- Between reading and hashing a module and importing it, the file can change: the
  digest names what was read, the import reads again.
- Freezing is shallow where it crosses the module boundary: `api`, a shared `Check` and a
  `Diagnostic` the module returns are not deep-frozen, and a module can mutate what it was handed.
- The cache key has no scope: the first requester's display text for a loaded profile wins for the
  others that share its manifest, revision and code state.
- A `.ts` module relies on the runtime's type stripping; on the oldest supported Node the runtime
  may print an experimental warning. A `package` profile resolved through pnpm's global virtual
  store lies outside the repository and is refused.
- Decode failures of a manifest name its key names (never its values); other failure text is
  position-only.
