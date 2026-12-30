---
type: Decision
title: Git inside a mounted checkout runs untrusted and acts only on a config it can vouch for
description: "Every git command okfit runs inside an existing checkout uses the kit's untrusted mode, and a checkout whose local git config holds any key outside an allowlist of what git writes for a clone, submodule or sparse checkout is skipped as local-config; the origin must equal the configured URL, nothing recurses into nested submodules and ext:: and fd:: URLs are refused. okfit bundles submit and okfit bundles settle run the same allowlist first, and add signing config from global and system scope only; settle's one force push is a lease over okfit's own branch. Reads are strict unless the code knows the repository is the consumer's own or a checkout the user keeps themselves (kind path), which are read in the mode's pin form (only includes and core.sshCommand refused); a local address is refused before any clone."
tags:
  - security
  - architecture
sources:
  - resource: ../../packages/engine/src/mounts/plumbing.ts
    title: The untrusted mode, the allowlist (localConfig), the origin check and the no-recursion fetch.
  - resource: ../../packages/engine/src/submit/signing.ts
    title: resolveSigning, global and system scope only, the program keys pinned.
  - resource: ../../packages/engine/src/submit/edits.ts
    title: inCheckout, the untrusted mode with GIT_NO_LAZY_FETCH, and the replay worktree.
  - resource: ../../packages/engine/src/mounts/run.ts
    title: How a checkout the boundary resolver refused gets no git command at all.
  - resource: ../../packages/engine/src/provenance/RepositoryGit.ts
    title: inBundleRepository (strict by default, pin when granted), asConsumerRepository, asDeclaredCheckout and RepositoryConfigRefusedError.
  - resource: ../../packages/engine/src/config/repositoryTrust.ts
    title: repositoryTrustFor, the one place a bundle's placement grants the consumer's trust or seals a checkout.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: 75318a5ef89d3c0b
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: a729f987b2a62565
    resources:
      '../../packages/engine/src/mounts/plumbing.ts': a89a3554a81c83e5
      '../../packages/engine/src/submit/signing.ts': 98100bf41494be93
      '../../packages/engine/src/submit/edits.ts': 04fdbed647425787
      '../../packages/engine/src/mounts/run.ts': 4c2f0eaf0be0a704
      '../../packages/engine/src/provenance/RepositoryGit.ts': 5df40460f26ed4e7
      '../../packages/engine/src/config/repositoryTrust.ts': cecb055b61e49445
verified:
  - by: human:spencer
    at: 2026-11-30T20:02:35Z
  - by: human:spencer
    at: 2026-12-03T01:17:04Z
  - by: human:spencer
    at: 2026-12-03T23:14:35Z
  - by: human:spencer
    at: 2026-12-05T23:44:29Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-27T12:59:52Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
  - by: human:spencer
    at: 2026-12-30T01:29:40Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# Git inside a mounted checkout runs untrusted and acts only on a config it can vouch for

## Context

A mounted checkout is another repository's content, and its `.git/config` can
name programs (`core.fsmonitor`, filters, `credential.helper`, `core.gitProxy`,
`core.alternateRefsCommand`) or redirect a fetch (`url.<base>.insteadOf`,
a proxy, a TLS weakener). `okfit bundles update` runs git in it, so a checkout
someone planted could run code or send credentials elsewhere. Slice 1 met the
same shape with symbolic links, where a per-route check leaked repeatedly until
one resolver replaced them.

## Decision

- **Untrusted mode everywhere inside a checkout.** Every read and write okfit runs
  in an existing checkout uses `@effected/git`'s untrusted mode, with
  `reuse: "scope"` so its discovery is read once per scope. It turns off
  hooks, fsmonitor and `ext::` transports and neutralises filters and proxies. A
  fresh clone or submodule add runs before the checkout exists and does not need
  it. okfit also runs the consumer's own read-only git under it, because a cloned
  repository's config is as untrusted as a mounted one, but in the mode's pin
  form (see below).
- **Two allowlists in a checkout okfit manages, pins alone in a repository the user keeps.**
  Since `@effected/git` round 3 the strict mode holds a repository's local and
  worktree config to the kit's own allowlist and refuses one with any other key
  (`GitCommandError`, `kind: "refused"`, `reason: "repository-config"`, the key
  names in `keys`, never values); a remote or submodule address must be a
  network one. Both lists apply to a checkout: okfit's listing
  (`ALLOWED_KEYS`) is the first git call okfit makes there, the kit's runs before
  every spawn, and either refusal skips the checkout as `local-config` (or, in
  submit, refuses it as `untrusted-config`; a local origin is `local-remote`).
  Ordinary repositories carry keys the strict list refuses (a commit template,
  `fetch.recurseSubmodules`, a tool's own section), so the consumer's own
  repository is read with `repositoryConfig: "pin"`: the pins still keep every
  program its config names from running. Include directives are followed
  whatever their condition says and their keys pinned too, so a condition that
  switches on in a new worktree or on another branch runs nothing; this is what
  lets a GitHub Actions checkout, whose credentials arrive through `includeIf`,
  be read. Only what no pin reaches is refused, naming the keys: an include the
  kit cannot follow (a target inside a working tree, a cycle, a chain deeper than
  git's limit, an unreadable file) and `core.sshCommand`. The refusal stands: in a declared checkout it is an error
  finding on that bundle (`bundle-config-invalid`, whatever the lint is set to), so
  `okfit validate` exits 1 and the other bundles still report; in the consumer's own
  repository the run still fails (exit 3). For an include its
  message adds one remedy, to move the include's target outside the working tree or
  remove the include, and never prints the target.
- **Strict unless the code knows the repository is the consumer's.** Every
  bundle-repository read (`inBundleRepository` in `@okfit/engine`) runs under
  the strict allowlist by default; it takes the pin form only inside a scope a
  caller granted with `asConsumerRepository`, and a caller grants it only for a
  bundle in no declared checkout, or in one the user keeps (`repositoryTrustFor`,
  from the entry or the own-bundle placement; see the next rule). A read reached with no entry, or a
  grant forgotten, therefore fails closed. A managed checkout's bundle, and
  submit's replay worktree, are sealed strict (`asDeclaredCheckout`), which no
  nested grant relaxes. A refusal reaches the user as okfit's
  `RepositoryConfigRefusedError`, its keys redacted, never as the kit's raw text.
- **A checkout of `kind = "path"` is read like the consumer's own repository.** okfit never
  clones, fetches, updates or commits there: it is a working clone the user keeps, often of
  their own code, and its git config is theirs. Under the strict list almost every such clone
  was refused for a key such as `commit.template`, so its bundle could not be checked. A
  checkout with no `kind` is a path one. Every declared checkout that holds the bundle must be
  of that kind (`BundleEntry.unmanagedCheckout`): one okfit manages around it or inside it
  keeps the read strict. Three things did not change:
  - `okfit sync --staged` stays strict in every checkout, because it ends in a `git add`, which
    runs the filters the repository's config names.
  - The mount commands' own look at a checkout (`okfit bundles`) stays strict.
  - Whether the plugins that repository's bundles declare may run is [another question](declared-plugins.md#what-still-keeps-a-plugin-from-running), with its own key.
- **A local address is refused before anything is written.** A checkout okfit
  would clone, initialize or add from a local path or `file://` URL would name
  it as `remote.origin.url`, which the strict mode refuses, so `bundles mount`
  skips it `local-config` before the clone or the submodule step; nothing is
  cloned, registered or staged. A local repository is reached through the
  user's own `url.<base>.insteadOf` instead.
- **No superproject command descends into a checkout.** `git status`, `git diff` of the working tree and
  anything else that walks gitlinks run the nested repositories' own programs (`core.fsmonitor`, a
  `post-index-change` hook), including a checkout this run skipped, and it happens in the consumer's
  repository, outside the mode. okfit runs none of them. It reads the project's operation with the kit's
  `operationInProgress`, which reads git's state markers (`MERGE_HEAD`, `rebase-merge`, `CHERRY_PICK_HEAD` and the like)
  and never runs `status`, its branch with
  `rev-parse`, a gitlink's state with `git submodule status` and `.gitmodules`, config with `git config`,
  and stages a pin with `git add` run with hooks and fsmonitor switched off for that call. `okfit sync`'s
  read of the project's unstaged files (its pre-commit run) passes the kit's `ignoreSubmodules: "all"`, so the diff never walks into a
  mounted checkout; a gitlink path is not a concept file, so the answer is the same.
- **An allowlist, not a denylist.** Before any write or fetch okfit reads the
  checkout's local- and worktree-scope git config. It may hold only keys git
  itself writes for a clone, submodule or sparse checkout, plus identity and
  line-ending keys that run nothing. Any other key skips the checkout as
  `local-config`, naming the keys; so does an allowed key whose value names a
  program (`submodule.<n>.update` starting with `!`) or an `ext::` or `fd::` URL.
  A hand-configured checkout (for example `git lfs install --local`) is skipped
  and updated by hand.
- **The remote is the declared one.** The fetch names the configured URL, never
  `origin`, and a checkout whose `origin` (or a submodule's `.gitmodules` or
  superproject URL) differs is skipped `url-mismatch`. The origin is compared as
  written in the checkout's config, not as git rewrites it, so the user's own
  global `url.<base>.insteadOf` (the ssh or token route) never reads as a different
  remote; a rewrite stored in the checkout's own config is refused by the
  allowlist. A relative `.gitmodules` URL (`../sub.git`) is resolved as git does,
  against the project's default remote as written. `ext::` and `fd::` URLs are
  refused in config.
- **A repository okfit did not initialize is left alone.** A repository at the
  path of a registered submodule that git reports not initialized (somebody cloned
  one by hand) is skipped `not-initialized`, in `mount` and `update`: initializing
  would run `checkout <pin>` there with that repository's own config. A repository at a path the project does
  not register as a submodule at all is never adopted either (`submodule add` would stage a gitlink at whatever
  it has checked out), also `not-initialized`. A submodule
  `update`, and a `mount` of a missing submodule, also skips as `in-progress`, before anything is fetched, when the
  project's own repository is mid-merge, rebase, cherry-pick, revert or bisect (a multi-commit cherry-pick or revert paused between commits included) or the gitlink is
  in conflict: the new pin would land in the user's operation.
- **Submit holds the same line while it writes.** `okfit bundles submit` commits
  and pushes in a checkout, so it runs the allowlist before any git call there,
  including the one that collects the edits. The allowlist refuses `include.*`
  and `includeIf.*` outright: a conditional include switches on only in a new
  worktree or on a new branch, which is exactly what submit creates. It also
  refuses `pull.rebase` and `branch.<n>.rebase` set to `interactive`, which would
  start an editor. Every git call that can read objects in the checkout carries
  `GIT_NO_LAZY_FETCH=1`, so a read over a missing object never fetches (the
  signing-config read does not yet). The local-commit `git add` of the carried
  paths carries `GIT_LITERAL_PATHSPECS=1`, so a file named `beta/*.md` is not a
  glob, and the replay's exclude list is glob-escaped instead. Signing config is read only from global and system scope, with included
  files followed, never the checkout's: `user.signingkey` and the program keys
  (`gpg.format`, `gpg.program`, `gpg.openpgp.program`, `gpg.x509.program`,
  `gpg.ssh.program`) are passed on the command line, a key no user scope sets
  taking git's default, so the checkout's own config cannot choose what runs. The
  origin as written must match the declared repository, and a push to a local
  path or a `file://` remote is refused (`local-remote`): a local `receive-pack`
  reads its own config and runs its own hooks, which no pin on okfit's side
  reaches. The rest is in [bundles submit](bundles-submit-flow.md).
- **Settle holds the same line, and adds its own.** `okfit bundles settle` runs
  the allowlist before any other git call in a checkout and refuses a hostile
  record: the in-flight record is a file in the git directory, so an entry is
  vetted (its topic, its branch name, its commit ids) before anything is fetched or
  pushed for it. Its one force push, a lease over okfit's own branch, runs only
  after the guards in [bundles settle](bundles-settle-flow.md): the remote branch
  holds the recorded commit, which is one commit on the base with okfit's trailer for the topic, and the
  pull request is open and out of the queue. The push carries the kit's
  explicit lease (`--force-with-lease=refs/heads/<branch>:<pushedCommit>`, an
  expected commit id), which needs no tracking ref and so works against a bare
  URL; an origin URL that names a local repository is refused. The three-way apply that leaves
  conflict markers runs in a side tree for a repair and for a rebuilt checkout, and
  in the checkout itself only for the working edits carried over the switch; the
  local commits settle makes run with hooks off. A repair commit takes its signing configuration from global and system
  scope, as submit does, under a 30-second limit. Every git call near a checkout,
  for `settle`, `submit` and `mount` alike, ignores replace refs, grafts, the
  commit-graph file and merge drivers (a planted replace ref could answer for a
  commit's parents); the kit's untrusted mode sets those pins on every untrusted
  spawn, and okfit sets none of its own. Each such call resolves the followed branch by its full ref to an object id, not by a name.
  Settle and submit share a lock in the git directory (the kit's
  `AtomicFile.withLock`) so two runs never rebuild one checkout at once.
- **No descent.** okfit passes no recursion to fetch or submodule update, so it
  never runs a mounted repository's own nested submodules, and a nested
  submodule's changes never make the checkout look dirty. A leftover
  `.git/modules/<name>` is skipped, never initialized over.

## Alternatives rejected

A denylist of dangerous keys leaked three review rounds in a row (a
`credential.helper`, `core.alternateRefsCommand`, TLS options, a recursing fetch):
each fix named the vector found last and left the next. An allowlist fails closed
for any key git adds later. Trusting a checkout okfit cloned itself was rejected
because the checkout is writable by the user and by other tools after the clone.

## Consequences

A hand-tuned checkout is skipped rather than updated; the list grows by review.
A path checkout rests on the pins alone, as the consumer's own repository does. A repository
someone else prepared on this machine, declared as a path, is held to that weaker form, so
declare one you do not trust with `kind = "clone"` or `"submodule"`.
The mode costs extra spawns per read, which `reuse: "scope"` cut from about
24 to 10 for an inspect of a clone. It is not a sandbox: a program in the user's
own git config still runs.
Related: [mount pins](mount-pins.md), [managed
checkouts](managed-checkouts.md).
