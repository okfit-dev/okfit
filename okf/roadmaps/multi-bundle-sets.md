---
type: Roadmap
title: Several bundles, mounted bundles and visibility
description: "The epic that lets okfit work on more than one bundle and on a bundle in another repository: slice 1 (the bundle set, the local config and named references), slice 2 (mounts) and slice 3 (the access guard hook, okfit bundles submit and okfit bundles settle) are built and released; slice 4 (front ends) is four pieces, of which the MCP server is built and released (pull request 584, release 585), the language server is built and released (pull request 588, release 589), the CLI paths and picker are built and released (cli 0.22.0), and the VS Code extension shows every declared bundle (issue 730, not released); the okfit-action repository and code in another repository remain."
status: stable
x-okfit-gate: A code repository mounts two bundles from a private knowledge repository, an agent reads both and writes to the one it is allowed to, okfit validate reports on each bundle and on the references between them, and the same repository checked out without the mounts still works.
stale_after: 2027-02-27T00:00:00Z
tags:
  - architecture
  - config
sources:
  - resource: https://github.com/okfit-dev/okfit/issues/443
    title: "The epic: multiple bundles, mounted bundles and visibility."
  - resource: https://github.com/okfit-dev/okfit/issues/444
    title: The design questions, answered by the Decisions this roadmap links.
  - resource: ../../packages/engine/src/config/set.ts
    title: The bundle set model slice 1 built.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
x-okfit-integrity:
  generated:
    body: a87d44c02ff4a64f
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: e6234bea98891828
    resources:
      '../../packages/engine/src/config/set.ts': bb07e116be7e1efe
verified:
  - by: human:spencer
    at: 2026-12-05T23:43:52Z
  - by: human:spencer
    at: 2026-12-08T19:45:53Z
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-23T18:30:05Z
  - by: human:spencer
    at: 2026-12-23T22:36:54Z
  - by: human:spencer
    at: 2026-12-27T04:03:24Z
  - by: human:spencer
    at: 2026-12-27T12:59:52Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# Several bundles, mounted bundles and visibility

## Gate

The roadmap closes when a code repository mounts two bundles from a private
knowledge repository, an agent reads both and writes to the one it is allowed to,
`okfit validate` reports on each bundle and on the references between them, and
the same repository checked out without the mounts still works. The epic is
issue 443 and its design questions were issue 444. The answers are recorded as
Decisions: [a bundle is a path](../decisions/bundle-mounts.md), [a knowledge
repository is flat](../decisions/knowledge-repository-layout.md), [the
terms](../decisions/bundle-set-terms.md), [named
references](../decisions/named-references.md), [which config
governs](../decisions/config-authority.md), [the per-bundle project
root](../decisions/per-bundle-project-root.md), [profiles per
bundle](../decisions/per-bundle-profiles.md), [the local config
file](../decisions/local-config-file.md), [access](../decisions/bundle-access.md),
[a missing mount](../decisions/missing-mounts.md), [concurrent
writers](../decisions/concurrent-writers.md), [managed
checkouts](../decisions/managed-checkouts.md), [mount
pins](../decisions/mount-pins.md) and [untrusted git](../decisions/untrusted-checkout-git.md). A repository with one bundle at
`okf/` keeps working with no change throughout.

## Slice 1: the bundle set, local config and references (built)

Paths only; nothing is fetched. Delivered on `feat/multi-bundle-set`:

- The config keys `repo`, `bundle.name`, `bundle_set`, `bundles`, `checkouts`,
  `references` and `contribute`, and seven lint codes, in the `1.0` schema.
- The local config overlay and `--no-local` (see [okfit config file
  schema](../interfaces/okfit-config-schema.md)).
- The engine's `BundleSet`, per-bundle validation by each bundle's own config, the
  reference resolver and its outcomes, the widened resource boundary, one graph
  across bundles, and access honored by okfit's own writers.
- The CLI: `--bundle`, `--no-local` and `--verbose`, a run over every present
  bundle by default, and additive JSON (see [okfit CLI](../interfaces/cli-commands.md)).
- The language server refuses a set with no bundle of its own and reloads on
  the local file; the plugin hooks handle a set. (The MCP server first refused it too;
  it now serves the set, see slice 4.)

Still open from slice 1: the dogfood step, adding the sandbox knowledge repository
as a hand-made submodule of this repository and validating it from its root config,
waits on the repository being created.

## Slice 2: mounts (built and released)

Delivered on `feat/bundle-mounts` and released with `@okfit/cli` 0.19.0 (issue 447).
`okfit bundles` lists each declared checkout and where it stands and changes
nothing (offline unless `--fetch`). `bundles mount` makes a managed checkout
present (a submodule add or init, or a clone kept out of history through
`.git/info/exclude`) at its pinned commit; `bundles update` fast-forwards and,
for a submodule, stages the new pin; `bundles add <repo>` validates, writes the
`[checkouts.<name>]` table (project config, or the local file with `--local`)
and mounts it. okfit never commits or stages in the consumer repository, never
discards work, and skips what it cannot vouch for; a remote that refuses access is `unavailable` and exit 0.
Only `kind = "submodule"` or `"clone"` is managed. `okfit init
--knowledge-repo` and `init --add-bundle <name>` start a knowledge repository and
add a bundle to it, `okfit context` lists the checkouts, and the session-start
hook names them. The config schema stays 1.0 with the optional `url` and
`branch` keys of a checkout. Decisions: [managed
checkouts](../decisions/managed-checkouts.md), [mount
pins](../decisions/mount-pins.md), [untrusted git in a
checkout](../decisions/untrusted-checkout-git.md); the CI procedure is
[Mount bundles in CI](../runbooks/mount-bundles-in-ci.md).

Mounts are network-only: a checkout whose address is a local path or `file://` URL is
skipped `local-config` before anything is cloned (accepted 2026-12-01; a local
repository is reached through the user's own `url.<base>.insteadOf`).

Not in this slice: authentication beyond the user's git setup, a manifest shared
with silk's `.repos/`, and any descent into a mounted repository's own
submodules.

## Slice 3: submit, settle and access enforcement

Slice 3 is three pieces, each with its own design.

1. **The access guard hook (built; issue 448).** A `PreToolUse` hook
   denies a write into a read-only checkout before it lands, for `Write`, `Edit`
   and shell commands that read as writes. See [A PreToolUse guard denies agent
   writes into a read-only checkout](../decisions/access-guard-hook.md); it sits
   beside [the PostToolUse hook's scope](../decisions/posttooluse-hook-scope.md).
2. **`okfit bundles submit`** and the `[contribute]` flows (built and released;
   issue 451): the engine, the CLI, a session-start line that reports
   each writable checkout's rules, a `Stop` reminder of unsubmitted edits and the
   `okf-finalize` skill's submit step. See [`okfit
   bundles submit` carries a checkout's edits to its knowledge repository by the
   flow it declares](../decisions/bundles-submit-flow.md).
3. **`okfit bundles settle`** and the hooks and monitor that run it (built and
   released; pull request 572, release 573): it lands a merged pull request and returns
   the checkout to its followed branch, withdraws a closed one as a saved patch,
   rebuilds a conflicting one on the new base and pushes it under a lease, asks
   for auto-merge again after a dequeue, and marks a real conflict or a failed
   required check `needs-resolution` for the agent, who fixes the files and
   submits the same topic. Session start runs it on every host, a Claude Code
   monitor polls its remote half, and `submit` runs a foreground settle first for
   a pull-request checkout with something in flight. See [`okfit bundles
   settle` follows each submitted pull
   request](../decisions/bundles-settle-flow.md); its known limits are in that
   Decision.

## Slice 4: front ends and plugin routers

Slice 4 is four pieces, designed and built one at a time, in this order.

1. **The MCP server serves the set (built and released: pull request 584, release 585;
   issue 450 and the MCP half of issue 538).** Every tool takes a `bundle`,
   `list_bundles` and `okf://bundles` say what exists, `validate_bundle` and
   `stale_report` take `all: true`, a selection the set cannot answer is data, and the project's own
   bundle's resources follow it without a restart. See [The MCP server serves the
   bundle set one bundle per call](../decisions/mcp-one-bundle-per-call.md) and
   [okfit-mcp](../interfaces/okfit-mcp.md).
2. **The language server serves the set (built and released: pull request 588, release 589;
   the language server half of issues 450 and 538).** One session per present
   bundle at the time (the per-bundle session adapter was later removed: the server now
   runs one engine per window with a handle per present bundle), a document answered by
   the bundle its path is in, the reference lints and the
   set's own findings published, no edit offered into a read-only bundle, and a refused
   checkout reported as a finding. See [The language server serves every present bundle,
   one bundle per document, chosen by path](../decisions/lsp-one-bundle-per-document.md).
3. **The CLI acts on every bundle it may act on (built and released: cli 0.22.0).**
   Bare `verify`, batch `verify`, `stale --verify`, `validate --fix`,
   `validate --document`, `query browse` and `sync --publication` no longer ask for
   `--bundle` when several are present. One verify picker covers every writable bundle,
   grouped, with each bundle's identity in its heading and its refusals in the footer; a
   read-only bundle is refused before the picker opens when it is named or alone, and the
   drift preview reveals invisible characters. The engine plans (`planVerifySet`) and the
   existing one-bundle writers write. See [A CLI command with no target acts on every
   bundle it may act on](../decisions/cli-acts-on-every-writable-bundle.md) and [okfit
   CLI](../interfaces/cli-commands.md). Follow-ups, not decided: whether the identity read
   for a bundle in a declared checkout, run under that checkout's strict git allowlist, is
   enough; and loading the drift previews lazily instead of for every ready bundle at once.
   What a refused bundle does to the exit code is decided, not a follow-up: there is no
   config option (see the exit-code consequence in that Decision).
4. **The VS Code extension shows the set (built, not released: issues 725 to 728 and
   730).** The explorer has a node per declared bundle, by name, with a lock when it is
   read-only and its state when it is not loaded; a missing mount copies the
   `okfit bundles mount` command that would put it in place. No edit is offered in a
   read-only bundle. The language server answers `okfit/bundles` and says when a set
   changes. See [VS Code Extension](../modules/vscode-extension.md) and
   [LSP](../modules/lsp.md).

The plugin's skills and agents choose the bundle for a new concept and name it, and
drive submit and settle. How a router links into a bundle is a
[convention](../conventions/router-links.md), and a review agent in CI has a
[runbook](../runbooks/review-agents-in-ci.md) (issue 451; built, not released). The
publications rule (a private bundle rendering into a public surface) stays with
this epic; [the config now marks a bundle private](../decisions/private-bundles.md), and a lint reads the project's `CLAUDE.md`, `AGENTS.md` and `README.md` files (issue 735; built, not released). A mounted bundle is checked for secrets
by the project's rules ([decision](../decisions/secrets-through-betterleaks.md)).

## Mounting a code repository's own bundle (built, not released)

A checkout of a code repository gives the bundle that repository has at home, governed by its own project config, always read-only, with its findings left to that repository. Every bundle that is not mounted now says why. See [which config governs](../decisions/config-authority.md) and [access](../decisions/bundle-access.md). Writing into a mounted code repository, and sending the change there as a pull request, is not planned yet.

## Slice 5: the okfit-action repository

A separate repository, `okfit-dev/action`, built with the effected kit's
action tooling. It runs on `pull_request` and `merge_group`, validates from a
knowledge repository's root config and annotates the pull request.

## Slice 6: code in another repository

Recording the subject's commit at verify time, drift across repositories,
`sync --staged` when code and knowledge land in two repositories, and what a code
pull request shows about its knowledge change. Slice 1 already delivers the
written form and the present or absent checks.

## Known gaps

- `okfit mv` neither rewrites nor lists a path field that names the moved concept by a relative
  path into a sibling bundle ([limitation](../limitations/mv-cross-bundle-references.md)).
- An id several bundles hold and `mv` still need one bundle
  ([limitation](../limitations/one-bundle-commands.md)).
- `[contribute]` is acted on only by `okfit bundles submit` and `okfit bundles settle`,
  and a checkout's `kind` only by `mount`, `update` and `submit`; the knowledge repository's
  `[contribute]` does not narrow a bundle's access.
