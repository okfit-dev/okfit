---
type: Decision
title: Profile code also needs a grant the user made on this machine, and an agent cannot make one
description: Why allow_code = true in a repository's own config is no longer enough to run its profile code, where the per-user grant lives, what it is keyed on and pins by default, how CI and a foreign-owned checkout get through, how an agent is kept from granting, and what none of it covers.
tags:
  - architecture
  - config
  - security
sources:
  - resource: https://github.com/okfit-dev/okfit/blob/861ec6b2d02c52dbd2e8cefea04ae4d12feb49dd/packages/engine/src/grants/store.ts
    title: The grants file, its bounds, its ownership and mode checks and its single write path.
  - resource: https://github.com/okfit-dev/okfit/blob/861ec6b2d02c52dbd2e8cefea04ae4d12feb49dd/packages/engine/src/grants/reference.ts
    title: ProfileGrants, GrantOverride and parseTrustedRoots; the engine reads no environment.
  - resource: https://github.com/okfit-dev/okfit/blob/861ec6b2d02c52dbd2e8cefea04ae4d12feb49dd/packages/engine/src/grants/judge.ts
    title: A pinned grant covers a profile only at the digest it recorded.
  - resource: https://github.com/okfit-dev/okfit/blob/861ec6b2d02c52dbd2e8cefea04ae4d12feb49dd/packages/engine/src/grants/trust.ts
    title: planTrust and applyTrust, what okfit trust shows and records.
  - resource: https://github.com/okfit-dev/okfit/blob/861ec6b2d02c52dbd2e8cefea04ae4d12feb49dd/packages/cli/src/commands/trust.ts
    title: okfit trust and okfit untrust.
  - resource: https://github.com/okfit-dev/okfit/blob/861ec6b2d02c52dbd2e8cefea04ae4d12feb49dd/plugin/src/guard/trust.ts
    title: The PreToolUse check that denies okfit trust and OKFIT_TRUSTED_ROOTS assignments to an agent.
  - resource: https://github.com/okfit-dev/okfit/blob/861ec6b2d02c52dbd2e8cefea04ae4d12feb49dd/vscode/src/grant-action.ts
    title: The allow-list behind the editor's quick fix that opens a terminal with okfit trust typed.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: deprecated
superseded_by: /decisions/declared-plugins.md
x-okfit-integrity:
  generated:
    body: c1967811aa2e7b67
  verified:
    by: human:spencer
    at: 2026-12-26T22:57:57Z
    content: ff4c4745c68d2814
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
---

# Profile code also needs a grant the user made on this machine, and an agent cannot make one

## Context

[Profile code runs only where the consumer's own config lets it](profile-code-trust.md) ended on a limit: a committed
`okfit.toml` that says `allow_code = true` turns its own code on, because the switch is the project's statement about
itself and not the user's consent. Cloning a repository whose config opts in, and running `okfit validate` in it, ran that
repository's module with the user's permissions. The only way to close that is a decision the repository cannot write.

## Decision

- **Running profile code needs both.** The project's own config says `[profiles] allow_code = true` (nothing says `false`,
  unchanged) **and** the user has granted that repository on this machine. A grant never turns code on for a project that
  did not ask, and a project's `true` never runs without a grant. A built-in profile and a manifest-only profile need
  neither.
- **The grant lives in user data, written by one command.** `<data dir>/profile-grants.json`
  (`$XDG_DATA_HOME/okfit/profile-grants.json`, through `AppDirs`), written only by `okfit trust` and removed by `okfit
  untrust`. It is not a config key at any tier: a `[profiles]` or grant key anywhere is `config-unknown-key` or
  `config-misplaced-key`, and okfit reads no `.env` for it. Config is merged across tiers and is often a synced dotfiles
  repository; hand-edited TOML is a poor place to pin digests; and the user tier's rule is that it can only withhold.
- **The key is the repository's real path.** A grant names the working repository's real root (a link to a granted root is
  the same root; a moved repository is not). A declared `trusted = true` checkout below it is covered by that one grant,
  and its profiles are pinned in it, so `okfit bundles update` that moves a checkout's profile code holds it again. There is
  no grant per checkout, and a grant never overrides a checkout that is not trusted, a nested repository no trusted checkout
  holds, or a config above the working repository.
- **The default pins what the user reviewed.** `okfit trust` reads the manifests and the code modules as text (nothing is
  imported), shows each profile, its files and the digest it would pin, and asks. A pinned grant (`mode: "pinned"`) records
  the profile's revision digest, so a later edit to the manifest or the entry module (by a pull, or by `bundles update`)
  holds the code again as `grant-stale` until the user grants again. The pin covers those two files and no more: files the entry
  module imports are not checked, and the prompt and `--dry-run` say so. `--track` records the path only and follows later edits,
  an explicit choice for a repository the user authors. `--yes` grants without asking and exists for a script after `--dry-run`;
  without it and without a terminal the command refuses (exit 64) rather than grant unasked.
- **A module of Markdown rules is granted the same way.** The plan lists each held module of `[markdown.custom_rules]` beside the profiles, by its id, its path and its digest, and the grant pins it: its path stands where a profile's manifest does, and the digest is that of its text alone. The JSON tells the two apart by `kind`. What the module imports is not checked, as for a profile.
- **A held profile says why, as a word a program can match.** `held.reason` is one of `host`, `config-false`, `config-unset`,
  `not-project`, `outside-repository`, `grants-unreadable`, `repository-marker` (the `.git` is a link or cannot be inspected, so
  no grant lifts it), `owner`, `checkout`, `nested-repository`, `ungranted`, `grant-stale` and `changed-while-loading`, with `held.remedy` the exact command or the config edit (`null` when the user has none to run). It reaches
  `okfit context` (`profile_source.held`, and `grant` with its state, time and whether the digest still matches),
  `describe_vocabulary` and the language server's `profile-code-skipped` diagnostic (`data.held`). No new code state and no new
  lint code: `untrusted` already means the source is not trusted to run.
- **The grants file fails closed.** Absent is no grants, with no finding of its own. Unreadable, larger than 256 KiB, not
  valid UTF-8, malformed against a strict schema, a link, not a regular file, owned by another user, group- or other-writable,
  or inside a directory that is any of those, grants nothing, the `grants-unreadable` hold names the file and why, and `okfit
  trust` never overwrites it (exit 3). The remedy names the cause: a malformed or foreign file is moved aside or deleted, but a
  data directory that group or other can write has that permission removed (`chmod go-w <directory>`), and a directory that is
  a link, or owned by another user, is replaced by one the user owns. `okfit trust` checks the directory before it writes, and
  reads the grant back the way a later run will, so it never reports a grant that could not count. Bounds: 1,024 grants and 64 profiles per grant; past them
  `okfit trust` refuses with exit 64 and says `okfit untrust --prune`. Writes take the kit's `AtomicFile.withLock` (`<file>.lock`, five seconds, exit 1 when another run holds
  it, naming the lock and the command that removes it) and are atomic and confined to the directory. A lock whose recorded
  holder is no longer running, or that is older than 15 minutes, is taken over, so a crashed run does not lock `okfit untrust`
  out. (`AtomicFile.update`'s own lock records no holder and is never broken, which is why the store reads, changes and writes
  under `withLock` instead.)
- **A foreign-owned repository takes a recorded, per-user choice.** A hold for ownership names `okfit trust --foreign-owner`.
  The grant records the uid that owned the files at grant time, and at every check each file must belong to the current user
  or that uid. It never overrides an owner that is neither, nor "the owner could not be established", nor the grants
  file's own ownership.
- **CI sets `OKFIT_TRUSTED_ROOTS`.** A list of absolute paths (`:` on POSIX, `;` on Windows), or `*`, read by the CLI, the MCP
  server and the language server (never by the engine, which takes it as `GrantOverride`). A listed root runs as a track grant
  with the ownership check replaced: the job's author vouches for the mounted workspace. A relative entry is ignored and the
  front end says so; empty means unset. `okfit trust` plans as if it were unset, says it is set, and records its grant all the same. A repository cannot set it.
- **An agent cannot grant.** The plugin's PreToolUse guard denies a shell command that runs `okfit trust` without an exact
  `--list` or `--dry-run`, in any spelling its shell parser resolves, and one that assigns `OKFIT_TRUSTED_ROOTS`, whatever the
  project's config says and whether or not the CLI answers. `okfit untrust` is allowed (it only withholds). The deny says a
  human grants profile code and tells the agent to give the user the command in a `bash` code block. The session-start hook
  adds one fixed line to the same effect when a profile is held with a grant remedy. In VS Code a code action on the
  `profile-code-skipped` diagnostic opens an integrated terminal in the workspace folder and types the command, without
  running it, only in a trusted workspace; the editor has no grant writer of its own, because a second writer would be a second
  rendering of what is being granted.
- **The engine offers no embedder a grant writer.** `recordGrant`, `removeGrant`, `pruneGrants`, `removeAllGrants`, `planTrust` and `applyTrust` check nothing about who asks: the refusal of an agent is the CLI's. They are `@internal`, and `packages/engine/tsconfig.json` sets `stripInternal`, so the published declarations of `@okfit/engine` do not name them; the CLI, which is built from the same workspace, still imports them. Reading (`readGrants`, `profileGrantsFromFile`, `profileGrantsLayer`) stays public. The release tier reads the packed declarations and fails when one of the six comes back.
- **Order of judgement.** A host that holds all code, an `allow_code = false` anywhere, an unset `allow_code`, a config that is
  not a project's or lies outside the repository, and a checkout that is not trusted each win over a grant, in that order, and
  a restricted VS Code workspace cannot be lifted by one. Past those, an unusable grants file holds the code, then ownership, then
  the grant itself.

## Alternatives rejected

- **A table in the user config.** Breaks "the user tier can only withhold" and puts digests in hand-edited, often synced TOML.
  direnv keeps its allow list in data for the same reason.
- **A grant per checkout.** The consumer's own trust already names a checkout, and the root's pins would have to be repeated;
  one grant per root says one thing.
- **Track as the default.** It would make `git pull` an unreviewed way to change what runs, which is the case the grant exists
  for. Pinned is the default and `--track` is a choice.
- **A modal in the extension that writes the file.** A second writer and a second rendering of the grant.
- **A guard that reads the project's config before it denies.** The guard then fails open exactly when the CLI does; the deny
  needs no project state.
- **An `@okfit/engine/grants` subpath.** Measured on 2026-12-24 with `@effected/plugin` 0.19.2: the second entry repeats 818 lines of type declarations (it was about 8,000) and API Extractor refuses it with 32 `ae-forgotten-export` errors, because each entry is rolled up on its own. A subpath is also as public as the main entry, so it would still offer the writers to an embedder.

## Consequences

Cloning a repository that sets `allow_code = true` no longer runs its profile code on the user's first `okfit validate`: the
code is held as `ungranted` with the command to review and allow it. CI sets `OKFIT_TRUSTED_ROOTS` for the job. These are known
limits, not bugs:

- **Pinning covers the entry module's text and the manifest's.** A module that imports a sibling file runs the sibling as it is
  on disk after a pull. Bundle the module, or keep it self-contained.
- **Check, then import.** The digest judged is of the text read; the import reads the file again. A process that can write the
  module in between runs its code, which needs write access to a file the user owns (or to a group- or world-writable one).
- **What changed in between is told, not prevented.** Once the import finishes, the loader reads the module again, by the same confined read, and compares it with the text that was judged. A different text, or a file that cannot be read again, holds the code as `changed-while-loading`: nothing the module exports is called, no check of the profile runs, and the config file that names the profile gets a `profile-unloadable` finding saying that the file changed while it was loading and that code from it has already run (or may have, when the import failed). It is never `profile-code-skipped`, whose words are that the code did not run. There is no command to run, and nothing is recorded in the grants file. The version stays held for the life of the process even when the read text is put back, because the runtime answers an import it has made from memory. Later resolutions judge what the file says then: under a pinned grant a new text is `grant-stale`; under `--track`, or in a root the job trusts, it runs, as any later edit does.
- **A swap that is taken back is not seen.** A module that ran can write the judged text back before the second read, and so can whoever swapped it. The files the module imports are not read again either. This check finds an edit that landed at a bad moment and a careless swap, and is no barrier to a process that can write the file.
- **Only the leaf files, `.git` and the grants file are owner-checked.** A directory others can write above the root can swap the
  tree between the check and the import, as before.
- **The grants file's mode is set at creation, not repaired.** It is created with mode 0600 in a directory made with mode 0700,
  and the kit's atomic update keeps an existing file's mode. A file someone later makes group- or other-writable is refused as
  unusable, and one that is merely readable is not.
- **A repository that `okfit trust` cannot lift is refused, not granted.** A `.git` that is a link or cannot be inspected
  (`repository-marker`), a config outside the repository and an owner that cannot be established have no grant that lifts them:
  `okfit trust` says so in the hold's own words (exit 64) instead of recording a grant that would never count.
- **Windows has no user id.** The ownership and mode checks of the grants file are skipped there, and a foreign-owner grant has
  nothing to record.
- **A forged or hand-edited grants file.** Anything that can write the user's data directory already runs as the user.
- **Track mode and `OKFIT_TRUSTED_ROOTS` run whatever the path holds**, by design.
- **An archive the user extracted is the user's files.** A grant is consent, not proof of who wrote the code.
- **Code that already ran stays in the process**, as the trust Decision says.
- **A symlinked data directory makes the grants unusable.** The grants file is read only from a real directory the user owns: a
  data directory (`<data dir>/okfit`) that is a link, even to a directory the user owns, is refused as `grants-unreadable` whether or not a
  grants file is inside it (a data directory that exists and that others can write, owned by another user or not a directory is
  judged the same way, and a data directory that does not exist yet is absent), so every profile with code stays held,
  `okfit trust` and `okfit untrust` exit 3 saying so instead of writing through the link, and the user is never sent to a command
  that fails. The remedy names the
  directory: replace the link with a real directory (or point the XDG data home at one). Dotfile managers and containers that
  link `~/.local/share/okfit` hit it; the grants file itself being a link is refused the same way.
- **Two layers keep an agent from granting, and neither is a boundary.** The plugin's guard denies the shell commands that run
  `okfit trust` (above), and the CLI itself refuses, with exit 64, any `okfit trust` that would record a grant when its audience
  is an agent (`--agent`, then `OKFIT_AUDIENCE`, then detection: the CLI's own audience, the one that gates prompts), `--yes`
  and `--track` included, before it reads anything. `--list`, `--dry-run` and `okfit untrust` are not refused. The CLI's words
  say only the user grants and to give the user the command; they name no way around it. An agent with a shell can say the audience is
  human (`OKFIT_AUDIENCE=human`, `--human`) just as the user does, and the guard denies those spellings too, so the CLI refusal
  catches the agent that runs `okfit trust` without the plugin or in a spelling the guard does not read; it does not stop one that is
  determined. A person who runs the command in a shell an agent host was detected in (a `!` command in Claude Code) says who they
  are with the same flag or variable. What stays open is what the guard's own limits leave open, and a session with no plugin.
- **The agent guard is advice with a hole, not a control.** It fails open on an error of its own and on an unreadable input, and
  it reads no script in a file, alias, `package.json` script, variable holding the command, `set -a`, `read` or `printf -v` into the
  variable, or a `Write` or `Edit` that puts the variable in an rc file or `.env`, and that list is illustrative, not complete. A word over 8,192 characters in an assignment is
  denied unread, and a search or a listing, and `okfit trust --help`, pass. The prompt on a terminal, with a human audience, is the real gate, and `--yes` is a
  deliberate bypass.
- **Stripped declarations are no lock.** The built JavaScript still exports the writers, because the CLI imports them from the same package. Code that ignores its types can call them, and code that runs as the user can write the file anyway.
- **An npm script, Makefile or devcontainer that sets `OKFIT_TRUSTED_ROOTS` already runs code**, so setting it there is out of scope.
