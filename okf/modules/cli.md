---
type: Module
title: CLI
description: The okfit command line -- validate, init, context, verify, query, and sync, built on effect/cli and @effected/cli-kit, with audience flags and interactive prompts.
status: stable
resource: ../../packages/cli
x-okfit-kind: package
tags:
  - architecture
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
x-okfit-integrity:
  generated:
    body: b0e391fd8cc00f75
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: bbcb1497336ebf70
verified:
  - by: human:spencer
    at: 2026-12-05T23:43:49Z
  - by: human:spencer
    at: 2026-12-07T17:43:21Z
  - by: human:spencer
    at: 2026-12-07T19:19:26Z
  - by: human:spencer
    at: 2026-12-08T19:45:49Z
  - by: human:spencer
    at: 2026-12-13T19:27:27Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-24T02:21:58Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-27T18:21:11Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
  - by: human:spencer
    at: 2026-12-30T16:15:30Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# CLI

## Purpose

`@okfit/cli` is the `okfit` bin: `okfit validate`, `okfit init`, `okfit context`, `okfit verify`, `okfit query`, `okfit sync`, `okfit lint`, `okfit graph`, `okfit stale`, `okfit mv`, `okfit new`, `okfit markdown import`, `okfit plugins install`, `okfit style` and `okfit bundles` (with `add`, `mount`, `update`, `settle` and `submit`); built on `effect/cli` for the command tree, flags, and help, and `@effected/cli-kit`'s `CliRuntime.main`/`CliTheme`/`CliExit` for assembly, failure rendering, color, and exit codes. It is a presentation shell over [Engine](engine.md): config discovery and the validate/verify/sync/init/context programs live in `@okfit/engine`, not here (`packages/cli/CLAUDE.md:1-8`). The distribution comes from `@effected/kit`'s `CurrentDistribution` reference; `Distribution` itself is re-exported from `@effected/kit` too -- see [okfit's front ends build on @effected/{engine,cli,mcp} rather than hand-rolled equivalents](../decisions/effected-kit-adoption.md). `okfit context` prints the same orientation data (project root, bundle root, config path, profile, vocabulary, and the `checks` it would run with each one's status) without loading the bundle (`--trust` is the one opt-in load, adding drift, stale and unverified counts) -- cheap enough for a Claude Code hook to call on every session and every in-bundle write. It also prints [what is checked in the project and what is not](../interfaces/cli-commands.md#what-is-checked-and-what-is-not). `validate` also takes `--target 0.3`, `--fix`, `--only` and `--dry-run` (engine's `applyMigrationFixes`; only `0.3` is accepted, and a refused combination is a `ValidateUsageError`, exit `64`; under `--format json` a usage error the argument parser raises also prints one error envelope on stdout), documented in `okf/interfaces/cli-commands.md`. A human `validate` run counts a finding that `--fix` would refuse apart in the `OKF 0.3:` summary (`commands/validate.ts` plans the fixes over the final bundle for that) and prints one `hint:` line when `RunResult.legacyKeys` is not empty (#493, #498); `validate`, `lint` and the MCP `validate_bundle` pass the discovered config path through. `verify` also takes `--all` and `--type <Type>` (repeatable) to attest a whole selection at once instead of one id at a time (and `--stable`/`--draft` to set `status` in the same write as the attestation), `query list|get|neighbors` renders the engine's `ConceptQuery` results as a human table or a `Query*Envelope`, filtered by `--verified`, `--unverified`, `--drifted`, `--stale` and `--current` (draft and stable only), with `--status unknown` selecting concepts whose `status` is outside the vocabulary (printed `unknown(<raw>)`; `query get` also prints a deprecated concept's `replacement`), and `sync` also takes `--since <YYYY-MM-DD>` (widens the log floor) and `--staged` (the pre-commit shape: stamps only the git index with `now` and re-adds what it writes) -- see [Engine](engine.md) for what each does; this package only threads the flags through.

Every command that reads config also takes `--bundle <name>`, `--no-local` and
(all but `query`) `--verbose`, and acts on every present bundle of the project's
bundle set by default. `internal/bundle-flag.ts` declares the three flags;
`internal/bundle-set.ts` is the one path to the bundles (`resolveSet`: resolve the
config, resolve the set, select with `--bundle` through `selectSet`, which `validate`
calls on the set the engine's folder recipe resolved: `validate` builds one engine, resolves the folder once,
and hands a `--document` to it as an open buffer rather than building a second engine under the overlay; the rerun after `--fix` validates again on that engine; `validate` and `lint` load the selected bundles and those their references point into) and holds the four ways a command finds
its bundles: `actingBundles` (a command with no target: the bundle `--bundle` names, else
every present one), `holdingBundle` (the one bundle a target lies in; an id lookup fails when a present bundle cannot be read, and with
its `tolerant` option, which `mv` passes, that bundle is passed over when a readable one holds the target),
`publicationHolder` (the bundle that holds a Publication id) and `documentBundle` (the bundle
a `--document` path belongs to). `selectSet` also prints, for every command, the stderr note that the project root lies inside a
declared checkout (`printEnclosingNote`, on the engine's `enclosingCheckout`); a command that resolves
the set again passes `enclosingNote: false`, so the note is printed once. `internal/per-bundle.ts` is the shared run-per-bundle loop
(a heading per bundle, the highest exit code, a failed bundle reported while the others
go on) and `commands/verify-set.ts` the plan-then-write flow of `verify` and
`stale --verify`;
`internal/report-set.ts` and `internal/print-set.ts` build the `validate` and `lint`
report and its grouped text; `errors.ts` renders `UnknownBundleError`,
`BundleReadOnlyError` and `BundleSetConfigError` (exit 64) and a file that is not
valid UTF-8 (exit 3). `init` also makes `.gitignore` ignore the local config files.
Behavior per command, the exit-64 cases and the JSON additions are in
`okf/interfaces/cli-commands.md`; the CLI never writes into a bundle the engine's
guard refuses, and every helper that leads to a write takes a required bundle entry.

## Bundles

`commands/bundles.ts` holds `bundlesCommand` (the list: `okfit bundles [--fetch]
[name...]`, which changes nothing) with `bundlesAddCommand`, `bundlesMountCommand`
and `bundlesUpdateCommand` beneath it. They resolve the bundle set, hand the
declared checkouts to the engine's `mounts/` module and render its
`BundlesEnvelope` (`render/bundles.ts` is the human half: one block per
checkout, an outcome line after `mount` and `update`). They take no `--bundle`,
since they act on checkouts. `bundles add` validates a declaration, writes the
`[checkouts.<name>]` table under a lock file, then mounts it, and wraps the
mount's envelope in `BundlesAddEnvelope`. A write whose set cannot be resolved
again still prints the write's rows and exits `64`. `init` gains
`--knowledge-repo` and `--add-bundle <name>`, and `context` lists `checkouts`.
Behavior, flags and the JSON shapes are in `okf/interfaces/cli-commands.md`; the
reasons are in [managed checkouts](../decisions/managed-checkouts.md) and [mount
pins](../decisions/mount-pins.md).

`bundlesSubmitCommand` takes `--topic`, `--title`, `--body`, `--check`, `--confirm-removed` and checkout
names, refuses a non-kebab topic, and without `--check` a missing topic or title, before reading any checkout (exit `64`),
runs the engine's `submitCheckouts` on the live git and GitHub layers and prints one
line (or `render/submit.ts`'s `SubmitEnvelope` row) per checkout. The exit code is
the worst outcome: `64` for a refusal, `1` for a conflict, an invalid tree or a
failure, else `0`. The reasoning is in [`okfit bundles submit` carries a checkout's
edits to its knowledge repository](../decisions/bundles-submit-flow.md).

`bundlesSettleCommand` takes checkout names, `--check`, `--remote-only`, `--restore` and a
repeatable `--drop`. `settleUsage` refuses a contradiction before any checkout is
read (exit `64`): `--check` with `--remote-only`, `--drop` with either, `--drop`
without exactly one checkout, or a `--drop` value that is neither a topic nor a
`#<n>` position, and `--restore` on the same terms with a topic only. The command gives the engine the real process id, the host's name and a liveness
probe for the checkout lock, runs `settleCheckouts` on the live git and GitHub
layers, and prints through `render/settle.ts`: a reason only when it is one of
okfit's fixed ones, a topic only when it is a topic, a pull request as a number, and
diagnostic text to stderr only, never to stdout or JSON (`okfit.bundles.settle/1`).
The exit code is `64` for a refusal, `1` for `needs-resolution` or a failed step,
else `0`; `settle` is a reserved checkout name. The reasoning is in [`okfit bundles
settle` follows each submitted pull request](../decisions/bundles-settle-flow.md).

## Verify, revoke and drift

`okfit verify <id>` on a concept that drifted or cites code that changed, for a human audience on an
interactive terminal, prints the git diffs since the bound verification and
asks to confirm (`commands/verify-confirm.ts`). The picker's preview pane shows the same diffs (`commands/verify-preview.tsx`), and `render/patch.ts` draws both. `--no-diff` skips the prompt, and
JSON carries only an optional `prior_integrity`. `okfit verify --revoke
<id>` removes the current actor's own entries, exits `64` when there is
nothing to revoke and on a usage conflict (with `--all`, `--type`,
`--stable`, `--draft`, `--at`, or no id). A single-id verify that would write an entry
before the concept's `generated.at` (`--at` earlier, or a `generated.at` in
the future) exits `64` with `VerifyNotCurrentError`, because OKF v0.3 §5.3
stops counting such an entry; a batch, an id list and both pickers skip the concept as `not-current` instead, and `commands/verify-picker.ts` prints one `left out <id>: ...` line per row it dropped, each naming the next step (`render/verify.ts#notCurrentReason`, the same step as the single-id refusal; #470, #504); the confirm prose names a drift of
`verified-before-change` as "verified before its last change". See
[A verification is bound to the content it
covered](../decisions/verification-binds-content.md).

## Audience and interactive prompts

Every subcommand takes the global audience flags `--audience <human|agent|ci>` and the shorthands `--human`, `--agent`, `--ci`; `OKFIT_AUDIENCE` is the environment fallback (flag, then env var, then detection), and giving more than one flag is exit `64`. `CliRuntime.main`'s `env: { audienceEnvVar: "OKFIT_AUDIENCE" }` wires the audience, `CliTheme` and the interactive-terminal gate, and `main.ts` runs the root command through `CliAudience.run`. The audience shapes presentation and decides whether prompting is allowed; it never refuses a command. Interactivity is the audience being human with a terminal on stdin and stdout, and not `--format json`.

Four commands prompt, only when interactive: bare `okfit verify` opens a picker (`commands/verify-picker.ts`: a MultiSelect by type, then a Confirm with a promote-drafts toggle, then one `runVerifyIds` (all-or-nothing writes; an unknown status, a not-current concept or one that changed since the picker showed it is skipped with its reason) in [Engine](engine.md); when any row is drifted the list is `commands/verify-preview.tsx`: the same selection keys beside a two-pane preview of the highlighted row's diff since its verification was bound); `okfit query browse` (and bare `okfit query` on a terminal) opens a read-only browser: `commands/query.ts` checks `CliInteractive` first (else a `QuerySelectionError` `browse-needs-terminal`, exit 64), loads every row, body and neighbor set through `ConceptQuery` before mounting, and mounts `commands/query-browser.tsx` through `CliUi.lazy`; the pure state, filters and `browserStep` reducer live in `commands/query-browser-state.ts`. The screen resolves on Esc or `q` (exit 0), unlike the pickers; `okfit stale --verify` reuses that picker (`commands/stale-verify.ts`) over the stale concepts and writes through `runVerifyIds` with `refreshStaleAfter`; `okfit sync` shows its plan on the screen that confirms `Write N file(s)?` (`commands/sync-confirm.ts`, `sync-confirm-screen.tsx`), then applies that exact plan. A human sync run also prints one stderr warning (`humanClockWarning`) when `SyncResult.clockBehind` is set; the confirm screen shows it below the plan instead, so a cancel still shows it and it is not printed again after the writes. `okfit init` runs a wizard (`internal/initWizard.ts`) for whichever of profile, `--bundle <dir>` and `--config-location` was not given as a flag. Cancelling (Esc, `q`, Ctrl-C, answering no) is the kit's `Cancelled`, exit `130`, nothing written; `renderFailure` prints the kit's own `defaultLines` for a cancelled or non-interactive run (`details.isCancelled`, `details.isNotInteractive`), with no `error:` prefix; it reads the kit's `details.isDefect` to give a defect the `error:` report plus a `Please report at` issue link and a typed failure one line: every value a refusal quotes (an argument, a config value, a file name) prints on one line, a break inside it a space, so only a list the refusal means to print (the `mv` file lists, built with `MoveError.list`) has more than one. The wizard offers only the profiles okfit ships, so it skips the profile screen while there is one, and it runs no plugin the config declares. `ink` and `react` are `@okfit/cli` dependencies loaded lazily, so a non-interactive run never imports them. Contract details: [CLI commands](../interfaces/cli-commands.md).

## Report rendering

The human reports of `validate`, `lint`, `verify` and `stale` render
through the `@effected/cli-kit` Doc IR (`render/human.ts#humanDoc`,
`render/verify.ts#humanVerifyDoc`/`humanVerifyBatchDoc`,
`render/stale.ts#humanStaleDoc`), printed with `Doc.print`. Plain output is
byte-identical to the string renderers they replaced, which stay exported.
For a human, the `file:line:col` prefix (and a stale id) is an OSC 8 link to
the file. Under GitHub Actions, `validate` and `lint` add one workflow
annotation per diagnostic; `annotationDir` resolves the bundle root against
`GITHUB_WORKSPACE` so the annotation's `file` is workspace-relative, or
omitted for a bundle outside it. The interactive screens are covered end to
end by a pty suite (`__test__/e2e/pty.e2e.test.ts`, helper
`__test__/e2e/utils/pty.ts`) that drives the built bin through the system
`script` and skips where `script` is absent.

## Markdown outside the bundles

`internal/repository.ts` gives `okfit lint` the files of [the repository scope](../decisions/repository-scope.md): it splits the targets
between them and the bundles, asks the engine for the findings and prints them after the bundles'. `internal/lint-fixes.ts` writes
their fixes.

A target is matched as the disk would find it (`./`, another case, another Unicode form). A failed write there is reported beside the bundles' result, not instead of it.

## Config discovery and exit codes

Config loading has two branches, chosen once per invocation, never one chain with a conditional resolver list (K-10/K-57), assembled in [Engine](engine.md)'s `config/layer.ts#buildConfigLayer` as ONE `AppConfig.layer(OkfitConfigFile, ...)` call varying only the chain options: `--config <file>` given -- the path is statted first, then the layer carries only `resolvers: [ConfigResolver.explicitPath(path)]` and `xdg: false`, no upward walk, no XDG probe (the user, native and system tiers are still read for `load_plugins`: a `false` there keeps every plugin off whatever the flag says). No `--config` -- the layer carries `resolvers: [ConfigResolver.upwardWalk({ filenames: [".okfit.toml", "okfit.toml", ".config/okfit.toml"], stopAtMarker: [".git"], name: "project" })]` and `systemEtc: true`, landing personal defaults at `$XDG_CONFIG_HOME/okfit/config.toml` (`xdg`/`native` stay on their defaults) and system defaults at `/etc/okfit/config.toml`. A `ConfigCodecError`/`ConfigValidationError` from either branch is wrapped into `ConfigMalformedError` naming the failing path. Exit codes: `0` clean, `1` lint/profile errors, `2` conformance errors, `3` infrastructure failure, `64` usage error, `130` interrupt (`packages/cli/CLAUDE.md`).

The exit code is handed on only when stdout and stderr have drained (`internal/drained-teardown.ts`, the `runMain` teardown): a write to a pipe is asynchronous on macOS and Windows, and `process.exit` before it is through cuts a report over 64 KB. A reader that closes the pipe early ends the wait, with the same code.

A promise that a plugin leaves rejected does not end the run. `main` runs the program under the kit's `ProcessGuard`, for rejections only (`internal/strayRejections.ts`). The engine says through `onPluginCode` that the code of a plugin or a rule module may run now. From then on a stray rejection is one clean line on stderr, and the report and its exit code are what they would have been. Before that it is a bug of okfit: it is reported with its stack and exits `1`. An exception nobody caught, such as one from a plugin's timer, still ends the process ([plugin loading limits](../limitations/plugin-loading-limits.md)). The servers have [a rule of their own](../decisions/server-crash-survival.md).

## Process and dependency boundaries

`process` is read only in `bin.ts`, `main.ts`, every file under
`commands/`, and `version.ts`
(`CLI_VERSION`, one of the three numbers `okfit --version` prints beside
`ENGINE_VERSION` and `OKF_SPEC_VERSION`; `main(options?)` accepts the
`distribution` the meta-package's bin shim passes through — see [The
engine version, not the producer version, is what a report is compared
on](../decisions/comparable-version.md)).
`internal/tty.ts`, this package's former sole reader of `isTTY`/
`NO_COLOR`, and `internal/exit.ts` (`setExitCode`) are deleted: color is
now `@effected/cli-kit`'s `CliTheme` decision, read through the ambient
`ConfigProvider` rather than `process`, and exit codes go through
`CliExit.set` -- a **user-visible change**: `NO_COLOR` used to disable color
only when it was exactly `1`; now any non-empty value does, the
no-color.org rule.
Everything under `render/` is pure or Effect-typed with no `process`
access and no `@effect/platform-node` import (`packages/cli/CLAUDE.md`,
K-9/K-49). This package no longer imports `@effected/app` at all -- config
discovery moved to [Engine](engine.md), enforced as a blanket
`{ forbidImports: ["@effected/app"] }` `SourceBoundary` rule (from
`@effected/workspaces/testing`), broader than a three-name
(`App`/`AppStore`/`AppCache`) allowlist. `package.json`'s `dependencies`
block is the full runtime closure this package's own code, plus core's and
profiles' peers, need -- not a list to "clean up" for apparently-unused
entries (`packages/cli/CLAUDE.md`, K-35). `@okfit/engine` declares no
`peerDependencies` of its own, so nothing here satisfies one on engine's
behalf.

`commands/plugins.ts` is `okfit plugins install` ([what it does](../interfaces/cli-commands.md#okfit-plugins-install)). The work is the engine's `installPlugins`, over a config resolved under `withoutPluginCode`, so no plugin runs. The command finds npm's global directory from `process`, which the engine does not read, and `render/plugins.ts` has the lines and the JSON document.

`commands/style.ts` is `okfit style` ([what it does](../interfaces/cli-commands.md#okfit-style)). It resolves the config and the plugins of one bundle and loads no bundle. The engine's `styleEnvelope` answers, and `render/style.ts` prints the answer for a person.

Telemetry: the `okfit` bin's OTLP export follows [Telemetry export at the three entry points](../interfaces/telemetry.md).
