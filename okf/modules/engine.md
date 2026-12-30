---
type: Module
title: Engine
description: The shared okfit engine -- platform layer, config discovery, and the validate/verify/sync/init/context programs both the CLI and the MCP server depend on directly.
status: stable
resource: ../../packages/engine
x-okfit-kind: package
tags:
  - architecture
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
x-okfit-integrity:
  generated:
    body: a6ff7642421bbeb8
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 5b7d803eb13e9ad6
verified:
  - by: human:spencer
    at: 2026-12-05T23:43:50Z
  - by: human:spencer
    at: 2026-12-06T22:28:01Z
  - by: human:spencer
    at: 2026-12-07T17:43:23Z
  - by: human:spencer
    at: 2026-12-07T19:19:27Z
  - by: human:spencer
    at: 2026-12-08T19:45:50Z
  - by: human:spencer
    at: 2026-12-09T21:25:36Z
  - by: human:spencer
    at: 2026-12-11T05:46:11Z
  - by: human:spencer
    at: 2026-12-13T19:27:27Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-23T18:30:05Z
  - by: human:spencer
    at: 2026-12-23T20:32:26Z
  - by: human:spencer
    at: 2026-12-23T22:36:54Z
  - by: human:spencer
    at: 2026-12-24T02:21:58Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-27T04:03:24Z
  - by: human:spencer
    at: 2026-12-27T12:59:52Z
  - by: human:spencer
    at: 2026-12-27T15:41:36Z
  - by: human:spencer
    at: 2026-12-27T17:34:59Z
  - by: human:spencer
    at: 2026-12-27T18:21:11Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
  - by: human:spencer
    at: 2026-12-30T01:29:40Z
  - by: human:spencer
    at: 2026-12-30T16:15:30Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# Engine

## Purpose

`@okfit/engine` holds the platform layer, config discovery, and the
validate/verify/sync/init/context programs shared by `@okfit/cli` and
`@okfit/mcp`, plus the JSON envelope contracts both front ends render
(`packages/engine/CLAUDE.md:1-6`). It replaces the arrangement where
`@okfit/cli`'s own barrel was the copy contract `@okfit/mcp` depended on
— see [A shared @okfit/engine package replaces
cli-as-copy-contract](../decisions/engine-front-end-split.md) for why.
`@okfit/mcp` depends on this package directly and no longer depends on
`@okfit/cli` at all.

## The platform layer

`platform.ts`'s `OkfitPlatform` is the one XDG/Node platform layer both
front ends provide wholesale, built around a single
`OKFIT_APP_NAMESPACE` literal (`"okfit"`) that exists exactly once in the
whole codebase. Both `@okfit/cli` and `@okfit/mcp` resolve the same
user-level config directory structurally, because they provide the same
layer, rather than by two independently maintained copies agreeing
(`packages/engine/CLAUDE.md`).

Its filesystem refuses to read a FIFO, a socket or a device (`regularFiles.ts`). Opening a FIFO nobody writes to blocks a thread of Node's pool, and the process then ends on nothing but `SIGKILL`. Core's `FileSystem.open` has no non-blocking flag and a `stat` before it can be raced, so each read first opens the file with `O_NONBLOCK` and looks at the type of the open file. `readFile` then reads from that same handle, and `open` goes back to core's filesystem through `/dev/fd`. The handle is a `FileHandle`, because Node's `fs.readFile(<descriptor>)` answers a read that failed with an empty file. On Linux the non-blocking open of a file another process holds a lease on fails with `EAGAIN`; when a `stat` says it is a regular file it is opened the normal way, which waits for the lease. The guard is in the platform layer rather than at each read, so it also covers the config file and the reads the kit does.

## Config discovery and the five programs

`config/layer.ts#buildConfigLayer` builds the two-branch `AppConfig.layer` call (`--config <file>` given vs. the upward-walk-plus-XDG chain) that `okfit-config-schema.md` and `okf/decisions/cli-config-discovery-*.md` describe from the consumer's side. A config that fails decode surfaces as `malformed config <path>: <key>: <reason>`, naming every failing key and its reason (the layer and `OkfitConfig.read` decode with `errors: "all"`). `validate/run.ts`, `verify/{locate, splice,run}.ts`, `sync/{generated,index,log,write,run}.ts`, and `init/scaffold.ts` are the five programs; `render/*.ts` holds the envelope half of each JSON contract (`ContextEnvelope`, `VerifyEnvelope`, `SyncEnvelope`, `JsonEnvelope`/`JsonErrorEnvelope`), leaving each front end's human-readable rendering to render there instead. `version.ts` exports `ENGINE_VERSION`, the one build-time constant in this package (`process.env.__PACKAGE_VERSION__`, replaced by the bundler). Every envelope renderer stamps it as `engine_version` itself rather than taking it from the caller. The renderers also take an optional `distribution` the front ends thread through from `main()`. See [The engine version, not the producer version, is what a report is compared on](../decisions/comparable-version.md). `machineConfigPaths` names the user and system config files, whether they exist or not; the language server watches them.

`render/distribution.ts`'s `Distribution`/`DistributionField` are now
re-exported from `@effected/kit` rather than declared locally, so
`@okfit/cli`'s `CurrentDistribution` reference and every envelope in this
package agree on one shape -- see [okfit's front ends build on
@effected/{engine,cli,mcp} rather than hand-rolled
equivalents](../decisions/effected-kit-adoption.md).

`validate/run.ts#run` and `sync/run.ts#runSync` both now carry `Digest.Digest` (`effect/crypto`) in their dependencies, satisfied for free wherever `OkfitPlatform` already runs -- it merges `NodeCrypto.layerDigest` beside `NodeServices.layer`, which no longer carries crypto -- since `Provenance.bodyCheck`, `Derivation.bodyDigest` and `Trust.check` (`verified-drift`) need it. `verify/integrity.ts` locates and splices the top-level `x-okfit-integrity` block (`locateIntegrity`, `spliceIntegrityVerified`, plus the `x-okfit-integrity.generated.body` splice sync uses), failing closed on aliases, merge keys and flow mappings. Its zero-length inserts join `orderVerifyEdits`/`mergeSameOffset` so edits at one offset merge into one. Two zero-length inserts at one offset are the "overlapping edits" case `MarkdownEdit.applyAll` treats as a programmer error. Digests that are all digits or digits-e-digits are written single-quoted. `Trust.check` reports `verified-drift` as a check. The step assembles the per-concept `signals` (from each concept's own `signal` fact, `Trust.parts`, and the staleness at the step's `now`) even when the lint is `off`, because the editor and agent surfaces need them. The engine keeps the last ones of each bundle (`signals(root)`). `ConceptSummary` carries `tier`, `integrity` `stale` and `staleness` (`fresh`, `stale`, `unknown` or `malformed`), `TrustDrift` holds `reason`, `edited_by` and `edited_at`, and `ConceptFilter` takes `verified` (`current` or `unverified`), `drifted` and `stale`, with `signalFor` looking up one concept's signal. `trust/run.ts#runContextTrust` backs `okfit context --trust`. See [Every okfit digest lives in one integrity family](../decisions/integrity-family.md).

Every `verified` write (`runVerify`, `runVerifyBatch`, `runVerifyIds`) also binds `x-okfit-integrity.verified`; the refresh path rewrites the binding in the same edit. Candidate selection counts an actor as already verified only when it holds the current binding. A binding is current only while its bound entry is a current event by OKF v0.3 §5.3. So batch and the picker re-offer drifted concepts, a concept verified before its last change included. `stale --verify`'s candidates come from staleness alone (`selectStaleCandidates` never consults integrity). `runVerify` refuses a write that would not be current: `--at` before `generated.at`, or a `generated.at` in the future, fails with `VerifyNotCurrentError` (exit `64`). Its `kind` is one of these, and the message differs for each:

- `blocked` (with `blockedBy`, the earliest verification dated between `now` and the stamp), when `generated.at` is more than five minutes later than the run's `now` and sync would skip the re-stamp.
- `future`, when it is more than five minutes later and sync re-stamps it.
- `near-future`, when it is later by less than that.
- Absent, when `now` is not given or `generated.at` is not later than `now` (only `--at` is early).

`runVerifyBatch`, `runVerifyIds` and both pickers do not fail on such a concept. `select.ts#notCurrentDetail` skips it with the reason `not-current` and a `notCurrent` detail (`VerifySkip`). `runVerify`'s refusal also reads that function, so the `kind` and `blockedBy` are computed once. `skipped` of `runVerifyIds` is in the order the ids were given. `loadPickerCandidates` and `loadStaleCandidates` drop the row and return it in `leftOut` as a `VerifySkip` (`id`, `reason`, `notCurrent`), sorted by id. An id list where every concept is not current writes nothing and succeeds (#470).

`cited/` reads the files a concept cites, for [the signal of changed code](../decisions/cited-code-changed-signal.md). `readCited` in `cited/files.ts` is the one function that resolves, reads and digests them. Recording and checking both call it, so the two cannot disagree on what a value names. `cited/record.ts` makes the map a verification writes. `cited/signal.ts` compares a map with the files and makes the `resource-changed` findings.

`cited/review.ts#citedReview` gives what a person is shown before they verify again: the patch of each cited file that changed, and the digest of every cited file at that moment. `verify/diff.ts#changeSince` finds the verified version by its digest in at most 20 commits. Without a match it takes the last commit before the verification and marks the patch `approximate`. A file in a checkout okfit manages is read under the strict git rules, whatever the citing bundle is trusted with.

- A file is read through `readConfinedPrefix` in its reference root: regular files only, at most 1 MiB, no git.
- The `cited-code` check reads through `DiskFacts.digest`, which keeps a digest until the next `full` event. The check is declared `onEdit: "skip"`, so a keystroke reads no cited file.
- `Engine.cited` answers the same signal for one concept, for a hover or an editor action.
- The verify, query, context and picker programs compute it for their bundle in one pass with `citedSignals`. Only a concept whose integrity is `current` has files read.

`verify/revoke.ts` implements `--revoke`: it removes the current actor's own `verified` entries, clears `x-okfit-integrity.verified` when it was bound to one of them (and `x-okfit-integrity` when empty), removes the `verified` key when its list empties, and reports `removed`, `binding_cleared` and `revoked_by`. It fails with a typed error when there is nothing to revoke. `verify/diff.ts` builds the git diff from the last commit at or before the bound `at` to the working tree, and the verify envelope gains an optional `prior_integrity`.

`runSync` migrates legacy digests: `generated.body_sha256` becomes
`x-okfit-integrity.generated.body` and a Publication's `renders[].body_sha256`
becomes `x-okfit-renders[].body`, both cut to 16 hex. The plan and output report
`migrated`, and the skip reasons gain `integrity-unsupported` and
`renders-unsupported`. Migration never touches `verified` and never writes
`x-okfit-integrity.verified`. The same pass renames the old `integrity` key and the built-in
profile fields to their `x-okfit-` spellings, skipping a concept with both spellings
(`legacy-key-conflict`) or a key it cannot rename in place (`legacy-key-unsupported`); see
[okfit's keys carry the x-okfit- prefix](../decisions/okfit-keys-carry-x-okfit-prefix.md).

`verify/run.ts#runVerifyBatch` attests a whole selection at once -- `--all`, narrowed or replaced by `--type <T>` -- instead of one id at a time. It collects every concept whose type sets `require_verified`, plus (with no `--type`) every drifted concept of any type, that the caller does not hold the current binding on. It skips `status: draft` concepts and ones already verified by the caller, and fails closed (nothing written) if any selected concept's `verified` shape cannot be spliced safely. An empty or undeclared-type selection is a typed `VerifySelectionError` (exit `64`), as every refusal of `verify` is, an unknown single id included. `render/*.ts` gained `VerifyBatchEnvelope` alongside the single-concept `VerifyEnvelope` for `--format json`. `verify/select.ts#selectAttestable` holds the selection rules once (skip `draft`, `deprecated`, unknown-status and already-verified concepts, each with its reason; the batch skip reason for an unknown status is `unknown-status`). `runVerify` takes an optional target status that it splices in the same write as the attestation through `FrontmatterEdits.status`. The envelope's `status` field reports `{ from, to }`. Writing a concept back keeps a leading UTF-8 byte-order mark.

`verify/plan.ts#planVerifySet` plans a verify run over the present bundles of a set. Per bundle it reads the user's identity from that bundle's own repository's git config (`okfit.actor`, else `user.name` and `user.email`), by a plain value read that the checkout trust rules do not gate. Only someone who can write that checkout's local git config can set it; cloned content cannot. Per bundle it answers `Ready` (the identity and the picker or stale candidates) or `Refused` (reason `read-only`, `no-identity`, `actor-not-allowed` or `unreadable`, one cleaned line, the exit code its failure carries, `0` for read-only). It reads and writes nothing, never fails typed (a bundle's failure is its own `Refused`) and leaves the writes to the one-bundle writers; `failureExitCode` is the one reader of a typed failure's exit code. `VerifyBatchEnvelope` gained an optional `bundle` and an optional `refused { reason, message }` (reason also `failed`, for a writer that failed after the plan accepted the bundle); `verified_by` and `verified_at` are optional and absent exactly when `refused` is present, and `exit_code` is a number. `JsonFixes` gained a per-item `bundle` and an optional `by_bundle` (each entry with its own four keys, and `failed { message, exit_code, written }` or `skipped: "read-only"`); `drifts` at the top is empty over several bundles and `by_bundle` is authoritative.

`verify/run.ts#runVerifyIds` is the explicit-id sibling of `runVerifyBatch` (issue 214). It attests the ids it is given, skipping an unknown status or a not-current concept (each with its reason) and writing the rest all-or-nothing, with an optional promote-drafts step that sets `status: stable` in the same write. Its `shown` option maps a concept id to the file text the picker row was made from (`PickerCandidate.source`). A concept whose text differs now, or that is gone, is skipped as `changed-since-shown`, and one whose content cannot be hashed as `content-unhashable` (#605). `runVerify` takes `shown` too, the text the prompt showed (`DriftInspection.source`), and refuses with `VerifyConceptNotFoundError` reason `changed-since-shown`. Both take `shownCited` for the cited files, the digests the person was shown (`CitedReview.digests`), with the same outcome. For the concept it is the text and not the content digest, because the digest omits `status`, `generated`, `stale_after` and `verified`, and the writer rewrites `status`, `stale_after` and `verified`: a digest would let it undo an edit to them. With or without `shown`, every verify and revoke writer compares the file with the text it read, when it plans the edit and again just before the write. An edit or a deletion in between is `changed-during-read` (a skip in a batch, an id list or a revoke of several; a refusal for one id). A change in the moment between that second look and the rename is still overwritten: `AtomicFile.write` has no compare-and-write. `verify/select.ts#selectPickerCandidates` and `verify/run.ts#loadPickerCandidates` list what the interactive `okfit verify` picker offers. That is concepts of a `require_verified` type the caller has not attested, plus every drifted concept of any type, drafts included, deprecated and unknown-status concepts excluded. The `verified-drift` lint's remedy is `okfit verify`, so the picker must offer what it flags. Each row carries its absolute `path` and `boundAt`, and `verify/run.ts#loadPreviews` runs `changeSince` for the drifted rows (a git failure reads as `no-baseline`) and `citedReview` for the rows whose cited code changed. `PickerCandidate.path` is bundle-relative from `selectPickerCandidates` and `selectStaleCandidates`, and absolute from `loadPickerCandidates` and `loadStaleCandidates`. A bare `verify` with no selection is still a `VerifySelectionError` (exit `64`); its message now ends `(run in a terminal to pick interactively)`.

`verify/select.ts#selectStaleCandidates` and `verify/run.ts#loadStaleCandidates` list the concepts `okfit stale --verify` offers (the stale ones; deprecated and unknown-status concepts excluded; a concept whose `stale_after` is malformed is never stale, so it is never offered). `runVerifyIds` takes a `refreshStaleAfter` option. Each attested concept's `stale_after` is rolled forward to the attestation instant plus `lifecycle.default_stale_after` in the same all-or-nothing write, through the shared `verify/locate.ts` and splice helpers. A re-attest by the same actor overwrites that actor's own `verified[].at` rather than appending. See [stale --verify rolls stale_after forward](../decisions/stale-verify.md).

## Migration report and fixes

`migrate/findings.ts` holds `migrationFindings(bundle, config, target, others?)`, where the optional `others` (default `[]`) are the bundle's non-concept Markdown sources. It has five codes (`okf-version-undeclared`, `okf-version-older`, `okf-version-unparsable`, `root-relative-path`, `computation-locator`), found by resolving each reference under both fallback rules, in every Markdown file of the bundle that is not a concept. `computation-locator` appears only while the bundle reads with the legacy locator and the two readings differ. A bundle with no root index gets an `okf-version-undeclared` finding for `index.md` with no fix. A root index whose frontmatter never closes or does not parse gets the same code with a message that names that cause (`okf_version cannot be read, because ...`) and keeps the fix, which `fix.ts` then refuses with its reason. `fixes/` applies the [fixes that diagnostics carry](../decisions/fixes-on-diagnostics.md). `plan.ts#planFixes` plans over texts in at most ten rounds. `apply.ts#applyFixes` runs it for one bundle on an engine (each round is an event over the planned texts as open documents, closed at the end) and writes the result, or fails with `FixWriteError`. `edits/confinedWrite.ts` is the writer it shares with the migration fixes. `migrate/fix.ts` holds `planMigrationFixes` and `applyMigrationFixes`, which write the two safe fixes (`okf-version`, `root-relative-path`). They:

- Refuse the version fix while a root-only reference remains, while an Attested Computation would lose its computation or while a Markdown file could not be read. They also refuse it when `okf_version` cannot be edited in place, or when the root index's opening fence is malformed or its frontmatter does not parse. The run continues.
- Re-record `x-okfit-integrity.generated.body` for a concept whose digest matched before the edit.
- List `drifts`: each edited concept whose integrity was current before the edit, and each whose `x-okfit-integrity` block the fix will not edit.
- Keep a BOM and the file's line endings.

Each refusal has its `reason`, the text the CLI prints, and its `cause` as data; `migrationRefusalText` (`migrate/refusals.ts`) words it for the editor and MCP, where a flag such as `--only` means nothing. Both read and write the root index, the concepts and the non-concept Markdown themselves, so they need `FileSystem`, `Path` and `Digest`. `validate/run.ts#run` takes a `target` and returns the findings as `migration`; they render as a fourth diagnostic source, `"migrate"`, which `render/exit.ts` never counts toward the exit code. The JSON envelope gains `target`, `fixes` (the named `JsonFixes`) and `summary.migration_findings`. `RunResult.legacyKeys` lists the ids of the concepts that still use okfit's old key names, over the whole bundle even when a caller narrows the report, so a front end can point at `okfit sync`; it is advisory and not a finding. `RunOptions.configPath` names the config file in `config-okf-version-stale`; `ResolvedProjectConfig.configPath` is the value the validate, lint, MCP and LSP front ends pass (init and context do not). An empty `Computation` section is not a `computation-locator` finding. `init` omits the root `title` and `description` for a bundle that declares 0.2 or earlier (#468). See [Migration to a newer OKF version is a report on validate, with two safe fixes](../decisions/migration-is-a-report.md).

## Concept queries

`query/ConceptQuery.ts`'s `ConceptQuery` is the one read-only query layer
over a loaded bundle: `list` (filter by type, tag, status, verified),
`get` and `neighbors`, with `render/query.ts` shaping the results into
`QueryListEnvelope`, `QueryGetEnvelope` and `QueryNeighborsEnvelope`. The
MCP tools, `okfit query` and the interactive `okfit verify` picker
all call it, so selection and filtering rules live once -- see [One engine
query layer serves the MCP tools, the CLI and the verify
picker](../decisions/engine-concept-query-layer.md).

`sync/run.ts#runSync` is now `planSync` plus `applySyncPlan`. `planSync` computes every mode's result and collects the `PendingWrite`s (target path and rendered contents) instead of writing. `applySyncPlan` writes exactly that plan, so the CLI's interactive confirm can show a plan and then apply the same one. Each `PendingWrite` also carries `before`, the text the bundle load read from the target (`null` = the load saw no such file, so it must still be absent; a write with no baseline is read by `planSync` itself). `applySyncPlan` re-reads every target first and fails `SyncPlanStaleError` (exit `3`, nothing written) if one changed. So a file edited, or an `index.md` or `log.md` created, between the load and the apply is never overwritten (a `log.md` that appeared after the load is skipped `changed-during-read`, not `log-unparseable`). `runSync` composes the two and behaves as before. `stampPublication` (`sync --publication`) has no plan, so it takes the same baseline from the text the load read. It re-reads the Publication (confined) just before its write and fails `SyncPlanStaleError` when that differs, so an edit made since is never overwritten (#526). It takes the bundle set as `set`: a source written `<name>:<path>` is resolved with `resolveReference`, and the other bundles are loaded only when some source is written so. A concept of another bundle is stamped, a source that is not mounted keeps its entry and is answered with `state: "not-mounted"`, and the rest fail `PublicationNotFoundError` (`reference-undeclared`, `reference-missing` or `reference-not-a-concept`).

`sync/run.ts#planSync` walks git lazily now. A concept whose recorded body digest (`x-okfit-integrity.generated.body`, or a legacy `generated.body_sha256`) still matches its current body, and that log mode does not need for its date window, is never read through git at all. Only unstamped concepts, or stamped ones the log window still wants, pay the git cost. On this bundle `okfit sync --dry-run` dropped from 1.68s to 0.27s. `sync/generated.ts#syncGenerated` is digest-first: a missing `generated:` block is created from `actors.agent` rather than reported as an unfixable gap. `sync/log.ts`'s log mode appends into the newest logged day (inclusive) instead of only after it, deduping against the two mechanical spellings `sync` itself writes. See [okfit sync's log mode appends into the newest logged day and dedupes on its own spellings](../decisions/sync-log-days.md), which supersedes the strictly-after rule. `--since <YYYY-MM-DD>` widens that floor on request. A `staged` mode (`sync/run.ts`) selects only the git index, stamps `generated.at` with `now` (truncated to seconds) and `x-okfit-integrity.generated.body` with the body's digest, writes, and re-adds what it wrote so the stamp lands in the same commit. It is meant for a pre-commit hook only, never for an ordinary run; see [okfit sync --staged stamps the git index with now, the one place a wall-clock stamp is honest](../decisions/sync-staged-stamps.md). In both modes the stamp is `min(derived instant, binding.at)` when the concept's `x-okfit-integrity.verified` binds its latest human entry and covers exactly the current content (`sync/generated.ts#stampInstant`). So an edit, verify, commit sequence keeps the verification current under OKF v0.3 §5.3. The `[actors].humans` allowlist does not gate it. A concept whose body digest is unchanged is never rewritten, except for a `generated.at` more than five minutes later than the run's `now`, which `SyncOptions.now` makes sync re-stamp to now (#471). A drifted concept's stamp is clamped to `now` and is never moved back below the stamp it replaces when a verification falls between the two (the existing stamp stays, the digest is re-recorded, and the hold is reported `verified-after-now`). Sync declines a re-stamp that would make a verification count, reporting the concept in `skipped` as `verified-after-now` with the stamp and that verification's date. A clamp that would make one count is not applied: the derived stamp stands and is reported `verified-after-now` on that run (a changed concept is still written, so it may be in both `written` and `skipped`). The lint `generated-at-future` also reports it. A kept stamp more than five minutes ahead that guards no verification dated after now is re-stamped to now on the same run (#509); a hold within the tolerance is not reported. `syncGenerated` also returns `ahead` (each in-scope concept whose `generated.at`, or whose committed author date when it is drifted, is more than the tolerance past `now`). `planSync` takes it out of the generated mode result and sets the optional `SyncResult.clockBehind` (`now`, `latest`, `concepts`), which `SyncEnvelope` carries as `clock_behind`. Sync keeps a leading byte-order mark and the file's line endings when it rewrites `index.md` or `log.md`. A rewrite uses the file's first newline throughout (the rule covers LF and CRLF; a file with no LF is written LF). A file that differs from what sync would write only in its line endings is `unchanged` and keeps its bytes. Staged mode never walks history: its log mode reads the staged concepts' provenance from the index (the stamp instant; `Added` when `git show HEAD:<path>` finds nothing) and skips a `log.md` with unstaged edits as `dirty`. It takes the worktree root from `Git.repoRoot(..., { ignoreRepositoryEnv: true })`, which drops the `GIT_DIR` a linked worktree's hook exports and would otherwise make git name the bundle root (#315). A malformed `--since` is a parse-time usage error from the CLI's own argument parser.

`sync/stamp.ts#stampConcepts` is generated mode for the concepts a caller names, and the MCP server's `apply_generated_stamps` runs it. It plans with `planSync` (`SyncOptions.concepts` narrows generated mode and its git reads to those concepts) and writes each file through `applySyncPlan` on its own, so one that changed since the plan is skipped and the others are written. It also answers which verified concepts it wrote whose verification does not hold. `sync/skipText.ts#syncSkipText` holds the sentence for each skip reason, which the CLI and the MCP server share. See [The MCP server writes through one tool per kind of change](../decisions/mcp-writes-only-safe-fixes.md).

`sync/index.ts#syncIndex` keeps the root index's existing frontmatter. It passes the loaded root `IndexDocument.frontmatter` to `Derive.renderIndex`, which re-emits it verbatim, so a declared `title`, `description`, `license`, extension key or version survives a sync (see [The root index's metadata is read and kept](../decisions/root-index-metadata-is-kept.md)). `syncIndex` takes the version to add as an argument. `runSync` passes the config's `okf_version` when the config sets one, and nothing otherwise. So a root index that declares no version stays undeclared and the spec constant never moves a bundle (see [The declared OKF version gates the v0.2 fallbacks](../decisions/declared-okf-version-gates-fallbacks.md)). `init/scaffold.ts` writes the root index with `okf_version` (the config's, or the `OKF_SPEC_VERSION` constant), a `title` that is the project directory name and the fixed `BUNDLE_DESCRIPTION`.

`sync` never reads or writes a root or subdirectory `index.md`, or the root `log.md`, that is a symbolic link out of the bundle, a dangling link included. `syncIndex` and `syncLog` return it in `skipped` with the reason `symlink-escape` (`SkipReason`), in plain, dry-run and `--staged` runs, and the exit code is unchanged. A file that changed under sync's read (`ConfinementError` reason `changed`) is skipped as `changed-during-read` instead, a transient skip, never labelled an escape. A file that changed under `Bundle.load` (`read-changed`) is missing from the bundle, so `planSync` writes nothing derived from the affected directories: the changed concept id is listed in `generated.skipped`, and `log.md` in `log.skipped` (`changed-during-read`). `changedDirectories` holds back the file's directory and every one above it, and `syncIndex` lists each held directory it would have rendered in `index.skipped`. That is the root always, and any other only while `Derive.indexDirectories` still yields it. So a directory whose only concept was the changed one drops out and its `index.md` is neither listed nor written. `changedDuringLoad.ts` computes those sets. `mv` (`MoveError` `changed-during-read`), the migration fix (every selected finding refused) and the verify batch (a `changed-during-read` skip, which verify also gives a file edited after the load) use it too, rather than write something silently incomplete. `syncIndex` likewise never renders over a root or subdirectory `index.md` whose frontmatter never closes or does not parse (`frontmatter-unclosed` or `frontmatter-unparseable` on that file). It returns it in `skipped` with the reason `index-unparseable`, in every run, with the exit code unchanged (`syncLog` already does the same for `log.md` with `log-unparseable`). `confinement.ts#escapesBundle` (exported, with its bundle-free core `escapesRoot`) asks core's load diagnostics first and falls back to `escapesRoot`, where `confineReal` judges the whole path. So a link at the file or at any directory above it that leads out, or dangles, counts (a missing file resolves from its real ancestor, so it is an escape only under a link that leaves). That check decides a skip and gates a write: a write is checked before it happens, then made atomically and confined. Sync and verify write nothing through a link (#534). Every write is `writeConfined` (`sync/write.ts`), the kit's `AtomicFile.write` with `confineTo` the bundle root. It refuses a link at the file or at a directory below the root and checks again before the temp is opened and just before the rename. A link swapped in between that last check and the rename call can still redirect the rename. A refusal is an answer, not a failure, and it says what kind of link it was itself: the kit's `linkLeads` on the refusal, judged on the file's whole real path. So the file is skipped as `symlink-escape` for a link that leaves the bundle or cannot be resolved, and as `symlinked` for one whose whole real path stays inside (an alias, neither read nor written, in a dry run too). Nothing is asked a second time after a refusal. An alias that stays inside the bundle loads as a concept of its own, so `syncGenerated` skips it `symlinked` (and the file it points to is stamped as itself). `applySyncPlan` confines each planned write to the plan's bundle root and moves a write refused there from `written` into `skipped`. `verify`, `verify --revoke` and a batch refuse an alias (`VerifyConceptNotFoundError` reason `symlinked`, or a `symlinked` skip in a batch or an id list). `sync --publication` refuses one (`PublicationNotFoundError` reason `symlinked`). A link that leaves the bundle is told from an alias the same way sync tells them apart. That is the refusal's `linkLeads` after a refusal, and `linkedAt` before a write or read that has no refusal to read yet. The two agree: `linkLeadsParity.test.ts`. A link loop, and a dangling link whose text leads back to itself, are `symlink-escape` on both routes, never a failure or a hang. The same errors and skips carry `symlink-escape`, for a file the load dropped (`escapedConceptIds`) or one a link replaced after the plan. `okfit mv` writes through `writeConfined` as well (see its paragraph below); no okfit writer is unconfined. The reads are confined at the moment of reading too. Sync reads `index.md` and `log.md` through `readOptionalOrSkip` (`sync/write.ts`), which first skips a link at the file or above it and then reads with the kit's `AtomicFile.readText` with `confineTo` the bundle root and `links: "resolve"`. It resolves the target before the read and again after it, and decodes strictly. A file that is not valid UTF-8 fails with an `InvalidData` `PlatformError` naming it, and nothing is written (see [A file that is not valid UTF-8 is refused by name](../decisions/invalid-utf8-files.md)). A link out at the file or above it is skipped as `symlink-escape`, including one swapped in during the read. A path that resolved elsewhere between the two resolutions, with nothing now that leads out, is skipped as `changed-during-read` (the refusal's `changed` reason); neither file is read. Bundle loading and the MCP resources still read through core's `readConfinedBytes` and `readConfinedString`, which open the file and compare its `dev` and `ino` with `lstat` of the real path. On Linux they also require the open file's true path (`readlink` of `/proc/self/fd/<fd>`) to lie under the root, which closes the race through a directory above the file. Elsewhere it can still win, because the open and the resolution are separate steps on the path (see okfit-dev/okfit#524). The reads that edit a file (`verify`, `verify --revoke`, `sync`, `sync --publication` and `mv`) go through `readConfined` (`sync/write.ts`), the kit's `AtomicFile.readText` with `confineTo`, which refuses a link and checks again after the read. On Linux, where `/proc` is mounted, it also asks the open file where it is (`OpenFile.truePath`) and refuses one outside the root, which closes the race through a directory above the file there. Elsewhere that race can still win, as for core's reads (see [a confined read can be redirected on macOS and Windows](../limitations/confined-read-race-off-linux.md)). A hard link to a file under the root is a file under the root (OKF 0.3 section 3.2) and is read. `okfit context` uses `escapesRoot` to say whether the root `index.md` is there, and the MCP `okf://index` and `okf://concept/<id>` resources read confined, so an escaping root `index.md` is reported absent and never read. With `--index-text`, `okfit context` is a confined read too: `runContext` reads the index through core's `readConfinedPrefix`, which holds at most the first 2,000,000 bytes however large the file is and reports the whole size from the open file's `stat`. Without it, `context` only checks. `sync --staged` never stamps a concept file that is a symbolic link out of the bundle, because core does not load one, and it skips an escaping `log.md` instead of failing. `ConceptOutsideRepositoryError` still covers a concept that resolves outside the repository (see [A concept outside the repository is a typed failure](../decisions/concept-outside-repository-is-a-typed-failure.md)).

## Repository resources

`validate/repository.ts` is the one place that decides where a cited `resource` value lies. `resourceCandidates` lists the absolute paths a value may name in OKF v0.3 §6 order and classifies each as `bundle` or `repository`. A leading `/` names the bundle root; otherwise the order is the file-relative path, then the bundle root for a bare value only while `OkfVersion.legacyFallbacks` holds. A candidate outside the project root is dropped, so a value with no candidate is outside the project and the filesystem is never asked about it. `locateResource` resolves a candidate with `realPath` and requires the real path to stay inside the real project or bundle root. So a symbolic link, or a symlinked parent, that leads out is `outside` and is never statted, read or sent to git. `RunOptions.projectRoot` is required: every front end passes the resolved project root, never the bundle root. `validate/resources.ts` reports `resource-outside-project` (`info`) beside `source-resource-missing`; `validate/surfaces.ts` reports it for a glob whose literal prefix is outside the project; `validate/untracked.ts` only ever judges a located file, and not one behind a named reference. See [Repository resources are classified by where they resolve](../decisions/repository-resources.md).

## Markdown outside the bundles

`repository/files.ts` lists the files of [the repository scope](../decisions/repository-scope.md): `repositoryFiles` asks git, or
walks a project that has no repository, and answers nothing without asking when the config names no files. `repository/lint.ts` holds
the evaluator: `repositoryLinter` judges a text as a file outside the bundles, and `textLinter` can also judge it as a file of a
bundle. Both run core's `documents: "all"` checks over the text with no graph, disk or git. `repository/run.ts` (`lintRepository`)
reads the files, each confined to the project root, and `repository/fix.ts` (`fixRepository`) plans with `planFixes` and writes with
the bundles' writer.

The walk serves a project that no repository holds, also when git is not installed, and enters no excluded directory and no other repository. Globs that cannot be compiled together fail the listing. `BundleEntry.spelledRoot` and `CheckoutEntry.spelledPath` hold the disk's own spelling of a root that the config spells in another case, and every test of what a bundle holds reads them. `writeFixes` reads and writes at most eight files at once, keeps the plan's order in its report, refuses a file that is gone and starts no write after one that failed.

## Unknown status and `superseded_by` in the engine

`ConceptSummary` carries `status` as the derived status and `raw_status`,
which `rawStatusOf` fills only for an unknown status (the string as written;
a non-string is its JSON text) and leaves `null` otherwise. `ConceptFilter`
takes `statuses` of `DerivedStatus`, so `unknown` is selectable, and `current`:
draft and stable concepts only, intersected with `statuses`, so `current`
with `statuses: ["deprecated"]` lists nothing. `ConceptQuery.get` returns a
`replacement` (`Graph.replacement`) beside the concept: the first current
concept at the end of a deprecated concept's `superseded_by` chain, or `null`.
`okfit context` does not follow `superseded_by`.

`verify` refuses a concept whose status is unknown. `prepareVerify` fails with `VerifyStatusUnknownError` (exit `64`) unless the call also sets the status (`--stable` or `--draft`), because that write repairs the status; the check runs before the drift diff and the confirm prompt. `runVerifyIds` does not refuse: it skips such an id as `unknown-status` (carrying the raw `status`, checked before `not-current`) and verifies the rest, and never writes the skipped file (#507). `VerifyResult.status.from` is the raw string or `null`. See [An unknown status is not current knowledge](../decisions/unknown-status-is-not-current.md).

`move/references.ts` lists the path-valued frontmatter fields `okfit mv` rewrites from a `CORE_FIELDS` table keyed on core's `PathField`, so a new core path field is a type error here until it is handled. The fields are `resource`, `sources[].resource` (a single mapping included), `computation`, `executor.resource`, `attester.resource` and `superseded_by`. They are read at the top level of the frontmatter (there is no `attested` key). `move/run.ts` runs on a bundle that holds `.md` files that are not concepts. A file with no frontmatter or no `type` is parsed through `Bundle.parseDocument` (the parse the loader uses) and scanned like a concept body, its links and its core path fields rewritten. It appears in the plan's edits only when it changes. A file with an unclosed or unparseable frontmatter block still refuses with `MoveError` `unloaded-files`. `mv` writes a rewritten file back with the leading UTF-8 byte-order mark it had. The file is read back with `readConfined`, the confined `AtomicFile.readText`, which keeps the mark and decodes strictly, so a file that is not valid UTF-8 is refused by name. A link at the file refuses the plan with `MoveError` `symlinked`. Every write is `writeConfined`, so a link that appears later at such a file fails with `write-refused` naming the files already rewritten. `mv` re-records a concept's body digest (`rerecordBodyDigest`) only when it matched the body before the move, so the next `sync` keeps `generated.at`. A stale or absent digest and a concept on old key names are not re-recorded. Once the move is committed, the next `sync` re-stamps them, or reports a concept it cannot edit: both key spellings, an old key it cannot rename in place, or an uneditable integrity layout. `mv` also lists a concept whose `x-okfit-integrity` block has such a layout in `drifts` when its digest matched before the move. `runMove` makes the destination's directories one level at a time (`AtomicFile.makeParents`), each confined to the bundle root, before it writes a file, and checks them again before the rename. A link swapped in after the plan has nothing created through it; a link swapped in between two levels can have one empty directory made through it, and no file. One met by the check before the rename is a `MoveWriteError`, since the files are written by then. The last `fs.rename` is okfit's own and acts on both paths. It is checked on the destination side only, so a parent of the source swapped for a link after the confined write of the moved file is the same class of race. `planMove` refuses a move whose file is named by an alias (`MoveError` `aliased`, listing each), since the alias would be left dangling.

`move/across.ts` (`planAcross`) plans the other bundles of `set`, which `planMove` and `runMove` require. It loads each present one on its own (`loadEach`), finds the named references with `resolveReference` and the sibling links with `siblingTarget`. It returns `others` (the edits per writable bundle), `left` (each reference it does not change, with a `LeftReason`) and `notMounted`. A reference it cannot change never refuses the move; a file that changed while it was read does. `move/spelling.ts` is pure: `respellNamed` and `respellSibling` write the new path in the author's spelling, and `fitsAt` says whether it can stand there without changing how the file parses. `move/edits.ts` holds what both plans share: `editText` (the new text, with the digest re-recorded under the file's own config), `stillAsLoaded` and `occupied`.

Every `MoveEdit` carries `before`, the text it was computed from. Before the first write `runMove` compares every file either plan read with the disk (`stillAsLoaded`), so an edit or a link that arrived since refuses with `changed-during-read` and nothing is written. Before the first write it also looks again for a file at the destination (`occupied`). Each file is compared with its `before` once more just before its own write. The order is the other bundles, the project's own bundle, the moved file, the rename; a failure on the way is `MoveWriteError`, which names the files already written and whether to run the move again or finish the rename by hand.

## Bundle sets

The engine models a project as a set of bundles (the decisions are indexed in [the multi-bundle roadmap](../roadmaps/multi-bundle-sets.md)). `resolveProjectConfig` returns the merged config, the winning file's own `fileConfig`, the local overlay's `localConfig` and the loaded `sources` with their tier; `--no-local` is its `noLocal` input, and the overlay step is in `config/resolve.ts` with the name rule (`localConfigPath`) in `config/local.ts`. `config/set.ts#resolveBundleSet` turns that into a `BundleSet`: the project root, its own repository (`repo`, else the `origin` remote, asked through the kit's `Git`), the `BundleEntry` list, the `CheckoutEntry` list and the set's own findings. A `BundleEntry` has its name, root, per-bundle `projectRoot`, governing config, profile, `access`, `state` of `present`, `not-mounted` or `invalid`, `declaredIn`, checkout, purpose, reference roots and own findings. `config/projectBundle.ts` finds [the bundle a mounted code repository has at home](../decisions/config-authority.md) from that repository's project config. Its entry has `repositoryBundle`, and `collectSet` counts its findings apart unless the run was asked about it. `absence` says why an entry is not mounted, and `absenceOf` puts it in words. `BundleEntry.profileProse` (and `ResolvedProjectConfig.profileProse`) records which strings of the config a profile wrote and the bundle's own files did not override (type and tag descriptions, guidance, field and value descriptions, by path). So a front end cleans them as another author's text even for the project's own bundle (`mcp`'s `describe_vocabulary`, the language server's hover). The project's own strings stay as written. `config/prose.ts` builds it in `mergeWithProfile`.

`plugins/` finds, loads and composes [plugins](../glossary/plugin.md) ([the contract](../interfaces/plugin-contract.md), [why](../decisions/declared-plugins.md)):

- `resolver.ts` has `PluginResolver`, the service every config resolution asks. Its layer takes the plugins the front end ships (`builtins`), and `configServicesLayer({ builtins })` in `config/services.ts` builds it with the rest for the CLI, the MCP server and the language server. Both take `onPluginCode`, which is called before each import of a plugin or a rule module: from then on such code may have run ([the CLI](cli.md) uses it).
- `packages.ts` finds an installed package in `node_modules`, never above the repository root, and reads the manifest and entry of any copy. `pnpmStore.ts` recognizes pnpm's global virtual store, so the refusal can name the setting that turns it off.
- `pluginCache.ts` says where a downloaded package is kept and whether a copy is complete. `PluginResolver.layer` takes the directory as `cache`, and `configServicesLayer` supplies it. The resolver looks there after `node_modules`, for a plugin with a `version` only. `PluginOutcome.place` says which of the two a package came from. An install that replaces a copy moves the old one away first. When a load fails just then, `overSwaps` makes it again, at most twice.
- `install.ts` has `installPlugins`, what [`okfit plugins install`](../interfaces/cli-commands.md#okfit-plugins-install) runs. It gives one `PluginInstallRow` for each declared package, and `UnknownPluginError` for a name no config declares.
- A caller of `installPlugins` resolves the config under `withoutPluginCode` (`resolver.ts`). That resolution finds where each plugin is and imports nothing, so its result is for `installPlugins` alone.
- The caller also provides `CheckoutLockProcess`, with which the lock of a killed install on the same host is taken at once. Without it, or when another `host` wrote the lock, the next install waits until the lock is 30 seconds old.
- `download.ts` gets one package from its registry with `@effected/npm`. `install.ts` imports it only when there is something to download, so no other command loads it. The kit's reader of npm settings is given a project directory that does not exist, which keeps the project's `.npmrc` out.
- `boundedDownload.ts` stands between that client and the registry. It limits what is read and inflated (`DownloadLimits`), with `@effected/http` for the bodies. The kit's `PackageTarball` checks the hash and then wants to run `tar`. `verifiedArchive` gives it a program that runs nothing, and takes the checked bytes.
- `tar.ts` reads those bytes with Effect's tar decoder and says what a package may hold: plain files and directories of `package/` with safe names. The package is judged in memory, before anything is written to the cache.
- `moduleFile.ts` reads a module by real path, confined to the repository, and imports it through the kit's `ModuleImport.versioned` under the digest of its text. Its bounds are `MAX_MODULE_BYTES` (1 MiB), `MODULE_IMPORT_TIMEOUT` (five seconds) and `MODULE_IMPORT_LIMIT` (64 versions of one module for each process).
- After the import it reads the module again. When the text changed meanwhile, nothing the module exports is used, and that version stays refused until the process restarts.
- A failed import is tried again at the next resolution. That costs nothing of the 64 versions and runs no code twice. A version that ran out of time is waited for again for 100 ms only. Node remembers a module whose own code threw, so a new try gives the same error.
- A `LoadStop` for a module or a package that is not where it should be carries `missing`, the path a repair would show in. The resolver gives it as the source of the refusal, so a front end can watch it. `PluginSources.elsewhere` holds the other paths to watch, such as the package's place in the cache. A path outside the repository is never given.
- `load.ts` has `loadPlugin` (`@internal`), the one loader of every plugin, built-in or not. It decodes the default export and calls `checks` once. It copies, judges and freezes every field of each check, so nothing the module changes later reaches the runner. Any problem refuses the plugin whole.
- `refusedPromise.ts` says whether a value is a promise where okfit takes none, and handles its rejection, which would otherwise end the process.
- `pluginErrorText` (`moduleFile.ts`, public) is one clean line, with no absolute path, for what the code of a plugin threw.
- `loadCache.ts` keeps the outcome of a load for each module and revision, a refused definition included, but not a failed import. The resolver also keeps the last good plugin of a module, for a later text that does not load.
- `gate.ts` says whether a bundle's plugins may run (`pluginRun`, `@internal`), and how a mounted bundle's plugin is asked for (`pluginRequestFor`). A plugin such a bundle shares with the project is asked for by the project's declaration, its registry included, with the bundle's `types` and `tags`. The one answer for a whole project is `ResolvedProjectConfig.pluginsOff`.
- `compose.ts` joins the profile and the other plugins of a bundle into a `Composition`: the definitions with the plugin each is from, the codes, the checks, and every declared plugin with what became of it.
- `ruleModule.ts` loads the modules of `[markdown.custom_rules]` ([what the table means](../interfaces/okfit-config-schema.md#markdowncustom_rulesid)) with the same reads and the same import. A `RuleModule` has a `state` (`loaded`, `off`, `disallowed` or `unloadable`), and `ruleChecksOf` makes one check for each module.

An editor in restricted mode keeps every plugin off through `HostRestriction` (`config/hostRestriction.ts`).

`BundleEntry.composition` holds what the profile and the plugins of a bundle give together, and `BundleEntry.issues` the findings on the config file that declares them. Its `styles` is the book of [style rules](../glossary/style-rule.md) of those plugins. `plugins/compose.ts` makes one book for each list of plugins and keeps it, so bundles with the same plugins share it and a plugin's `style_graph` runs once. A plugin's `path` resolves from the directory of the config that declares it, not from `--root`. `describesOwnBundle` is the one test of whether a config has a bundle of its own; `BundleSet.own` is that bundle's entry and `BundleSet.config` the consumer's effective config, whose `[lint]` sets the severity of every finding of the set itself. A config with no bundle of its own has no bundle run to report its unknown keys, so `config/set.ts` puts them in `BundleSet.issues`, on the project file or, for a key only the local overlay holds, on that. The origin remote is asked only when a bundle references a repository no present checkout holds. A checkout is untrusted, under one rule: a symbolic link that physically lives inside a declared checkout may not lead outside that checkout; a symbolic link that lives anywhere else belongs to the consumer and is followed. `config/boundary.ts#resolveBoundary` is the one resolver that applies it, to every checkout directory, bundle root (whichever table or discovery named it, the own `[bundle]` included), bundle or checkout `okfit.toml` and reference root. It is the kit's `confineByRegion` with the checkouts as its regions. It words a refusal as okfit's answer: `resolved` (with the checkouts that contain the result, outermost first), `absent` or `leaves` (naming the checkout and the link). Each link on the way answers for itself, so an outer checkout's link that passes through a link leaving an inner checkout is refused for the inner one. The walk looks up the target of a link it then refuses, and never reads, lists or opens it. Checkouts are placed outermost first with a confirming pass; one whose path leaves another checkout is `invalid` (`CheckoutEntry.state`), contributes no bundles and carries one set-level finding. A bundle that leaves is `invalid` with one `bundle-config-invalid` finding naming the checkout and the link, and nothing under the link's target is read, listed or opened. One that resolves takes the narrowest access of its entry and every checkout containing it. Every discovery walk (a checkout's and the consumer's `bundle_set`) runs over a `FileSystem` that refuses a path whose parent leaves a checkout. A listed name that discovery missed is `not-mounted` when the checkout declares `bundle_set`. `placePaths` places any paths a writer that builds no set is about to touch (`okfit init`'s targets), and `escapeText` is the one finding text both quote. A checkout whose real directory is or contains the project root fails `BundleSetConfigError`. A filesystem failure on a path a checkout controls (an `lstat` inside it, its directory listing, its root config, its discovery walk, a bundle's config read) makes that bundle or checkout `invalid` with the finding instead of failing the set. In the consumer's own territory it propagates. `BundleEntry.readOnlyBy` records the checkouts whose `access = "read"` narrowed a bundle, and `config/access.ts#readOnlySource` turns it into what `BundleReadOnlyError` and `sync`'s skip note name. Front ends never hand a non-present bundle to a loader, a stat or a read.

Read-only git inside a bundle's repository runs in `@effected/git`'s untrusted mode, through `inBundleRepository` (`src/provenance/RepositoryGit.ts`), because a bundle or a referenced file can sit in a declared checkout whose own `.git/config` is not trusted. The mode is strict by default (the kit's allowlist of repository config keys). It takes the kit's pin form only inside a scope a caller granted with `asConsumerRepository`, and `config/repositoryTrust.ts#repositoryTrustFor` grants it only for a bundle the resolver placed in no declared checkout. So a read with no entry fails closed. A declared checkout's bundle and submit's replay worktree are sealed strict (`asDeclaredCheckout`). The wrapped reads are `Derivation.generatedAt` (so provenance and `GitHistory.pathLog`), `changeSince` (the verify previews), the `untracked` check's `GitFacts` reads, `committedView`, and the `repoRoot`, `stagedChanges`, `show` and `unstagedChanges` reads of `runSync --staged`. The verify previews degrade to "could not read git history" or a no-baseline row when git cannot be read, and never fail the command. A kit refusal reaches the user as `RepositoryConfigRefusedError`, its keys redacted. Each wrapped read has an integration test that arms a marker-writing `core.fsmonitor` program or reads the spawns' effective config through `GitFixture.recordSpawns`, with a control. The mode is not a sandbox: a filter in the user's own config still runs, and a config change between the discovery read and the command is a race. Writes are outside it: the restage `git add` of `sync --staged` runs under the repository's own config, so its clean filters apply. See [Git in a mounted checkout runs untrusted](../decisions/untrusted-checkout-git.md) for the two allowlists, the pin form and the reasoning. A checkout or submodule address that is a local path or `file://` URL is skipped `local-config` before anything is cloned, registered or staged: mounts are network-only. `config/choose.ts#chooseBundle` is the pure rule for the one bundle a call acts on (`name` exactly, else the project's own bundle when `preferOwn`, else the only present one). It returns a `BundleChoice` (`Chosen`, `Unknown`, `NotPresent`, `Ambiguous` or `None`) that the MCP server maps to refusals as data. `selectBundles` applies `--bundle` and fails `UnknownBundleError`; a duplicate name, a shared real directory or one bundle inside another fails `BundleSetConfigError` (both exit 64). `config/access.ts` holds `assertWritable`, `writableOf` and the `guardWrite` each writer (`sync`, `verify`, `migrate/fix.ts`, `move/run.ts`, `new/run.ts`) runs on its `entry`, failing `BundleReadOnlyError` (exit 64) before any write. `BundleEntry.ceiling` (`declared` or `unread`) says that [the bundle's own config](../decisions/bundle-access.md#a-bundles-own-ceiling) made it read-only, `readOnlyNames` is what `read_only_by` lists, and `ceilingOver` answers the same question for a directory `okfit init` is about to write. `config/ceiling.ts` holds the one walk behind them, and every writer runs `assertFilesWritable` over the files it is about to write. `config/localTracked.ts` produces `config-local-tracked`, `validate/privateNames.ts` produces `private-concept-named` ([what marks a bundle private](../decisions/private-bundles.md)), and `config/contextBundles.ts#runContextSet` lists the bundles for `context`. `config/enclosing.ts#enclosingCheckout` (with its path, access, the files read and every checkout the same project mounts read-only) finds the declared checkout a project root lies inside: it looks for a config in each directory above the root and never fails.

`validate/neededBundles.ts#neededBundles` decides what a run loads, for `runSet` and for the engine's set step alike: the bundles to validate and every present bundle that one of their declared reference roots overlaps, as written or by real path. The references of a referenced bundle are not followed. `validate/runSet.ts#runSet` (`lint` and the submit tree check) gives its set to one fresh engine as a folder (`FolderInput.given`) and validates the selected present bundles in one event, which reads each needed bundle once. It answers the folder's `setRun`, with each entry's own findings and the set-level ones. A needed bundle that cannot be read fails the run, and any other bundle is not read. `validate/references.ts#loadSet` still loads every present bundle or fails whole, for `runSetGraph` and the front ends' whole-set reads; `loadEach` beside it loads each present bundle on its own and answers per bundle, with the bundle or its load error. `validate/references.ts` holds `resolveReference` (the four outcomes, with the lexical check before any disk access and `confinedReal` after), `referenceValues` (the one enumeration of values that may be references) and `referenceFindings`, the body of the `references` check. `graph/runSet.ts#runSetGraph` builds each bundle's graph and the cross-bundle edges (`reference` and `sibling`). `render/set.ts#collectSet` flattens a set run into findings that name their bundle, the `bundles` array and the concept total. `describeBundle` is one `bundles` entry, `setEnvelope` the JSON envelope of a set run and `setLevelFindings` the findings of the set itself, all shared by the CLI and the MCP server. `render/bundleRows.ts#bundleRows` answers one row per declared bundle, present or not (the shared fields, whether it is the project's own, its purpose, description and concept count), as raw text each front end cleans. The MCP server's `list_bundles` and the language server's `okfit/bundles` both answer from it. `render/stale.ts#staleSetReport` is the stale envelope of a set run. `render/plainLine.ts` exports `plainLine` and `stripHidden`, the one sanitizer for untrusted text. The envelope builders in `render/` take the optional `bundles`, `config_sources`, `cross_edges` and `by_bundle` keys. `init/gitignore.ts#ensureLocalConfigIgnored` is `init`'s `.gitignore` step. `confinement.ts#classifyLink` words a refused link ([A refused link is classified by the file's whole real path](../decisions/refused-link-classes.md)). `referenceValues` takes the concepts to read as an optional third argument.

An unknown profile name is warned about once per resolution, however many bundles name it.

`render/bundleRows.ts#bundleRows` gives one row for each bundle of the set. The row of a present bundle that fails to load carries `error`, the reason.

### Severity layers

`config/severityLayers.ts#mergeConfig` is the one merge of a config: `DEFAULTS < profile < layers < file`, where `file` is the
project's file with its local overlay over it. `mergeWithProfile` (every bundle's config) and `okfit init` reach it through
`mergeResolvedConfig`, and `describeProfile` calls it for the profile's own share, so `okfit context` and a run cannot disagree.

A `SeverityLayer` gives default levels to the codes it lists when something in the config selects it. The built-in list has one, the writing style: it gives `style-avoid`, `style-sentence-length` and `style-paragraph-length` the levels of the [style](../interfaces/okfit-config-schema.md#bundle-style) that `[bundle] style` selects. It gives nothing when none is selected, so the merge is then `DEFAULTS < profile < file`.

A style's rules can have two levels under one code. The layer gives the code the higher one, and `checks/severity.ts#findingSeverity` keeps an `info` finding at `info` while the code has the level that the style gave it. Any other level holds for every finding of the code. The rules of a layer:

- A code's level, highest first: an override that selects the file, the project's `[lint]`, the layer, the profile's `[lint]`,
  the code's default. The layer ends up in the merged `[lint]` table, so `OkfitConfig.severityFor` needs no knowledge of it.
- The `default` of a family table in the project's `[lint]` (`[lint.markdown]`) speaks for every code of the family, so the
  layer's levels for that family are omitted.
- `levels` is given the config merged without layers: the profile or the file may select a layer, and no layer sees another's
  levels. A bundle mounted from elsewhere is judged by the layers its own config selects.
- Two layers that list one code, or a layer that sets a code outside its list (a family's `default` included), is a defect that
  names the layer.
- A layer is okfit's own. `SeverityLayers` is an internal `Context.Reference` that only a test replaces: no front end names
  it, no config key or variable reaches it, and a profile cannot add one.

## Provenance

`src/provenance/` derives who wrote a concept and when, and whether what a person verified is still what the page says. It came from `@okfit/profiles`, which is now the plugin okfit ships and the names it shares.

`GitHistory.ts` and `BodyProvenance.ts` are the git-log-walking primitives. `Derivation.ts` is the `body`/`generatedAt`/`humanActorId`/`generatedBy`/`verifier`/`staleAfter` facade; its `body` and `bodyDigest` are `Publications.bodyOf` and `Publications.bodyDigest` of [`@okfit/profiles`](profiles.md), so a generated body and a rendered source hash alike. `generatedAt` and `--staged` sync both take their root from `Git.repoRoot` with `{ ignoreRepositoryEnv: true }`, because `git rev-parse --show-toplevel` names the caller's own directory when a linked worktree's hook exports `GIT_DIR` (#315). `verifier` resolves the human and gates them on the `[actors].humans` allowlist (`HumanActorNotAllowedError`), and `Trust` reports `actor-not-allowed` as a `DriftReason`; see [A non-empty actors list is an allowlist and okfit never stores emails](../decisions/actor-allow-list.md).

`GitHistory.layer` no longer spawns git itself: it is a thin adapter over
`@effected/git` 0.12.0's `Git.log`, forwarding `paths: [path], follow:
true, firstParentDiffMerges: true` and an optional `limit` verbatim
(`packages/engine/src/provenance/GitHistory.ts:86-115`). `NotARepositoryError`
passes through unchanged; a `GitCommandError` maps onto the engine's own
`GitHistoryError`; the 30 s ceiling is now `@effected/git`'s own
`GIT_TIMEOUT` inside `Git.log`, whose synthesized `GitCommandError` detail
(`timed out after 30s`) reaches `GitHistoryError` unchanged -- this adapter
no longer imposes one of its own. An entry with an empty
`CommitLogEntry.paths` (a merge TREESAME to its first parent) is dropped,
matching the old parser's behavior
(`packages/engine/src/provenance/GitHistory.ts:99-113`).

`Derivation` never rewrites
`generated.by` on re-derivation and never substitutes `now` for an
uncommitted body -- both are the caller's decision.

### The generated-at lint

`generated-at-drift` is two checks the engine runs. The lint is two-tier: a concept carrying `x-okfit-integrity.generated.body` (or, as a
migration fallback, the 16-hex prefix of a legacy `generated.body_sha256`)
is checked by pure content comparison against `Derivation.bodyDigest` of
its current source, no git call at all; a concept without one falls back to
comparing its stamped `generated.at` against what the same git walk
`Derivation.generatedAt` would compute today. See [Every okfit digest lives
in one integrity family](../decisions/integrity-family.md).

The two tiers are also two checks the engine registers, so it reruns each by what it
reads ([A check is declared in core as data with an Effect run, and the engine reruns
it by what it read](../decisions/engine-check-contract.md)). `Provenance.bodyCheck`
(`generated-at-drift-body`, `@internal`) is tier 1: memoized, per document, reading
`Facts.Document` and needing only `Digest`, so a keystroke reruns it for the edited
document alone. `Provenance.gitCheck` (`generated-at-drift-git`, `@internal`) is
tier 2: memoized, per document, reading `Facts.Document` and declaring
`requires: ["git", "disk"]`, so it asks the engine's `GitFacts` (git answers kept per git revision; `locate` per disk
revision, so a link retargeted to the same bytes is proved again at the next full event) instead of
the raw services, runs on a full event only and keeps its last result through a keystroke. The two ids differ because they share one code,
`generated-at-drift`, which `[lint]` still keys. Every caller (`okfit validate`, `okfit
lint`, `okfit init`'s self-validate, the language server, the MCP server) runs them
through the engine, tier 1 before tier 2 within a file. Outside git tier 2 answers
nothing and reports no failure, and tier 1's findings are reported. A git failure
of another kind is a finding of `generated-at-drift` naming the check. The git
derivation reads the engine's `GitFacts`, whose revision stamp of the index file is a
heuristic (see [A check is declared in core as data with an Effect run, and the
engine reruns it by what it read](../decisions/engine-check-contract.md)), so a rewrite of
the index that keeps its mtime, size and inode is not seen until the next refresh.

`Derivation.bodyDigest(text)` computes the 16-hex digest of the
P-6-normalized body through effect's own `Digest` service
(`effect/crypto`), never `node:crypto` directly, so it carries
`Digest.Digest` in its R channel the same way `Derivation.generatedAt`
carries `Git | GitHistory`. The digest functions (`digestFull`, `digest`,
`bodyDigest`, `contentDigest`) have error channel `never`, since
core's `Digest` cannot fail with a typed error.
`Derivation.contentDigest(concept)` digests the body plus authored
frontmatter, encoded by the `Canonical` module: `@effected/jsonc`'s RFC 8785
canonical JSON (keys sorted by UTF-16 code unit, bookkeeping keys excluded),
relaxed only for a `bigint`, an `undefined` member, a non-finite number and
`toJSON`, all matching `JSON.stringify`. A value holding an unpaired
surrogate is not well-formed Unicode and is refused: `contentDigest` fails
with `ContentUnhashableError`, naming the frontmatter path (okfit#327).

The `generated-at-drift` lint anchors its diagnostic at the `generated.at` value itself (`Provenance.ts`), through [Core](core.md)'s `DiagnosticRange.forFrontmatterPath`, rather than the frontmatter block.

### Trust and drift

The `Trust` module derives a `ConceptSignal`: the spec trust tier (from
current verification events only, OKF v0.3 §5.3), `integrity` of `current`,
`drifted` or `none`, a drift reason and staleness. `Trust.evaluate` decides `unbound`,
`entry-superseded`, `actor-not-allowed`, `verified-before-change` and
`content-changed`, in that order; `Trust.signal` reports `content-unhashable`
when the digest cannot be computed, before `evaluate` runs. `verified-before-change` means the bound
entry's `at` is earlier than `generated.at`, so it is no longer a current
event; it names the editor from `generated` (`edited_by`, `edited_at`), and
`Trust.evaluate` checks it after the allowlist and before it compares
digests. `verified-drift` stays silent on it, because core's
`verified-before-change` lint is the one reporter of that defect.
`Trust.boundEntry` is public: the binding when it names the latest human
entry, ignoring the allowlist and whether the entry is current. `ConceptSignal` carries both `stale`
and a required `staleness` (`fresh`, `stale`, `unknown` or `malformed`), from one
source so the two cannot disagree; a consumer that builds a `ConceptSignal`
literal must supply it. A concept whose status is unknown is skipped by
`verified-drift`, because `okfit verify` refuses it and the lint's remedy
would be unreachable ([An unknown status is not current
knowledge](../decisions/unknown-status-is-not-current.md)). `content-unhashable` means a bound
concept's content cannot be canonicalized, so its binding cannot be checked;
its `verified-drift` finding ranges at the offending value, and `okfit
verify` refuses it (engine's `VerifyContentUnhashableError`). Its
lint, `verified-drift`, is `Trust.check`: a built-in memoized document-scope check
reading `Facts.Document` and `Facts.Actors` (never the clock, which the drift
decision does not use), registered under every profile. It fires on a drifted
concept at the configured severity (default `warn`) and does no hashing when
the level is `off`.
`Trust.evaluate` and `Trust.needsDigest` are pure and shared: the check,
the engine's summaries and the language server's already-verified check all
call them. `Trust.signal` is those pieces composed: `Trust.parts`
(tier and integrity, a pure function of the concept, the `[actors].humans` list and the digest `Trust.contentDigest`
hashes when `Trust.needsDigest` says so) and `Trust.withClock` (adds the staleness at `now`), which
the engine calls itself so a concept's signal can be a fact of its own. Machine entries neither bind nor break a binding. The engine holds this,
not core, because binding content to a verification is an okfit opinion
the spec does not make. See [A verification is bound to the content it
covered](../decisions/verification-binds-content.md) and [Verification
drift is a signal to weigh, never a gate](../decisions/drift-is-a-signal.md).

### Repository reads

`RepositoryGit.ts` is where every bundle-repository git read runs. `inBundleRepository`
wraps a read in the kit's untrusted mode, strict by default; `asConsumerRepository`
grants the pin form for a scope and `asDeclaredCheckout` seals a scope strict, both
through the `RepositoryTrust` reference. `refusedRepositoryKeys` and
`RepositoryConfigRefusedError` carry a kit refusal with its keys redacted. The engine
decides who is granted (the consumer's own repository and a checkout of `kind = "path"`): see [Git in a mounted checkout runs
untrusted](../decisions/untrusted-checkout-git.md).

## Mounts

`mounts/` makes declared checkouts present and current. `plumbing.ts` (`MountPlumbing`: `inspect`, `mount`, `update`) is the only code that runs a git command which changes a checkout; its input is plain plumbing (`MountSpec`: URL, path, kind, cone sparse selection, branch) and it knows nothing of bundles or config. Inside an existing checkout every read and write runs in the kit's untrusted mode. A skip is an outcome (`dirty`, `ahead`, `diverged`, `other-branch`, `detached`, `url-mismatch`, `not-a-repository`, `not-mounted`, `ignored-files`, `in-progress`, `local-config`, `unborn`, `no-followed-branch`, `leftover-module`) and never an error. A remote that refuses access is `unavailable` on the success channel (see [Git in a mounted checkout runs untrusted](../decisions/untrusted-checkout-git.md)). `run.ts` (`inspectCheckouts`, `mountCheckouts`, `updateCheckouts`) maps a `BundleSet`'s checkouts onto it: an `invalid` checkout gets no call, a `kind = "path"` one is inspected only, a submodule must lie in the project's working tree, and one checkout's git failure is its report's `error`. `declare.ts` (`declareCheckout`) is `okfit bundles add`'s edit: validation over the set it would make, a splice that keeps every other byte (the kit's `TomlFormat.insertTableToString`), and a confined atomic write through the kit's `AtomicFile.update` under one lock file per project (`<project config>.okfit-lock`). A config table key named `constructor`, `prototype` or `__proto__` is an ordinary own key: the kit's merge keeps it, and the engine reads name-keyed tables by own property only. `render/bundles.ts` holds `BundlesEnvelope`. See [managed checkouts](../decisions/managed-checkouts.md) and [mount pins](../decisions/mount-pins.md).

`submit/` carries a checkout's knowledge edits to its repository by the flow the repository's `[contribute]` declares:

- `rules.ts` and `policy.ts` read and decide the policy.
- `edits.ts` and `verifyTree.ts` replay the edits and validate the tree.
- `inflight.ts` records the one change in flight.
- `signing.ts` and `publish.ts` commit and push.
- `github.ts` talks to GitHub.
- `followed.ts` names the branch a checkout follows.
- `context.ts` reports each writable checkout's rules for `okfit context`.
- `index.ts` is the module's export surface.
- `run.ts` (`submitCheckouts`) maps a set's checkouts onto it.

Checkout reads and `verifyTree.ts`'s validation of the edited tree run strict (sealed as a declared checkout). `inflight.ts` holds the version 2 record, `lock.ts` the per-checkout lock settle and submit share (the kit's `AtomicFile.withLock`), and `markers.ts` the read of a conflicted path against its baseline. `settleStep.ts` holds the foreground settle a submit runs first, `update.ts` the update of a `needs-resolution` entry's pull request and `leftoverTrees.ts` the removal of worktrees and a side branch a killed run left.

`whole.ts` tells which files lack a part of what a pull request changes, and `blobs.ts` holds the tree reads and three-way merges by blob id under it. `writeBack.ts` writes files into the checkout after it has checked that each is still what was read.

`settle/` follows each in-flight pull request until it lands:

- `run.ts` (`settleCheckouts`) preflights each writable checkout, takes its lock and reports one outcome per entry.
- `entry.ts` is the state table, the marks and the caps.
- `rebuild.ts` rebuilds an entry's change on the fetched base and makes the one lease push.
- `change.ts` vets a record entry and reads its change as a patch.
- `trust.ts` answers from the checkout which recorded commits it holds and which okfit made, and finds a commit okfit made but never recorded.
- `checkout.ts` builds a checkout's new state to the side, backs up carried edits under the git directory's `okfit-settle/` and switches once.
- `moves.ts` makes Land, Withdraw, Resolve and `--drop` over it and gates on an unfinished move.
- `ledger.ts` holds the record's writes (a `--check` run keeps them in memory).
- `outcome.ts` has the outcome and report types and the fixed reasons.
- `unsettled.ts` reads the same records for the `checkout-unsettled` finding and changes nothing.

An engine that resolves a folder asks `unsettled.ts` once per resolution and keeps the answer in `BundleSet.unsettled`: the findings, and the paths of the records it looked for. For a set the caller resolved, the set step asks. The findings stay out of `set.issues`, because `sync`, `stale` and the listings print and count those. A submit's own validation of the edited tree leaves the finding out, so it never blocks a submit.

The CLI, the hooks and the monitor print only those fixed reasons and validated values. The reasoning is in [`okfit bundles settle` follows each submitted pull request](../decisions/bundles-settle-flow.md). The outcomes and exit codes are in `okf/interfaces/cli-commands.md`; the reasoning is in [`okfit bundles submit` carries a checkout's edits to its knowledge repository](../decisions/bundles-submit-flow.md).

`carried.ts` keeps the working edits as a commit under a private ref while a move is made, `putBack.ts` puts back the edits a stopped move had set aside, and `restore.ts` is `--restore`.

## Editor seams

`overlay/layer.ts` shadows the ambient `FileSystem` with open editor buffers (`OverlayDocuments`, absolute path to text and version), falling through to disk for everything else. It lists overlay-only files in their parent directory (through both `readDirectory` and Effect 4.1's `readDirectoryEntries`, which reports them as `"File"`) so an unsaved new concept is walked. It also serves an open document's text through a read-only `open` and a `realPath` (its real parent directory plus its name), and answers a not-found `stat`/`lstat` of that real path, so a confined read sees the buffer. An overlay-only document, which has no inode, reports an `ino` derived from its path so the identity compare holds. An open document reads as its file on disk would: `readFileString` and a decoded `open` drop one leading BOM, and `readFile` keeps the raw bytes, so a BOM buffer decodes as a concept (#532). It answers `lstat` as well as `stat` for them: `@effected/walker` `lstat`s every entry it descends into, and drops one whose `lstat` is not found. `overlay/documents.ts#provideDocuments` shadows the ambient filesystem with documents for the one program it wraps; `openDocuments` (`engine/run.ts`) hands the same documents to an engine as open buffers. Both make the one set of checks (`checkDocuments`: each path's lexical rules, duplicates, the parent directory existing). So the CLI's `validate --document` and the MCP `validate_bundle` `documents` input fail on a bad path with the same `DocumentPathError` (exit `64`, which owns the path rules) before anything runs. The engine holds each bundle root's overlay, last bundle, graph and per-file diagnostics. A front end sends `DocumentOpened`, `DocumentChanged` and `DocumentClosed` as events on the edit lane, and a `dispatch` whose `validate` names a root reruns `validate/run.ts#run` under the overlay. The root's `Validated` outcome carries only the files whose diagnostics changed (including files not open), as `changed`, and every file's current set, as `current`, so a publisher can resend a URI's whole set when two keys share it. `tier: "edit"` skips the git tier. Debounce is the caller's: the language server schedules, and the step queue serializes overlapping events. The engine's `migrationTarget` option (`"0.3"` is the version the OKF 0.3 report targets) adds the `migrate` findings (`migrationFindings`) to each validation only while the bundle it just loaded reads as older than the target. That is recomputed every time, so declaring the version in the root `index.md` buffer clears them and removing it brings them back. With no target, or for a current bundle, the non-concept Markdown is not read. `planMigration` plans the safe fixes over the open buffers (`None` without a target or an older reading) and writes nothing. It loads its bundle afresh through the overlay under the engine's step queue. So the bundle and the sources it reads come from the same moment and a link typed since the last validation still holds the version fix. A range-less finding is anchored on the concept's frontmatter block (`session/range.ts#withFallbackRange`), which now calls the public `session/concept.ts#conceptFor(bundle, absolutePath)` helper to resolve the concept a fallback range belongs to. `validate/resources.ts`'s `source-resource-missing` finding anchors at the offending `resource` / `sources[i].resource` value itself, through [Core](core.md)'s `DiagnosticRange.forFrontmatterPath`, rather than the frontmatter block. The engine's own four lints are the checks in `checks/engineChecks.ts` (`ENGINE_CHECKS`, memoized and per document, each body the lint's own function so the two cannot drift). `resources` (`validate/resources.ts#resourceFindings`: `source-resource-missing`, `resource-outside-project`) and `surfaces` (`validate/surfaces.ts#surfaceFindings`: `surface-unmatched`, a Surface's glob `resource` matching nothing, warned and ranged at the `resource` value; a literal `resource` stays `source-resource-missing`'s) require `disk`. `untracked` (`validate/untracked.ts#untrackedFindings`) requires `git` and `disk`: it raises `resource-ignored` and `resource-untracked` for literal resources that exist but that git ignores or does not track (batched per repository through `GitFacts`, submodules resolved against their own index). It never runs on an `edit` event and an engine built with `disabledChecks` holding `untracked` (the language server's) does not run it at all. It judges the literal resources of this project and the files its named references reach under a root in the consumer's own repository and in no declared checkout (`ReferenceRoot.own`). A file behind a reference whose root lies in a declared checkout is skipped without asking git. It reads `EngineFacts.CitedReferences`, the declared roots of the names its own document cites (a family keyed by root and cited names, so a moved reference moves it for the documents that cite it and no other); see [the check contract](../decisions/engine-check-contract.md). `references` (`validate/references.ts#referenceFindings`) requires `disk` and reads the set step's reference context for the bundle. In a bundle that declares no references it judges only a Publication's `<name>:<path>` render sources (`undeclaredRenders`), which are `reference-undeclared`; it reads the declared names from `EngineFacts.DeclaredReferences`, so a run given no context does not report a name the config declares. The software-project profile adds `publications` through its loaded profile's `checks`. The `surfaces` walk is breadth-first and depth-bounded to what the glob can match (unbounded only under `**`); it skips `node_modules` and dot-directories unless the pattern names them (including through braces, classes and extglobs) and never descends into symlinked directories. `external/ExternalReferences.ts` ships only `layerNoop` until the HTTP layer lands.

## Frontmatter edits

`edits/FrontmatterEdits.ts`'s `FrontmatterEdits` is a `Context`-free public facade over `verify/locate.ts` and `verify/splice.ts`: `.status(source, status)`, `.verified(source, entry)` and `.verifiedWithStatus(source, entry, status)` each return `MarkdownEdit`s at whole-file offsets into `source` as passed, BOM included. So a caller can apply them with `MarkdownEdit.applyAll` or map them to editor ranges without adjustment. `.verified` reuses the exact `locate`/`splice`/ `documentNewline` calls `okfit verify`'s `prepareVerify` makes, so its output matches `okfit verify`'s splice byte for byte; `.status` applies the same newline rule over `locateTopLevelScalar`/`spliceTopLevelScalar` instead. `.verifiedWithStatus` is the combined write behind `okfit verify --stable`: it appends the entry and sets `status`, making no status edit when the scalar already equals it, and shares `verify/splice.ts`'s internal `orderVerifyEdits` (status first on an equal-offset merge) with `prepareVerify`. It always locates `status`, so an unsupported `status` shape fails even when the value already matches, unlike the CLI, which reads the parsed status. A shape neither locator recognizes fails closed with `UnsupportedFrontmatterError`, never a partial write. `@okfit/lsp`'s code actions and commands are the first caller besides `okfit verify` itself -- see [Frontmatter splices are a shared engine surface for the CLI's verify and the language server's actions](../decisions/frontmatter-edits.md), which supersedes the CLI-private splice decision.

## The fact graph

The engine's dependency graph of sources and memoized facts is the kit package `@effected/facts`, not code in this package. It has early cutoff, families keyed by a string, source families, a revision for every node, a run log and a snapshot of the live graph as an Effect `Graph`. Source families are keyed sources, each made on first use and released with `remove`; `peek` answers an `Option` of a member and makes none. A source's revision moves with each write that changes it. A fact's moves only when a compute's result is not equal to the one before it under the fact's equality, so a recompute that gives an equal value leaves it. That is what lets a check record the revisions it read. Every move takes the next number of one counter for the whole graph, so a number is never repeated, not even by a member that was released and built afresh. The package is a contract over Effect's unstable `effect/reactivity`, internal here: `src/index.ts` exports nothing from it, and [the engine](#the-engine) below is its one user. Computes are synchronous, failures come back as `Result` values, and no file in the workspace imports `effect/reactivity`. See [The fact graph is the kit's @effected/facts, a contract over effect/reactivity](../decisions/fact-graph-on-effect-reactivity.md) for the fixed settings, the rules okfit adds and the known edges.

The package makes its registry with no idle time-to-live and sets no timer or
finalization registry, and nothing under `src/engine/` sets one. A dropped engine
is therefore collectable.

## The engine

`src/engine/` (`Engine.ts`, `events.ts`, `run.ts`, `bundleStep.ts`, `reportFacts.ts`, `setStep.ts`,
`documents.ts`, `boundedReads.ts`, `configFiles.ts`, `folders.ts`, `resolveFolder.ts`, `render.ts`,
`failureSite.ts`, `same.ts`) is an in-memory service over the fact graph. It takes events, applies
their changes to the graph, runs validation steps and the checks they owe, and
answers queries from committed state. Every step runs outside the graph, and its
result goes in as a source.

The package barrel exports the engine's public surface and nothing else from `src/engine/`:

- `makeEngine`, the `Engine` interface, `EngineOptions` and `EngineFolderServices` and `EngineServices` (the services `run` and `runSet` need).
- The event and state types: `EngineEvent`, `EngineChange`, `EngineOutcome`, `BundleOutcome`, `FolderInput`, `FolderState`, `FailureSite`, `FailurePhase`, `FolderError`, `EngineBundle`, `SourceState`, `Rejection`, with `ConfigRole` and `ConfigLocation` which `Rejection` names.
- The run recipe `resolveFolderSet`, `openDocuments` and `runEntries` (`run.ts`), with `describeFolderError` (`failureSite.ts`), the text of a failed folder's error.

The public `Engine` has no `snapshot` and its `dispatch` answers an `EngineOutcome` without `recomputed`, so no type from the fact graph reaches a front end. The internal `EngineShape` extends `Engine` with `snapshot` and a `dispatch` that answers the `EventOutcome` with `recomputed`, for the engine's own tests; `makeGivenEngine`, `makeEngineWith`, `EngineShape` and `EventOutcome` stay off the barrel. The engine's own tests may also pass both constructors a last argument that replaces the built-in checks. The same rule holds for the whole package barrel (`src/index.ts`): a name is exported when another package imports it or a public signature names it (API Extractor reports the second as `ae-forgotten-export`), and every export is `@public` except `Now`. A file's headline exports may therefore be internal to the package. Three front-end paths use the public surface: `okfit validate`, the MCP server's `validate_bundle` and the language server, which builds one engine per window (`packages/lsp/src/session/window.ts`). The other CLI commands and the other MCP tools and resources still resolve a set and call `runSet` or a loader; the resources stay off the engine until an engine outlives a call.

`resolveFolderSet(engine, folder, { now, tier })` adds or re-resolves one folder in an event that validates nothing, on the given tier, and answers its `resolved` config, its `set` and the event's `outcome`. A `Failed` folder fails with the folder's own error, and `engine.folder` holds the state with its `site`. The tier matters: on the `full` tier that event publishes the set's own findings (`config-local-tracked`, `private-concept-named`). `openDocuments(engine, root, documents, { now })` checks the documents as `provideDocuments` does, then opens them in one event (a `DocumentOpened` change per document, `validate: "none"`, tier `edit`, no span); an empty list checks and dispatches nothing, and a bad path fails before any event. The documents shadow the files on disk for every run that follows on the engine. `runEntries(engine, folder, entries, { now, tier, target? })` validates the `present` entries in one event with no changes, fails with the first bundle's `RevalidateError` as `runSet` does (a `Refused` bundle is not a failure), and reads the folder's run for all of `entries`. Its `folder` must resolve to the same absolute path as the `FolderInput.folder` given to `resolveFolderSet`. The CLI and the MCP server both call the pair, with `selectBundles` between them and `openDocuments` between the selection and the run when a call carries documents.

`makeEngine(options)` is the public constructor. Folders are the one way bundles reach it: it takes `FolderAdded`, `FolderRemoved`, `ConfigChanged` and `ConfigRemoved`. It needs `EngineFolderServices` and a `Scope`. `EngineFolderServices` is `GitHistory` plus `ConfigServices`: `FileSystem`, `Path`, `Digest`, `AppDirs`, `Xdg`, `Git` and `PluginResolver`. It captures them once, when it is built, without the `Tracer.ParentSpan` and `References.CurrentStackFrame` of the fiber that builds it. A step's spans sit under the `Engine.dispatch` that asked for the step, not under the tool call or command the engine was built in, and a step's failure names the call that dispatched it.

A folder can also be given with its set already resolved: the internal `FolderInput.given` holds the `BundleSet`, optionally the reference context of a bundle, and whether the bundles are read under the caller's own git trust. The engine then reads no config for that folder, no config change concerns it, and `folder` and `EngineOutcome.folders` leave it out, because the caller already has what they would answer. `runSet` gives the set its caller resolved, so a run resolves its set once, and `run` gives a set of one bundle.

`makeGivenEngine(options)` is the internal constructor behind both. It takes only given folders, so it needs the same services without `AppDirs`, `Xdg` and `PluginResolver`, and a folder it would have to resolve is a defect. The scope that builds an engine disposes its graph when it closes. `EngineOptions` has four fields. `disabledChecks` is a set of check ids that are `disabled-by-front-end` for this engine (not run, reporting nothing; the language server passes `untracked`, `config-local-tracked` and `private-concept-named`, the three that ask git). `migrationTarget` is the target of every bundle. `configReadLimit` and `onLateReadEnd` are described below. `Engine.checkStatus(root)` answers the engine's check list with each check's status and, for one with a stored result, the age and reason of its last run.

`onLateReadEnd` is called once for each read that outlasted `configReadLimit`, when that read has ended. `configReadLimit` is how long one event waits, in all, for the files its folders' resolutions read. A folder that was not read by then is on the outcome's `stalled`: it keeps its state, or is `Failed` when it had none, and the event goes on without it. `overran` names those whose read ran over during this event rather than an earlier one. Two folders are read at once under a limit, so one that does not answer leaves the others time, and the looks at changed config files get half of it. The late read (`boundedReads.ts`) is left to end by itself and its answer is dropped. While it is under way each later event answers `stalled` for the folder at once and starts no second read, and folders that share the project file share one read of it. At most three reads are under way at once, because each blocked one holds a thread of the process's I/O pool of four; at three, every folder an event asks for is `stalled` at once. `onLateReadEnd` is called when a late read has ended, so a caller can ask for the folders again. The wait can be interrupted even inside an uninterruptible fiber, with nothing applied, and closing the engine waits for no read. `present(paths)` says which paths are on disk within the same limit and count. Only the language server sets the limit; without it an event reads its folders one by one and waits as long as they take.

An `EngineEvent` holds the changes, a `now` the caller read once (the engine never reads a clock) and the tier. Optionally it holds which bundles to validate (`touched` by default, `none`, or a list of roots), a migration `target` and `refresh` (a refresh request, see [Checks and documents](#checks-and-documents)). The document changes are `DocumentOpened`, `DocumentChanged` and `DocumentClosed`. The tier is `full` or `edit` and says how much a validation runs. It is not the edit lane below, which is the queue an event takes. A `FolderInput` registers a folder with three fields: `folder` (the engine's key, an absolute path), `resolve` (what `resolveProjectConfig` takes: `pathArg`, `explicitConfigPath`, `cwd` and optional `noLocal`) and `discoveryCwd` (`provideConfig`'s). `projectFolder` builds the `FolderInput` of a directory.

### Two lanes

An event that validates nothing and holds only document changes (or none) takes
the edit lane. Every other event takes the step queue, one at a time in arrival
order. Both lanes take a second lock, the apply turn, only while the event
applies its changes and commits them to the graph in one batch. A step-queue
event takes the apply turn after the queue and releases it before any
validation step runs, so an edit never waits on a running validation. A step
reads each file when it reaches it, so the next step sees an edit that landed
in between.

The folder changes of an event are applied after its document changes, in the same synchronous turn as the commit, so a query never sees a folder that no commit produced.

An interrupted `dispatch` may have applied none or all of its changes and
validated any prefix of its roots. The changes are applied in one turn that
cannot be interrupted, and the event's sequence number is taken inside it, so
the numbers stay consecutive. A folder or config change that is still being
resolved when the interruption comes is lost, not half applied: the resolution
records nothing until that turn. A front end therefore sends its changes from a
fiber it never interrupts (`validate: "none"`, as the language server's window
engine does) and
interrupts only events that validate.

An event on the step queue opens an `Engine.dispatch` span, with `Engine.bundleStep`
under it for each bundle it validates and a `Check.run` beside that for each check run
the event owes. In the language server each revalidation
and each folder resolution is such an event. A revalidation is a root span; a folder
resolution that a message causes (a `didOpen`, an `okfit/concepts` request) sits under
that message's span. A buffer edit (`open`, `change` or
`close`) opens no span. The span names and attribute keys are in [Telemetry export at the three
entry points](../interfaces/telemetry.md).

### The outcome of an event

`dispatch` answers an `EngineOutcome`. The engine's own tests read an `EventOutcome`, which adds `recomputed` and `checkRuns`, the check runs the event made: the check's id, the root, the file of a document-scope run, and whether and why a refresh owed it.

| Field | Holds |
| --- | --- |
| `sequence` | 1 for the first event whose changes the engine applied, then 2, 3 and so on, in the order the changes landed. |
| `bundles` | One `BundleOutcome` per bundle validated, keyed by root. |
| `accepted`, `rejected`, `decoded` | The config paths this event recorded a value for, recorded a rejection for, and decoded. `accepted` and `rejected` are net of the record: a file the event read and that no folder holds after it is not listed. `decoded` is gross: every file the event decoded, including one it did not record. A resolution that fails with a read error lists none of its decodes. |
| `folders` | The folders this event resolved to a new state, by key. A folder that kept its state is absent. |
| `recomputed` | Every fact the event's commits recomputed, and the ones its own steps computed when they were read, in order. A fact a query computed between events is not the event's. |

A `Validated` outcome carries `changed` (only the files whose diagnostics
differ from the bundle's last validation, keyed by bundle-relative posix path,
`""` for bundle-level), `current` (every file's diagnostics) and `bundle` (the
loaded bundle). A `Failed` outcome carries the `error`, a `Refused` one the
`finding`.

### The commit rule

A config file is accepted whole or rejected whole (`configFiles.ts`). For one
file:

1. A file that is not there is a removal (rule 5).
2. Text identical to the text on record, accepted or rejected, decodes
   nothing and answers what is on record.
3. Text that decodes is recorded with its value, moves the revision and clears
   any rejection.
4. Text that fails to parse or decode records only the rejection. The last good
   value and the revision stay.
5. A removal clears the value, the text and the rejection.

A bundle or checkout file that is rejected with no last good value answers the
failed read, so the set resolver makes that bundle `invalid`. A project file
with no last good value fails its folder instead, and so does a local file in a
folder that has no set in force. A file that changes while it
is decoded records nothing. A rejection carries its text, its message and, for
a TOML syntax error, the parser's offset and length. Rejected project and local files render as
`config-invalid` errors, a rejected bundle file as `bundle-config-invalid` at
the most severe level the folders that hold it configure (`off` is the lowest, and shows nothing).

Rule 2 has one exception. A bundle file whose text decoded but whose set cannot
exist is rejected and marked, and the next resolution that reaches it decodes
its text again (the set may be able to exist now). A file rejected for its own
parse or decode failure is never judged again while its text stays.

### Folders

A project folder resolves to its bundle set from the last good values of its config files. A resolution reads the disk, never the overlay, under the step queue and returns a plan that holds no effect. It stages the config files it reads and records none of them: every accept, rejection, removal and `decoded` it came to is an action in the plan, applied in the apply turn with the folder commit. A resolution that is interrupted therefore leaves the record, and the lists of the next event, as they were. One that fails with a read error still records the rejections of the consumer's own files (project and local) it had already judged, including the set rejections of a first attempt whose retry then hit the read error. It drops every bundle file it staged. A config file that has vanished, on a `ConfigChanged` that finds the file gone or on any `ConfigRemoved`, is a removal action in the plan like the rest. The resolution only reads the record as if the file were not on it, so an interrupted `ConfigRemoved` leaves the record, the folder's state and the graph's config source as they were. A resolution equal to the state in force keeps that state and changes nothing, and so does one that fails again with the same kind of error, the same message and the same site. Every query answers from the last commit, never from a resolution under way.

Every `Failed` folder says where its error points, as `site` (`FailureSite`), so a
front end never looks inside the error for a path:

- `phase` is the step that failed. `project-config` finds and reads the project's
  config file; `local-config` reads the local override and decodes the two files
  merged; `bundle-set` builds the set the config describes.
- `path` is the absolute path the error names, when it names one: the file of a
  config error, or what a platform error's call was made on. A
  `BundleSetConfigError` (the set the config describes cannot exist) names none and
  points at the project config file the folder found. In the `bundle-set` phase a
  platform error's path can be a directory, or a file of a bundle outside the folder.
- `projectConfig` is the config file discovery had answered with when the folder failed,
  if any. A front end that shows failures on files puts a `bundle-set` one there.
- `range` is the parser's position over the text the resolution read, for a TOML
  syntax error only.

The phase is the step, not the owner of the file: a project file that decodes
alone and fails once the local override is merged fails in `local-config` with the
project file as its path. A declared checkout, or a bundle in one, that cannot be
read is no folder failure: it is `invalid`, with its own finding, and the folder
resolves. So is a bundle in no declared checkout whose directory or config cannot be
read; only a path to it that cannot be looked at fails the folder in `bundle-set`. What does fail in `bundle-set`
can still quote a checkout's files, so its text is untrusted, while the text of the
other two phases is the project's own.
`describeFolderError(error, phase)` leads a read that failed with its phase; the
errors whose message already names the file or the declaration read as they are.
The site holds no text of a config file. The phase, the paths and the range are
part of what makes a failure the same one, so a syntax error that moves inside the
file is a new failure.

The folders of one event stage their config files against the record as it stood before the event, and the commit judges their actions as a whole. A text one folder's set takes and another folder's set cannot use is rejected against the value on record before the event, whichever folder came first. So the second folder keeps its set and its next resolution still falls back to that value. A text several folders reject is rejected once, with the first message. The folder that took the text keeps the set it made, and its next resolution judges the file again.

A file is accepted only if the set it makes can exist, and that covers every config file the set reads: the project and local files, a checkout's root config and a bundle's own. A set that cannot exist rejects the consumer's own files whose text is new, and the folder resolves again from the last good values. A bundle file whose text was new answers that retry with its last good value and is rejected only if the retry reaches it; one the retry does not reach is dropped and leaves no record. A failure that is not a rejection, such as a filesystem or read error or a missing config path, leaves a folder that had resolved as it was. A set that cannot exist with no new own text to reject, or a project file with no last good value, makes the folder `Failed`, and so does a second attempt that still fails with a set error. A folder with no set in force (none yet, or `Failed`) has nothing to fall back to for either own file. A local file with no last good value that does not decode fails the folder with its own `ConfigMalformedError`. One whose text makes a set that cannot exist fails it with the set's `BundleSetConfigError`, with no retry without the file. A folder that is already resolved keeps its set and rejects the file, which then counts as absent; the rejection is still the file's diagnostic (`diagnosticsFor`).

Accepted costs. When an own file and a checkout file are both new and only one is at fault, both are rejected and the folder runs on the last good values of both until the set can exist. When a new own text hides a checkout in the first attempt while that checkout's new file is at fault in the retry, the folder is `Failed` where a third attempt could have kept the last good set. The files first read in the retry are neither recorded nor rejected. A folder seen for the first time fails as it did before the rule.

The roots a folder reaches become bundles with inputs taken, whole, from the `present` entry of one folder, which `decidingView` (`config/deciding.ts`) picks. That is the first in which a plugin the bundle declares did not load, whatever kept it out, else the first whose own bundle the root is, else the first. A view without a plugin comes first so that no folder that runs it undoes the refusal of another. Folders are read by `FolderInput.order`, then in the order they were added. A root no folder reaches any more loses its inputs and its result, and the engine releases its sources and the facts derived from them. A removed folder's sources, and those of a config file that leaves the record, are released too; every open buffer stays.

### Validation

`bundleStep.ts` validates one bundle over the overlay filesystem, on the bundle the engine's documents give it (`readBundle`, see [Checks and documents](#checks-and-documents)) rather than a `Bundle.load` of its own. It reads the bundle fact, and computes the run's migration report (it reads a file, so it is a source the step commits and not a fact) and the trust signals. It assembles the `RunResult` from the bundle fact, `Validate.conformance` and the report facts of `reportFacts.ts` (`legacyKeys`, `signals`, `migration`). A plugin's findings are the checks' and `Engine.withChecks` splits them into `RunResult.profileDiagnostics`. A concept's trust signal is a fact of its own (`signal[root\0file]`), so an edit recomputes the edited concept's signal alone. The one effect in it, the content digest of a bound verification (`Digest`), is hashed outside the graph for a concept whose parse changed and committed as a source (`signalInput[root\0file]`) the fact reads. `signals` is assembled from the members and the staleness at `now`, which no fact may read. The lint findings are the checks' (`Engine.withChecks` puts the runner's diagnostics in `report.lint`), and no lint runs outside a check. The `edit` tier owes no check that requires `git` (the `generated-at-drift-git` and `untracked` checks), so a keystroke asks git nothing; the comparison of the recorded body digest is the memoized `generated-at-drift-body` check and still runs, so `generated-at-drift` is still reported. The `full` tier runs everything not disabled. `validate/run.ts#run` and `validate/runSet.ts#runSet` are one batch on a fresh engine at a `tier` (`RunOptions.tier`, default `full`), giving it a folder that holds the bundle alone (`given.ts`) and dispatching one event; `okfit validate --skip-provenance`, `okfit lint --skip-provenance` and the submit tree check pass `edit`. The step adds the session-style migration findings when the bundle's `migrationTarget` is set and the bundle reads as older. The `Validate.run` span is opened by the step and ended by the engine after the checks ran, so it may end after `Engine.bundleStep` does. It carries the count of the diagnostics the bundle reports, check findings and the entry's own (which `setRun` appends to the report) included. The engine owns the span from the instant the step opens it (`ValidateSpan`) and ends it exactly once. It ends as a success when the step and its checks came to a result, and as a failure when the bundle failed or its checkout was refused (the failure is the error that stopped it). It ends as the defect or the interruption when the event leaves that way, wherever the interruption lands. The end reads the clock first, then claims the span, sets the count and ends it in one synchronous step, which an interruption cannot split.

A bundle runs from its folder entry's inputs, with the loaded
bundle and reference context the set step prepared; a context its folder was given with
(`GivenFolder.contexts`) is used as it is, and nothing is loaded for it. The set step (`setStep.ts`)
runs once per folder per event, for a folder the event resolved or that holds a
bundle the event validates. It publishes the folder's own findings (the set's
issues, the `checkout-unsettled` findings and, on the `full` tier, the two findings that ask git, `config-local-tracked` and
`private-concept-named`, less those in `disabledChecks`: `gitFindingsOf`). When a bundle to validate declares a reference and needs a
context, it loads once the bundles to validate and those the references of the ones that need a context
point into (`neededBundles`), and no other bundle of the set. Then:

- On the `full` tier, when any bundle to validate declares a reference,
  every one of them takes a freshly built reference context. When none
  declares one there is no load and no context.
- On the `edit` tier a bundle's last context is reused under the entry's current declarations while it holds every bundle they need. It is built again when a config change makes it name a bundle it does not hold. When a bundle that declares a reference has no context, or one that no longer covers it, there is one load, and every bundle to validate without a context takes one for that event. One whose context still serves keeps it. Only a bundle that declares a reference stores the context it took, so one that declares none loads afresh when it later gains a reference. A context holds the bundles its own bundle needs, whatever else the event validates, and a kept one's snapshot of them stays as old as the load it was built from.

The event that adds a folder runs the set step too, on its own tier, even when
it validates nothing: it publishes the folder's own findings, and the
tracked-local-config check is among them only on the `full` tier. A front end
adds a folder on the run's tier (the CLI and `validate_bundle` do), so those
findings are the ones a `full` run reports.

A load that fails fails the bundles to validate with it. On the `full`
tier that is every one of them. On the `edit` tier it is only those that needed
the load; one with a context carries on.

A checkout whose own git config names a refused key is a finding, not a
failure (one of `kind = "path"` is read as the consumer's own repository, so few keys are): the outcome is `Refused`, and `setRun` appends the finding to the
entry's issues. A refusal in the consumer's own repository, or for a bundle
`run` validates by itself, is a failure. A refusal clears the bundle's result, so `bundle`,
`graph`, `signals` and `result` answer `None`, `bundleDiagnostics` and
`diagnosticsFor` answer nothing for it, and its next validation reports every
file as changed. The language server publishes the finding on the bundle's root `index.md`.

### Checks and documents

`documents.ts` holds each bundle's documents in the graph. The walk (every walked file, Markdown or not, and the walk's own findings: `walk-unreadable`, `symlink-escape`) is the source `walk[root]`. Each Markdown file's text, or the finding of a refused read (`read-changed`, `symlink-escape`), is a member of the `text` source family, keyed by the root and the file. A parse is one fact per file (`parsed`, `Bundle.parseFile`) that also reads `rootFallback[root]`, the root index's declared reading, so an `okf_version` edited in a buffer re-reads every concept's computation as a fresh `Bundle.load` would. The bundle a step validates is the `bundle[root]` fact, `Bundle.assemble` over the walk and the parses, and `linkTargets[root]` is `Graph.linkTargets` over it, equal under `LinkTargets.equals` when no link could resolve or anchor differently. Three more facts project the bundle for the bundle-scope checks. They are `layout[root]` (the files, the directories that owe an index and the index paths read, from `Derive.layout`), `walkFindings[root]` (the walk's findings, then each refused read's) and `declaredVersion[root]` (the root index's declared version). A fourth, `supersededBy[root\0file]` (`Facts.SupersededByTarget`, `Graph.supersededBy`), is one deprecated document's own `superseded_by` resolved against `linkTargets[root]`, so `superseded-by-unresolved` reruns when that resolution moves and not for a heading edit or an unrelated file; it is released before the parse it reads. A fifth, `conceptPaths[root]`, is which files are concepts, equal as a set. The runner and the levels of one file (`fileFacts.ts`) read it for an override that selects by `kinds`, so a bundle whose config has none never builds it. Two more are made from a concept's parse, on first read, and released before it. `outline[root\0file]` (`Facts.Outline`) is its `MarkdownOutline`, with ranges and counts. It is equal only to itself, so every edit that reparses the document reruns its readers for that document and a range is never stale. `outlineShape[root\0file]` (`Facts.OutlineShape`) is that outline without ranges and counts, compared with `Equal.equals`. An edit of prose, or one that only moves offsets, reruns no reader, and a heading or a kind of block that comes or goes reruns them for that document. No built-in check reads it yet.

`prose[root\0file]` (`Facts.Prose`) is a concept's `DocumentProse`, also made from its parse, released before it and equal only to itself. The value is lazy: making it reads nothing, and the paragraphs and sentences are built when a check first looks at them, once. So a check that has nothing to look for costs no prose, in any bundle.

`render/style.ts#styleEnvelope` answers a lookup of the style rules, for `okfit style` and the MCP tool `find_style_rules` alike. It is pure: it takes a bundle's config and composition, and gives the envelope or a `StyleNameError`.

`style[root]` (`Facts.Style`) is the writing style the bundle's config selects, resolved, `undefined` for none. The three style checks read it and the prose of their document, so a bundle that selects no style builds no prose even when the project turns their codes on. A file outside the bundles is judged by neither.

`markdown[root\0file]` (`Facts.Markdown`) holds the text and the parse of any Markdown file the walk loads, not only a concept's. It is made on first read, so a bundle with no reader of it parses nothing more. A concept's document is the one its parse holds when the value is first made; an index, a log or a file with no frontmatter is parsed here from its text. A file nested too deeply for the parser keeps its text and has no document, and a refused read has no value at all (`undefined`). Two values are equal when their text is, so an edit reruns the readers for the edited file only. An `okf_version` edit in the root index, which reparses every concept, reruns no concept's reader: the kept value may then hold the older document, equal to the one the parse holds now. It is released before the parse and the text it reads. `CoreChecks.markdown` reads it.

`suppressions[root\0file]` (`Facts.Suppressions`) is the `okfit-disable` comments of that parse, equal by value, so an edit
that moves none of them moves nothing. The runner reads it for every file as it puts a report together and takes out what the
comments cover, after an `edit` event has held back what it must. A report with comments is made afresh each time; one with
none is kept as before. See [Suppressions](../decisions/suppressions.md).

A bundle that declares no reference holds an `undefined` reference context, whatever the set holds, so another bundle's edit does not move what its `references` check reads. A project root of `""` stays `""` (never the working directory), and the `resources`, `untracked` and `surfaces` checks report nothing for it. The surfaces check's compiled glob patterns are kept per engine (one cache for each `DiskFacts`), not at module level. `checks/configFacts.ts` gives a check only its part of the config (`Facts.TypeRules`, `Actors`, `ConfigFile`, `NonConcepts`), each under structural equality over the root's inputs. Two of them are about the config itself. They are `UnknownLintKeys` (core's `unknownFamilyKeys` over the bundle's plugins) and `OverrideSelectors` (what each override selects, without one that selects exactly what the profile's own does, and the prefix from the bundle root to the project root). `Facts.Shapes` (`shapes[root]`) is one of these projections: a map of every type's resolved [shape](core.md#document-shapes), one for the bundle, with no entry for a type that declares none or `false`. Two maps are equal when every shape in them is, so a config rebuilt from the same declarations, or an edit of any other key, reruns nothing. An edit of one type's shape reruns the `shape` check for every document of the bundle, and no reader of `TypeRules`, which holds no `shape`. A `full` step reads the whole bundle through the overlay (`Bundle.read`, whose span sits under `Engine.bundleStep`) and commits it. An `edit` step re-reads only the files touched since the root was last read (`Bundle.readFile`, no span), and reads the whole bundle when it has nothing to go on. A file whose read refuses drops out of the bundle with its finding where `Bundle.load` puts it, and the next good read brings it back. A deleted document releases its text, its parse and its stored check results.

`referencedConcepts[root]` (`Facts.ReferencedConcepts`, `checks/referencedConcepts.ts`) holds the bundle's named references that are a concept of a loaded bundle, each with a digest of its body. It is a source, because resolving reads the disk and a digest is an Effect. `Runner.refreshServices` works it out after the step has read the bundle, from the context the set step committed. The engine commits it before it asks which checks are owed. The values are those of the `references` check, and the disk answers are the same ones. A value whose read fails is omitted, and that check says so. Nothing is resolved or hashed when no check that runs reads the fact, or when the bundle declares no reference. A concept is hashed once for as long as its text stays the same.

The contract a check is written against is in
[Core](core.md#the-check-contract-and-the-split-loader); the choices behind it
are in [A check is declared in core as data with an Effect run, and the engine
reruns it by what it read](../decisions/engine-check-contract.md). `src/checks/`
runs it:

- `registry.ts` lists the built-in checks in report order: the two load-time checks (`load-walk`, `load-document`), core's checks in `LINT_CODE_ORDER` (`broken-links`, the per-document and the bundle-level lints), profiles' `generated-at-drift-body` and `generated-at-drift-git` and `Trust.check`, then `ENGINE_CHECKS`. A root's checks are these plus those of its plugins (`Composition.checks`), validated when first seen (an id in both lists is a defect) and pruned and released with the root's results when the plugins change. `withoutDisabled` marks the checks in `EngineOptions.disabledChecks` `disabled-by-front-end`; one that is `planned` or unavailable keeps its own status. The runner is total over a check. A `run` that throws, returns no Effect or succeeds with something that is not a list of well-formed diagnostics, and a failure with no text form, are each one diagnostic naming the check. The message of every finding of a check that is not built in (a plugin's) is cleaned with `untrustedLine` where it is admitted. The registry also holds the order a report keeps. `rankOf(code, checkId)` ranks every load-time code ahead of every producer, core's codes by `PRODUCER_ORDER`, and the trailing checks by `TRAILING_ORDER`. It ranks a code of a family core owns (`markdown/<alias>`) after all of those, in the families' order and whichever check reports it. So a file's findings read as the stored parity reports (one for every lint code) say. `checks/status.ts` describes the registry (see [Check status](#check-status)).
- `severity.ts` is the one test for a code whose severity the config sets (`isConfigurableCode`: a core lint code, a core-owned family's or a plugin's). It is also the one place that resolves that severity (`configuredScope`: a base severity and the overrides that set the code, from core's `scopedSeverityFor`), for the runner and the status list alike. `kindOf` names a file's kind and `offEverywhere` asks whether any file can have a finding of the code. Only a plugin's code reads the default its plugin gives it, so a family's code of the same local name does not take it.
- `fileFacts.ts` holds what the config says of one file, overrides applied. `levels[root, file, codes]` is the level each of
  a check's codes has at a file (the base level for the empty file name of a finding about none), compared by value: what a
  document run depends on ([why](../decisions/engine-check-contract.md)). It reads the severity facts, and `conceptPaths`
  only under a `kinds` override. `markdownSettings[root\0file]` (`Facts.MarkdownSettings`) is the settings of each Markdown
  rule there, read the same way from `markdownScope[root]`, a projection of the config; `CoreChecks.markdown` reads it. The runner drops
  a fact that no stored result is made from, one a cut-short run or a refresh policy made included, at the end of `due` and
  of `settle`; a root's facts go before its documents. `severityAtFile` is the one place a severity is resolved at a file.
- `outside.ts` serves `GitFacts` and `DiskFacts` to a check that declares `requires`. Git
  answers are kept per root, git revision and trust mode, with one question in flight
  shared by every asker; the revision is the working tree's identity, `HEAD` and a stamp of the
  index file (mtime, size, inode). That stamp is a heuristic: a change to the index that
  leaves all three as they were is not seen until the next `full` event with a refresh
  request. The revision is read lazily, once per `full` event, so an `edit` event and a
  bundle no check asks git about spawn none. Disk answers, and the working tree members of
  git (`untrackedFiles`, `ignoredFiles`, `checkIgnore`, `submoduleStatus`), are kept per
  disk revision, which every `full` event moves. A refresh request drops what was kept
  for the root.
- `runner.ts` decides what is due after a step's bundle is read. It asks only about what moved. The graph's watch (`FactGraph.watch`, which tells a node by `FactGraph.nodeId` when its revision moves or it is released) puts the pairs of a check and a scope key made from that node in question. An `edit` event asks about those pairs, and a `full` event about every pair. The pairs are made again only when the registry, the files, a code's severity or whether a file holds a parse moved. The report is read again only for the results that changed (`Runner.stats` counts the stored results examined, for the tests that pin it). The old scan lives in the tests as the oracle. A check is owed a run for a scope key (each document, or the root) in three cases:

  - The key has no result.
  - The revisions of the facts it read moved (the clock `Facts.Now` among them).
  - Its levels moved: at the document, and at any other file its findings name; for a bundle check, the severity of a code in any file.

  A check that requires `git` or `disk` also records the revision of that service. A check whose every code is `off` in every file is not run and its results are dropped. The results of a document that is gone or holds no parse are pruned. An opaque check, or a check that requires `git`, is never owed on an `edit` event and keeps its last result through it. On a `full` event it is owed when `EngineEvent.refresh` asks, when its reads moved or it has no result, and then by its refresh policy. A refresh also owes every memoized check that requires `git` or `disk`, and reruns the git and disk checks against fresh answers. The policy is `maxAge` against the result's age at the event's `now`, or a `check` function asked on every `full` event with the facts it lists and the age. No policy at all means every `full` event. The answer's reason is stored with the result. A result stamped after the event's `now` (the clock moved back) is owed without asking the policy. A policy that throws reruns the check and adds one diagnostic naming the failure. The result that carries it is owed again on the next `full` event, whatever the policy then answers.
- A run is an Effect under a `Check.run` span (id, scope and refresh only, never a path), served from the engine's services and the overlay filesystem. It is also under the trust of the repository the bundle sits in, applied inside the engine's captured services, so a trust the engine captured when it was built never overrides the bundle's own. A run that fails, by a typed failure or a defect, stores one diagnostic naming the check, so the other checks still report. It sits under the first of the check's codes that is not `off`, at that code's configured severity. A document-scope check that fails the same way for several documents leaves one such diagnostic per document, and every document is still owed the run again. The engine reports them all: a run narrowed to some documents is applied to a report that still holds each document's own. The front end that shows the report folds them (`foldCheckFailures`, after its scope: the first document in the list keeps the finding and its message gains `(and N more documents)`; `okfit validate`/`lint` and `validate_bundle` call it). The runner also tells a memoized check which of its codes are `off` (`MemoizedInput.off`: at its file for a document run, in every file for a bundle run). So a check that weighs one code at a cost skips it (the `publications` check hashes no source when `okfit/publication-drift` is `off`). The cause is logged as a warning and ends the `Check.run` span as a failure or a defect, so a bug in a check shows in a trace. A typed git failure in the git check is such a diagnostic. A diagnostic of a code the check did not declare is dropped and replaced by one such diagnostic. A result that carries such a failure is owed again on the next `full` event (a transient git failure does not outlive it) and on no `edit` event. A refusal of the repository's git config is no finding: it fails the bundle or refuses the declared checkout.
- Each result is stored in one commit as a member of the `result` source family (key: the check id, the root and the file), and the step's report is built from them in the same synchronous run. The step is published after that, which is an interruption point. So an interrupted event can leave results one step ahead of what was published, and the next event publishes them. On an `edit` event an opaque check's kept result withholds the diagnostics of any file whose parse moved since the result was made (their ranges were read from older text). The next `full` run of the check brings them back. Results live in memory for the engine's lifetime. The language server's window keeps them, while the MCP server builds an engine per call and the CLI starts empty each run. So neither of those holds a result, and there is no CLI `--refresh` flag until results persist. The language server asks for a refresh with `okfit.lsp.refresh` and the MCP `validate_bundle` with `refresh: true`. Either runs every opaque check, and every check that requires `git` or `disk`, again for that one event, so the MCP flag only marks the run. A newer language-server event does not interrupt a check that is already running.

### Secrets

The `secrets` check ([why](../decisions/secrets-through-betterleaks.md)) requires the outside state `secrets`, served by `SecretFacts`
over the scanners in `src/secrets/`. It is a memoized document check over `EngineFacts.FileText`, a file's text, so it parses
nothing and runs on an `edit` event too.

- `betterleaks.ts` is the only file that names `@betterleaks/sdk`, an [optional peer dependency](../limitations/betterleaks-sdk-install.md), and imports it when the first
  scanner is made. A front end provides it as `betterleaksLayer`, behind the `SecretEngine` service; without one the engine says
  the SDK is not installed. A failure becomes a reason of a closed set and its text is dropped.
- `config.ts` finds and reads a project's Betterleaks config, confined to the project, reads the file it extends from disk, where the SDK reads it,
  and refuses a pair with no rules or a longer chain.
- `policy.ts` says whose rules scan a bundle the resolver placed (`own`, `trusted` or `untrusted`), and at what level.
- `scanner.ts` keeps the scanners. Two roots with the same rules share one, and it closes when the last lets go. The configs are read
  again on each `full` event, and a root's revision moves when its rules do, so only then are its results made again. A config that stops working
  leaves the last good scanner in force and the status `Outdated`. A file the built-in rules pass over by its path is scanned again
  without it, unless the project's config has a `prefilter`.
- `position.ts` turns the SDK's byte positions into a range of the text.
- `describe.ts` is what a front end says: `secretsReason`, `secretsNote`, and `describeSecrets` for a command that runs no validation.
  `Engine.secretsStatus(root)`, `BundleRun.secrets` and the `secrets` of a report's bundles carry the status.
- `reader.ts` (`makeSecretsReader`) is the scanner for a text in hand, with no check run: it keeps its scanners and gives the
  same rules and level. `mask.ts` masks a text, and `sync/stagedSecrets.ts` reads what a commit would take in.

### Check status

`checks/status.ts` is what a front end shows about the checks (#596). `describeChecks({ config, profile, composition, disabledChecks? })` is pure: it lists the built-in registry plus the checks of the loaded plugins as `CheckStatusEntry` values (id, source, scope, codes, kind, `severity`, `requires`, `status`, and `reason` for an unavailable one). `source` is an open string (`ReportSource` in `render/source.ts`, whose `KNOWN_SOURCES` documents the values). A code's severity resolves through `configuredScope`, given the defaults the plugins declare for their codes; a check whose codes differ, or whose severity an override changes for some files, shows `mixed`. A plugin that did not load has no checks to list. A module of the project's own Markdown rules that is not loaded is listed after them with no codes, as `rule-code-disallowed`, `disabled-by-config` or `unavailable`. The status, one of `CheckStatusName`, is `planned` or `unavailable` as declared, and `unavailable` for the `secrets` check when it cannot run (with its `reason` as one plain line). Else it is `disabled-by-front-end` when `disabledChecks` holds it, else `disabled-by-config` when every code is `off` in every file, else `implemented`. `config-local-tracked`, `private-concept-named` and `checkout-unsettled` are set-step findings and no registered checks, so they are never listed. `describeConfigStates(sources, recorded?)` gives each config source the command read as `committed`, and a source the engine rejected as `rejected` with its reason as one plain line. It needs no live engine, so `okfit context` and `describe_vocabulary` call both from the resolved config and answer `checks` and `config_states`. The CLI and the MCP server stop on a malformed config as before, so there a source is only ever `committed`. `describeProfile({ config, profile, composition, profileProse })` (`render/context.ts`) is the same kind of pure function for the rest of what `okfit context` and `describe_vocabulary` say about a profile. It answers `profile_plugin`, the `plugins` with their state (`render/plugins.ts`) and the declared `codes` with their resolved severity. Per type and tag it answers where it came from (`plugin`, and `origin`: `plugin`, `project` or `both`, by structural comparison with what the plugins give). It also answers the type's `scaffold` (`scaffoldsOf`, the projection `Facts.Scaffolds` holds too) and its `shape` (`Shape.resolve`, with what it set aside as `notes`). Per type it answers `pending` too, through core's `Scaffold.pending`, the rule `okfit new` reports by. The plugins' own words in it (version, a profile's description, a code's description, scaffold option text, a scaffold failure's message, a shape's headings and aliases) leave it as one `untrustedLine`; the project's own text is passed on as written. `contextEnvelope` takes it as `profileDescription`. `securityStatus({ set, resolved, secrets })` (`render/security.ts`) makes the `security` object of `okfit context` and `list_bundles`, [what is checked and what is not](../interfaces/cli-commands.md#what-is-checked-and-what-is-not), from the resolved set, git's word on the local config and the scanners `openSecrets` makes; it loads no bundle and scans nothing. It asks `openSecrets` about each present bundle's own entry, the question a run answers, and decides which configs may be opened by the scanner's own `rulesOf`. So the object says what a run says (a test compares the two over the same sets). The project's answer is the sum of the bundles'. The engine reads no environment, so a front end provides the plugin's hooks switch as `PluginHooks`. `Engine.checkStatus(root)` adds `last_run` (`age_seconds` against the engine's clock and the stored refresh `reason`) for a check with a result; no front end shows it, since only the language server keeps results.

### A step failure is a value

`dispatch` never fails. `BundleOutcome` is `Validated`, `Failed` or `Refused`,
and a typed failure of a step is the `Failed` value on the event's outcome. A
bundle that stops loading keeps its last result. A defect, such as a compute that
threw, stays a defect.

### Queries

Every query but `setRun`, `planMigration` and `referenceContext` reads committed state at once and
runs nothing. `setRun` and `planMigration` wait their turn in the step queue, so
`setRun` never answers in the middle of a step event (the new set beside the
old findings, or some bundles' new results beside the rest's old ones):

- `referenceContext(root)`: what the bundle's named references resolve against. A validated bundle is answered from its last run, and any other is read now, open buffers before the disk. It is `None` when the bundle declares no reference or no resolved folder reaches the root. It does not wait for the step queue, though it may read files.
- `setRun(folder, entries)`: the folder's last run in `runSet`'s shape. A
  bundle's result is the last that succeeded, so it is served after a later step
  `Failed` too (a front end reads `outcome.bundles` for that). The
  caller passes the entries (a resolved folder's set bundles), and the answer
  has one run per entry, in order, with `None` for an entry that is not
  `present`, was refused, or has not run. The whole answer is `None` for a
  folder the engine does not know or that is not `Resolved`.
- `diagnosticsFor(file)`: the diagnostics of the nearest enclosing bundle (the `file` of each is bundle-relative), plus the rejection of a config file at that path. The rejection is there while a last good value is in force for the file. For the project file or its local override with none, it is there while every folder that holds the file is `Resolved`. (A `Failed` folder's own failure is the finding, and a bundle file with none makes its entry `invalid`, which the set reports.) The `file` of the rejection is absolute. A run's findings are bundle-relative and seldom name a config file, so a path ordinarily carries one list or the other. The list is empty when the nearest root has no result: it does not fall back to an outer root. After a refusal there are no bundle diagnostics, but a config rejection at the path is still served.
- `bundleDiagnostics(root)`, `result(root)`, `bundle(root)`, `graph(root)`,
  `signals(root)`: one bundle's last step.
- `folder(folder)`, `bundles()`, `sources()`: what folders resolve to, the roots
  known, and the config files on record with their revisions and rejections,
  plus one `documents` entry (path `""`) at the revision of the open
  documents.
- `configRevision(root)`, `snapshot()`: the input revision and the live graph.
- `fixes(root)`: the files with a diagnostic that carries a fix, each with the text its diagnostics are of, as of the last
  validation. It waits its turn in the event queue.
- `fixesIn(root, file, text)`: the diagnostics of one document that carry a fix, as they would be over the text the caller
  holds, so an edit is never made from an older one than the buffer version it is sent with. It runs the memoized document
  checks over `text` and moves no result. A diagnostic of any other check is there only while `text` is what the file held
  when that check ran. It is empty for a bundle that was never validated, for a file the last read of the bundle did not find,
  and for a link.
- `planMigration(root, options)`: writes nothing, and answers `None` for a
  root with no inputs, no migration target or a reading that is not older than it. It is the only query
  with a failure channel, `PlatformError | BundleLoadError`.

### Rejection text is untrusted

Every rejection message may quote another repository's content, whatever the role of the file it is recorded against. That is a mounted bundle's own text, and the message of a set that cannot exist, which names directories and bundles from mounted checkouts even when it is recorded against the consumer's own project file. The message of a `Failed` folder is the same. The engine serves them raw, through `sources()` and `diagnosticsFor`. A front end sanitises every one where it places it. The language server reads both, through `window.rejections()`, and places every rejection with `features/setReport.ts#setReportFor`, which cuts each message to one plain line of at most 2000 characters. For the diagnostics of a bundle that is not the project's own, `packages/lsp/src/features/diagnostics.ts` passes the message through `untrustedLine`, which the package barrel exports from `render/plainLine.ts`. `untrustedLine` is the kit's `UntrustedText.line` cut to `UNTRUSTED_LINE_CAP` characters.

### The language server and parity

The language server builds one engine per window with `makeEngine` (`packages/lsp/src/session/window.ts`). It adds each workspace folder (`FolderAdded`), sends changed or vanished config files (`ConfigChanged`, `ConfigRemoved`) and each buffer `open`, `change` and `close` as events that validate nothing, and validates one root per revalidate. Folder and config operations take one turn at a time. A config edit that does not load is a rejection on the record and the last good value keeps serving the folder. The window reads the rejections back and the language server publishes each on its config file (see [The language server keeps serving from the last good config](../decisions/lsp-keeps-last-good-config.md)).

The module of a plugin is a config source of role `plugin` (`engine/folders.ts`), and a module of Markdown rules one of role `markdown-rules`. Each folder's record holds the real paths of the modules the resolution read, and a `ConfigChanged` for one resolves only the folders that hold it. Each file is listed among `sources()` with a revision that moves once per accepted change of the module's digest. A refused module puts `plugin-unloadable` on the config file and, when the refusal is about its text, the last good plugin keeps serving. A module that is gone or outside the repository, or a package of another version than the declared one, leaves nothing in force. A stored check result is also kept with the check object that made it, so a plugin loaded again whose checks read the same facts still reruns them.

`__test__/engine/parity.int.test.ts` pins the engine's `okfit validate --format json` report to stored ones under `__test__/fixtures/json/`. The reports cover a single bundle, a set with mounted bundles, projects that between them raise every lint code, and one whose load-time codes interleave across files. Each of the projects has its report, its unsorted finding order (compared per file, the order every consumer sorts or publishes in) and an `edit`-tier report. They were stored before any lint became a check and are never rewritten to make a run pass. The envelope is built without `okfit_version`, `producer` and `distribution`. A malformed config and a set that cannot exist fail as the resolution does.

`__test__/engine/parityRepository.int.test.ts` runs the engine over this repository's own
`okf/` as a smoke test only (no conformance error, at least one concept): `run` and
`runSet` both go through the engine, so there is no second path to compare it with. It reads
the bundle, so it is one of the files of the `okf` tier (see [Tests run in
tiers](../decisions/test-tiers.md)).

## Process boundary

`__test__/boundaries.test.ts` enforces that NO file under `engine/src` reads `process`, with `version.ts` the single allowlisted exception (its read is a build-time constant, not a runtime one). That is a stricter rule than either front end's own boundary test carries, because this package is a library both a CLI and an MCP server import. A `process` read here would bake a runtime environment read into whichever front end imports it first (`packages/engine/CLAUDE.md`).

Telemetry: the engine's part of OTLP export follows [Telemetry export at the three entry points](../interfaces/telemetry.md).
