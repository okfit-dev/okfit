---
type: Decision
title: A check is declared in core as data with an Effect run, and the engine reruns it by what it read
description: "@okfit/core declares a check as data (id, codes, scope, facts read, outside state required, kind) with a run that is an Effect. Every lint is a check. The engine keeps each check's result in memory, reruns a memoized check only when a fact it read changed (the clock and git or disk state are facts too), and runs an opaque check on full events under its refresh policy. A failed run is one diagnostic and trust in a plugin's code is assumed."
tags:
  - architecture
  - performance
sources:
  - resource: ../../packages/core/src/Check.ts
    title: The contract - Check.make and its refusals, CheckScope, CheckStatus, RefreshPolicy and RefreshAnswer.
  - resource: ../../packages/core/src/Facts.ts
    title: The fact keys a check reads (Document, LinkTargets, Bundle, Now, TypeRules, Actors, ConfigFile, NonConcepts, Layout, DeclaredVersion, Walk, Outline, OutlineShape, Markdown, Suppressions, Shapes) and their scopes.
  - resource: ../../packages/core/src/OutsideFacts.ts
    title: GitFacts and DiskFacts, the services a check that declares requires is given.
  - resource: ../../packages/core/src/CoreChecks.ts
    title: The checks core owns, one per lint rule it used to run as a coarse step.
  - resource: ../../packages/engine/src/provenance/Provenance.ts
    title: bodyCheck and gitCheck (both memoized), the two checks of generated-at-drift.
  - resource: ../../packages/engine/src/provenance/Trust.ts
    title: Trust.check, verified-drift as a built-in memoized check.
  - resource: ../../packages/profiles/src/okfit/publications.ts
    title: The publications check of okfit's own plugin (publication-drift and publication-orphan), returned by the plugin's checks.
  - resource: ../../packages/engine/src/checks/runner.ts
    title: What is due, how a run is stored, how a failure and a throwing refresh policy become diagnostics.
  - resource: ../../packages/engine/src/checks/registry.ts
    title: The registered checks, the producer order and rank that keep the report in its old order, and withoutDisabled.
  - resource: ../../packages/engine/src/checks/outside.ts
    title: GitFacts and DiskFacts served per git and disk revision.
  - resource: ../../packages/engine/src/checks/engineChecks.ts
    title: The engine's own four checks over disk and git.
  - resource: ../../packages/engine/src/checks/status.ts
    title: describeChecks and describeConfigStates, the check status the front ends show.
  - resource: ../../packages/engine/__test__/checks/refresh.test.ts
    title: Refresh policies, the refresh request, the clock behind a result, and the Check.run span.
  - resource: ../../packages/engine/__test__/checks/runner.test.ts
    title: Which checks rerun for which event.
  - resource: https://github.com/okfit-dev/okfit/issues/595
    title: The ticket for the check contract and the first facts, under epic 591.
  - resource: https://github.com/okfit-dev/okfit/issues/437
    title: The port of the remaining lints to checks.
  - resource: https://github.com/okfit-dev/okfit/issues/596
    title: Check status, shown by okfit context and describe_vocabulary.
  - resource: https://github.com/okfit-dev/okfit/issues/591
    title: The engine foundation epic.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: baf0086868e68e8b
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: e60ca1a783d04b02
    resources:
      '../../packages/core/src/Check.ts': cf44c1d22c0e5d27
      '../../packages/core/src/Facts.ts': 6cbc8879f202270e
      '../../packages/core/src/OutsideFacts.ts': cc5a81941498108e
      '../../packages/core/src/CoreChecks.ts': 2f58bbd0e40a461d
      '../../packages/engine/src/provenance/Provenance.ts': e8c066bc47109bb1
      '../../packages/engine/src/provenance/Trust.ts': fb8ffef0ff20fc8d
      '../../packages/profiles/src/okfit/publications.ts': 5d639dc22caaf267
      '../../packages/engine/src/checks/runner.ts': 0e1a2ea6026fd3e2
      '../../packages/engine/src/checks/registry.ts': 6c7d956f872c775a
      '../../packages/engine/src/checks/outside.ts': e07443e43a6a2562
      '../../packages/engine/src/checks/engineChecks.ts': fc452e5c197a6280
      '../../packages/engine/src/checks/status.ts': 87f5b6902fd7d449
      '../../packages/engine/__test__/checks/refresh.test.ts': 949a56820e6ba839
      '../../packages/engine/__test__/checks/runner.test.ts': f23e8f0d28053059
verified:
  - by: human:spencer
    at: 2026-12-13T19:27:29Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-23T18:30:05Z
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
    at: 2026-12-27T17:34:59Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
  - by: human:spencer
    at: 2026-12-30T01:29:40Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# A check is declared in core as data with an Effect run, and the engine reruns it by what it read

## Context

The engine ran today's validate sequence as one coarse step: every change
reloaded the whole bundle and linted it again, and two flags
(`skipProvenance`, `skipUntracked`) decided which costly lints a keystroke
skipped. That step is gone: every lint is a check. The fact graph ([The fact graph is the kit's @effected/facts, a contract over
effect/reactivity](fact-graph-on-effect-reactivity.md)) can rerun only what a
change touched, but a lint that is a function of a whole bundle cannot use it.
Later work (profiles, document shapes, markdown lint, a network check) adds
checks and should not edit a sequence. This Decision records the contract
those checks are written against and the runner that runs them. It was built in
two slices under epic 591: the contract, the document split and two checks (issue
595), then the port of every other lint, the removal of the coarse step and the
check status the front ends show (issues 437 and 596). The first split changed
one outcome, ruled by Spencer:
the old provenance lint returned nothing at the first concept that needed git
outside a repository and dropped the tier-1 findings it had collected, and the
checks report them.

## Decision

A check is declared in `@okfit/core` (`Check.ts`, `Facts.ts`) and run by the
engine (`packages/engine/src/checks/`). The facts it reads are the parse of
each document, the bundle's link targets and the assembled bundle, which the
engine's `engine/documents.ts` holds as sources (one per file's text, one for
the walk) and facts over them.

- **A check is data and an Effect (Spencer).** It declares its `id`, the `codes` it may emit (at least one, each a core code, a code of a family core owns or a plugin's code), its report `source`, `scope` (`document`, `bundle` or `set`), `status` (`implemented`, `planned` or `{ unavailable: "<reason>" }`), the facts it `reads` and a `kind`. `run` is an Effect, so its failure is typed and it has a span. A planned check never runs. A check may emit several codes; `[lint]` stays keyed by code and a check is skipped only when every one of its codes is `off`, in `[lint]` and in every override. A diagnostic whose code the check did not declare is dropped and replaced by one failure naming the check.
- **The kind is declared, and a memoized check's requirements are typed (Spencer).** A `memoized` check runs again only when the revision of a fact it read moved, or what decides the severities of its codes (below). A fact's revision moves only when its value changes under its equality, so a reparse that gives an equal link graph does not rerun `broken-links`. Every revision comes from one counter for the whole graph, so a number is never repeated across the lifetimes of a member that was released and built afresh, and a stored result is never served for different content. A check that needs raw I/O the engine cannot see (`FileSystem`, `Git`, `HttpClient`) is `opaque`. `Check.make` types a memoized check's requirements down to `Digest`, `Path` and the outside-state services the check declares (below), so a memoized check that requires `FileSystem` or `Git` directly does not compile (`Path` is pure and fixed for the engine's life, so a check takes its path operations from the service and imports no `node:path`). It throws on a check with no code, a code that is neither core's, a core-owned family's nor a plugin's, the status `disabled-by-front-end`, an `unavailable` reason with no visible text, a memoized check that declares `refresh`, and a bundle- or set-scope check that reads a document-scope fact. No built-in check is opaque any more.
- **The clock is a fact (Spencer).** `Facts.Now` (set scope) is a source the
  engine commits on every `full` event and on the first event that validates
  something, whatever its tier, so a lone `edit` run (`--skip-provenance`) has a
  clock and a keystroke never moves it. An event that validates nothing (the
  language server's first, which only adds its folders at an epoch it has no time
  for) commits none. A memoized check's `run` input carries no `now`
  (`MemoizedInput`: root, file, the read values and `off`, the check's own codes that are `off` at that file for a document run, or `off` in every file for a bundle run); it reads `Facts.Now` and
  reruns when the clock moves, which is how `stale` and `generated-at-future`
  report against `OKFIT_NOW` in a CLI run and are not rerun by a keystroke in a
  session. An opaque check's input (`OpaqueInput`) keeps `now`. `Trust.check`
  reads no clock, because the drift decision never uses one.
- **Outside state is declared and served per revision (Spencer).** A memoized
  check declares `requires: ["git" | "disk"]` (default none), and `Check.make`
  types its `R` as `Digest | Path | GitFacts | DiskFacts`, the last two limited to
  what it declares, so a `run` that asks for git without declaring it does not
  compile. The engine needs the declaration before the first run: an `edit`
  event never owes a check that requires `git`, even on a fresh engine, and never
  reads the git revision, so a keystroke spawns no git; the check keeps its last
  result through it. The
  services are the engine's (`checks/outside.ts`). `GitFacts` answers
  `repoRoot`, `show`, `log`, `treeIdentity`, `lsFiles`, `checkIgnore`,
  `submoduleStatus`, `untrackedFiles`, `ignoredFiles` and one non-kit member,
  `locate`, kept per root, per git revision and per trust mode, with one
  question in flight shared by every asker. The revision is the working tree's
  identity, `HEAD` and the index file's stamp (mtime, size and inode). The index
  stamp is a heuristic: a change that leaves all three as they were is not seen,
  and an explicit refresh request is the way past it. The revision is read lazily,
  once per `full` event, by the first thing that asks git, so a bundle no check
  asks git about spawns none. Answers that depend on the working tree (not only on
  `HEAD` and the index) are also kept per disk revision, which every `full` event
  moves. `DiskFacts` answers `exists`, `stat`, `lstat`, `realPath`,
  `confinedReal`, `relativeWithin` and `matches` through the overlay filesystem,
  kept per disk revision, so an open buffer is what a check sees. A bundle
  outside git answers nothing from the git tier and reports no failure.
- **A check reads another bundle only through a published fact, never by loading it (Spencer, on issue 720).** A check cannot read a file, so the engine resolves the references and hashes what they name. `Facts.ReferencedConcepts` holds the result: for each named reference that is a concept of a loaded bundle, the bundle's name, the id and the digest of the body. Resolving reads the disk and a digest is an Effect, so no fact can compute it. It is a source the engine commits before it asks which checks are owed, and only when a check that runs reads it. Its equality is by content, so an edit elsewhere in the other bundle reruns no check.
- **Trust is assumed (Spencer).** A plugin's code runs in the okfit process with the user's permissions. Limiting what a check may require is for knowing when to rerun it, not for containing it. Declaring a plugin is trusting it; what still keeps one from running is [the plugin Decision's](declared-plugins.md#what-still-keeps-a-plugin-from-running).
- **An opaque check follows its refresh policy (Spencer).** It never runs on an
  `edit` event (a keystroke) and keeps its last result through it. On a `full`
  event (open, save, watched files, every CLI and MCP call) it runs when a
  refresh request asks, when a fact it read moved or it has no result, and then
  by its `refresh` policy: `maxAge` (the result's age at the event's `now`), or
  a synchronous pure `check` over the facts it lists, the age and `now`, which
  answers a boolean or `Check.refresh(reason)` / `Check.reuse(reason)`. A check
  with no policy runs on every full event. The reason is stored with the result.
  A policy that throws reruns the check and adds one diagnostic naming the
  failure, and the result that carries it is owed again on the next full event,
  whatever the policy then answers. So is a result of a run that failed (a typed
  failure or a defect, such as a transient `git log` failure): the next `full`
  event runs the check again, and an `edit` event does not. A clock behind the result's `ranAt` makes the
  check due, and the policy is not asked.
- **What an edit asks is what moved.** The runner holds a pair for each check that is not `off` and each scope key (a
  document that holds a parse, or the root), and the nodes each pair's result was made from (the facts it reads, what
  decides the severities of its codes, the disk revision a check that requires it records). The graph's watch (`FactGraph.watch`) tells
  the runner which nodes moved or were released since it last looked, and a move puts the pairs made from that node in
  question. An `edit` event asks about those pairs and no others, so its work follows what moved and not the size of the
  bundle; a `full` event asks about every pair, since refresh requests, policies, failed results and git revisions are
  decided there. The pairs are made again, and the results of the ones that went are dropped, only when the registry, the
  list of files, a code's severity or whether a file holds a parse moved. The report is kept as each result's entries and
  read again only for a result that changed; the order is a function of each entry's code, file and check, so what is read
  again lands where a full sort would put it. The scan this replaced (every check asked for every document on every event,
  every stored result walked for the report) is kept in the engine's tests as the oracle a fuzz holds the runner to, over
  random edits, `full` events, refresh requests, documents that come and go and changes of config. Rejected: an index
  from each fact to the results that read it, kept in the graph, which would have the graph know what a check is; and a
  per-check vector of the non-document reads, which needs the touched files from somewhere anyway.
- **One severity resolution, and it is scoped.** `OkfitConfig.scopedSeverityFor` gives a code's base severity and the
  overrides that set it; `severityFor` is that value read at a file. The runner's severity fact, one per code of a root,
  holds the scoped value, and each finding is resolved at its own file, one about no file at the base. A code that is `off` in `[lint]` and set in
  one override is checked. A document check does not run for a file where all its codes are off, so a finding that run
  would give about another file is not given: a check that reports about other files has the `bundle` scope.
- **A document run depends on the levels at its document, not on the overrides (issue 732).** `levels[root, file, codes]`
  is one fact: the level of each of the check's codes at that file, compared by value. A document run records that fact in
  place of the severity fact of each code, so an edit of `[lint]` or `[overrides]` reruns a document check for the
  documents whose levels it changes and no others, and a document compares one revision and not one per code. The fact
  reads which files are concepts (`conceptPaths`) only when an override of one of the codes selects by `kinds`, so a
  document that stops being a concept changes its own levels and reruns itself. A document run whose findings name another
  file, or none, records the levels there as well, a finding that was `off` included, because they decided what it
  reported. A bundle run may name any file, so it still depends on each code's whole scope, and on `conceptPaths` when an
  override selects by `kinds`. The fact is keyed by the codes and not by the check's id, so a profile that comes back with
  other codes under one id never reads the old levels. It is dropped when no stored result is made from it (a
  document that went, a file no finding names now, a run that was interrupted or refused before its result was stored), at
  the latest by the next event that decides what the root's checks owe, and with its root.
- **A rule's settings at a file are one fact, and its level is not in it (Spencer, issue 732).** `Facts.MarkdownSettings`
  (document scope) is `[markdown.rules.<rule>]` with the matching overrides merged over it, in the order and by the
  selection the severities use, compared by value. No fact carries the raw tables or the overrides, and none carries a
  level: the runner owns those and tells a run which of its codes are `off`. It is not in `ProfileFacts`.
- **`override-unmatched` is a check, not a decode error.** Whether a glob matches needs the bundle's list of files, which
  decode does not have. An override with neither `files` nor `kinds` is not refused at decode either: the local file may
  add `lint` to an id whose `files` are in the project file, and each file decodes on its own.
- **Results stay in memory (Spencer).** Each result is a member of the
  `result` source family, keyed by check id, root and file, and holds the
  diagnostics, the revisions the run read, when it ran and the reason. The
  language server keeps results for its lifetime; the MCP server builds an engine
  per call and keeps none, and the CLI starts empty each run. The key is built so
  it can be persisted, which
  waits for the first network check. A refresh request is an `EngineEvent`
  field (`refresh`) that runs every opaque check, and every memoized check that
  requires `git` or `disk`, again for that one event and makes the git and disk
  answers kept for the root be asked afresh; the
  language server offers it as `okfit.lsp.refresh` and the MCP `validate_bundle`
  as `refresh: true`, which only marks the run, since the MCP engine holds no
  result. There is no CLI `--refresh` flag until results persist, since a CLI run
  has none to ignore. A newer language-server event does not interrupt a check
  that is running.
- **A failed run is one diagnostic (Spencer).** A check whose run fails, by a typed failure or a defect, is stored as one diagnostic that names the check, under the first of its codes that is not `off` and at that code's configured severity, and the other checks still report. A bundle check whose codes are off in `[lint]` and on only through an override reports its failure as an `error`: the failure is about no file, where the codes are off, and hiding a check that failed is worse. The cause is not lost: it is logged as a warning, and the `Check.run` span ends as a failure or a defect. The runner is total over a check: a `run` that throws or returns something that is no Effect, a success that is no list of well-formed diagnostics (an entry whose `code` is not a string), and a failure or defect with no text form (`Object.create(null)`) each become that one diagnostic, never a defect of the whole run. The text of a check that is not built in (a plugin's) is cleaned where the runner admits it, the message of each finding and the text of its failure, as one plain line (`untrustedLine`), so no front end meets an escape, a bidi control or a line break from a plugin's code, whichever bundle it ran over; a built-in check's text is left as written. A typed git failure in the git provenance check is such a diagnostic, so `okfit validate`, `okfit lint`, the language server and the MCP server report it as a finding under `generated-at-drift`; Spencer confirmed the diagnostic direction on 2026-12-11. A refusal of the repository's git config (`RepositoryConfigRefusedError`) is a trust refusal, not a finding, and fails the call. A failed result is stored like any other: a memoized check keeps it until its reads move, a check that requires git or disk runs again on the next full event, and an opaque one runs again on the next full event. A check that fails the same way for several documents leaves one such diagnostic for each: the engine reports them all, so a run narrowed to some documents still tells each of them its check failed. Folding them is the report front end's step, after it has applied its scope (`foldCheckFailures`: the first document in the list keeps the finding, whose message gains `(and N more documents)`).
- **A check reads the narrowest fact that decides it.** `superseded-by-unresolved` reads
  `Facts.SupersededByTarget`, how one deprecated document's own `superseded_by` resolves in the link targets
  (`Graph.supersededBy`, which asks for the targets only when there is a value to resolve), so a heading edit or an
  unrelated new file reruns nothing else; a bundle that declares no reference holds no reference context, so another
  bundle's edit leaves its `references` check alone. A project root of `""` (`EngineFacts.ProjectRoot`) is a bundle with no
  project: it is never resolved to the working directory, the `resources`, `surfaces` and `untracked` checks report
  nothing for it, and the engine logs a warning once for each such root.
- **Two checks of one code get distinct ids.** An id is the check's own name
  and equals its code only when it emits one. `generated-at-drift` is two
  checks, `generated-at-drift-body` (tier 1, per document, memoized) and
  `generated-at-drift-git` (tier 2, per document, memoized, `requires: ["git", "disk"]`: it reads `GitFacts.locate`, which
  is kept per disk revision, so it runs again on every `full` event and asks git nothing new). The
  runner refuses two checks of one id.
- **Outside git, tier-1 provenance findings are reported (Spencer).** This is
  the one named exception to "no lint changes what it reports", and it reaches
  `okfit lint` as well, because `okfit lint` runs the same engine.
- **A check can apply outside a bundle.** `documents: "all"` on a document check says it is true of any Markdown file, and the engine then runs it over the files of [the repository scope](repository-scope.md) too, with no graph. Only core's `markdown` check says it; a plugin's check cannot.
- **The report keeps its order.** The runner sorts check results by rank
  (`rankOf`): every load-time code leads, in the load's order, then core's codes
  and `generated-at-drift` in `PRODUCER_ORDER`, then the trailing checks
  (`verified-drift`, `resources`, `untracked`, `publications`, `surfaces`,
  `references`, in `TRAILING_ORDER`) by the check that reported, so
  `resource-outside-project`, which two checks report, sits in each one's own
  place. Within a code the order is file, then registration. A finding sorts
  where today's report put it; the stored parity reports, one for every lint
  code, pin it per file, which is the order the envelope, the human report and
  the language server publish in.
- **Every lint is a check (Spencer).** Core's per-document, bundle-level and load-time lints (`load-walk`, `load-document`, `config-unknown-key`, `config-okf-version-stale`, `override-unmatched`, `scaffold-invalid`, `actor-email` in two halves, `missing-index`, `path-hidden-character`, the rest per document, each reading only the narrow facts it needs: `TypeRules`, `Actors`, `ConfigFile`, `NonConcepts`, `Layout`, `DeclaredVersion`, `Walk`); profiles' provenance pair and `Trust.check` (`verified-drift`); and the engine's `resources`, `surfaces`, `references` and `untracked`. Each lint's body is one shared function that the check calls, so a lint and its check cannot drift apart, and a check never reads the whole `OkfitConfig`. The conformance tier is not a check: `Validate.conformance` runs over the bundle fact, and only lint-coded load diagnostics are checks. A profile's own diagnostics were a fact over the bundle rather than a check while `Check.make` admitted only core codes; since the profile contract (#598) they are the findings of checks okfit's own plugin gives (`okfit/project`, `okfit/publications`), split out of the runner's diagnostics by the code's report source into `RunResult.profileDiagnostics`.
- **A plugin gives its checks by returning them (Spencer).** (They were first a private field of a profile, then a manifest's `[checks]` beside `register(api)`; a plugin's `checks` function now returns them and nothing declares them twice.) A root's checks are the built-in ones plus those of its plugins. okfit's own plugin counts only while the profile is one of its own, so switching the profile away from software-project drops the publication findings and their stored results. Provenance and trust stay built in, as they ran under every profile before. `shape` is core's check too: it judges a body against the shape its type declares, in the config or in a plugin.
- **The coarse step is gone, and the flags became a tier and a set (Spencer).**
  `RunOptions` and `SetRunOptions` take `tier` (`full` by default; `edit` is
  `--skip-provenance`) in place of the skip flags, and `EngineOptions.disabledChecks`
  (check ids) in place of `untracked`: a disabled check is marked `disabled-by-front-end`, so it is
  not run and reports nothing. The language server disables `untracked`,
  `config-local-tracked` and `private-concept-named`. The last two, and `checkout-unsettled`, stay set-step findings (the
  engine runs no set-scope check yet) that read the same set. `run` and
  `runSet` are one batch on a fresh engine. The functions that ran the lints
  as one step are gone: `Validate.lint`, `Validate.all`, `Provenance.lint`,
  `Trust.lint` and `Publications.lint` (with `ValidateOptions`), and the
  engine's `lintReferences`; the other lint functions were internal. The port
  left one capability out for a while: `untracked` did not judge a file behind a
  named reference, which `run` never passed a reference context for either, so
  no report changed. The next bullet gives it back.
- **`untracked` judges the files named references reach in the consumer's own
  repository, and skips the rest.** A `resource` or `sources[].resource`
  written `name:path` is classified as any other cited file: same codes, severity,
  range on the value and message. Whose file it is decides whether it is judged.
  A root is judged when it is own (`ReferenceRoot.own`): the consumer's own
  repository names it, and the directory it lands in is held by no declared
  checkout (a registered submodule or a `kind = "path"` one). A root in a
  declared checkout is skipped without asking git, whether its repository is
  another one or the consumer's own with a `path` that lands inside the checkout,
  where the superproject's index would delegate into the checkout. A mounted
  bundle's own roots are the consumer's repository, not its checkout's: its
  reference to the consumer's repository is judged, and git is asked only where
  the checkout starts, so a file outside it is not classified; its reference to
  its own checkout's repository is a checkout root and is skipped. A `resource`
  written as a plain path is not a reference and keeps its own rule. The finding
  would be that repository's: the consumer cannot track
  or un-ignore a file in a checkout, a read-only checkout is not the consumer's
  to change, and okfit runs git inside a checkout only in the untrusted mode of
  [Git inside a mounted checkout](untrusted-checkout-git.md), under that bundle's
  own entry, never from another bundle's check. The check reads a narrow engine
  fact, `EngineFacts.CitedReferences`: the declared roots of the names its own
  document cites, compared field by field, with no loaded bundle in it. A moved
  or dropped reference therefore moves the check for the documents that cite it
  and for no other. The rule adds a finding where none was reported, so a bundle
  that cites an untracked file by name now gets `resource-untracked`; no stored
  parity report cites one.
- **A check says what state it is in (Spencer).** A planned, disabled or unavailable check shows that status: `describeChecks` lists the registry with each check's id, source, scope, codes, kind, severity, `requires` and status. The statuses are one list (`CheckStatusName`): `implemented`, `planned`, `unavailable`, `disabled-by-config` when every code is `off` in every file, `disabled-by-front-end`, and `rule-code-disallowed` for a module of the project's own Markdown rules that was not imported. A plugin that did not load has no checks to list: it is in the list of plugins with its state and the reason. An `unavailable` check cannot run and must say why: `Check.make` refuses a reason with no visible text, and the entry carries it as `reason`, one plain line, which no other status has. A check a front end switched off has a marker of its own, which a check cannot declare; one that is already `planned` or `unavailable` keeps its status and reason. `describeConfigStates` lists each config file as `committed` or `rejected`. `okfit context` and `describe_vocabulary` carry both as `checks` and `config_states`, computed from the registry and the resolved config with no live engine. `Engine.checkStatus` adds the last run's age and reason for a root; no front end shows it, because only the language server keeps results and it has no context command. The validate envelope does not change.
- **The report's `source` is an open string, and belongs to the code's definition (Spencer, 2026-12-21).** In published JSON a consumer must accept a `source` it does not know; the known values are documented (`KNOWN_SOURCES`). Inside okfit it stays a typed set, so a source that a count or a fold does not handle is a compile error. `codeSourceOf` looks the source up where the code is defined: a bare core code's own entry, else its core-owned family's (`CORE_CODE_NAMESPACES`, today `markdown/<alias>` with the source `markdown`), else `profile`. A core-owned family's finding is a lint finding: it is counted and folded as one.
- **The markdown family is one check, not one per rule (issue 738).** `CoreChecks.markdown` declares every
  `markdown/<alias>` code and reads `Facts.Markdown` and `Facts.MarkdownSettings`. The rules share one reading of the
  file, so 53 checks would each pay for it, and `off` already tells the run which rules to omit. It asks no git
  and no disk, so it runs on a keystroke: on the largest concept here (156 KB), with every rule on, a parse and the
  check took 36 ms (median, 2026-12-23), 12 ms of it the parse. Its report over a fixture is held to the findings
  `markdownlint-cli2` gave for the same files.

- **A suppression comment acts on the report, not on a check (issue 601).** `CoreChecks.suppressions` declares
  `suppression-unused` and `suppression-invalid`, reads `Facts.Suppressions` and answers nothing itself: both depend on what
  every other check found, so the runner gives them when it puts a report together, at the level the config sets. See
  [Suppressions](suppressions.md).

## Alternatives rejected

- **A severity decided at decode.** A config does not know the bundle's files or which of them are concepts, so decode
  could only expand globs against a list that goes stale with the next edit.
- **A second resolver in the engine for paths.** Core's `severityFor` and the engine's could then disagree on the order of
  the layers. The engine keeps core's scoped value and only makes the paths relative to the project root.
- **A closed set of values for the report's `source`.** Every new code family
  would be a breaking change to the report: a consumer that decodes the envelope
  would refuse a whole report for one source it does not know.
- **Judge a file behind a reference into a checkout against that checkout.**
  Rejected for `untracked`. It would run git in another repository from this
  bundle's check, under this bundle's trust, where the checkout needs the sealed
  strict mode and its own bundle's entry, and it would report a finding the
  consumer cannot act on. The checkout's own bundle reports its own files.
- **A pure function from read values to diagnostics.** It cannot be
  interrupted, cannot reach git or the disk and cannot fail with a type.
  Outside state would be computed by each front end first and passed in, which
  is what the flags did.
- **Containing a plugin's code.** No sandbox is claimed. A contract that limited what a check may require would give a false sense of containment.
- **One branch and one release for the contract and every port (approach A),
  or the document split last (approach C).** Spencer chose two releases along
  the ticket lines: the first slice shipped the contract with a few checks, and
  the port of the rest followed. Splitting the documents last
  would have shaped the contract around a whole bundle, and nothing would rerun
  per document until the end.
- **`broken-links` as a bundle-scope check.** Its diagnostics carry the
  link's range, so a result kept across an edit that moved a link would be
  stale. It is a document-scope check over that document's links and a narrow
  `LinkTargets` fact, so an edit reruns it for the edited document, and for
  another document only when a path or a heading slug changed.
- **Persisting results now.** Nothing needs them across processes yet.

## Consequences

Each of these is a known edge, stated as the code stands.

- **A kept finding is withheld for a file being edited (Spencer).** An opaque
  check, or one that requires `git`, keeps its last result through keystrokes, but on the `edit` tier the
  diagnostics of any file whose parse moved since the result was made are
  withheld until the next full run, so a git finding never sits at a range read
  from older text. A file the keystroke did not touch keeps its findings.
- A run that is owed and not run (an interrupted event) leaves the stored
  result as it was; only completed runs are stored.
- `set` scope exists in the contract only. The runner refuses to register an
  implemented set-scope check.
- A check's span, `Check.run`, carries the check's id, scope and whether a
  refresh asked for the run; it carries no project path
  ([Telemetry export at the three entry points](../interfaces/telemetry.md)).
- A memoized check that requires `git` is not rerun by a change to a file's git
  state alone: the engine reruns it when its document, the git revision or a
  refresh request moves, and a symbolic link retargeted to identical bytes under an
  unchanged `HEAD` and index is not seen until one of them does.
- A `rejected` config source is reachable only from a long-lived engine that
  kept the last good value. The CLI and the MCP server fail on a malformed
  config as before, so their `config_states` list only `committed` files.
- See [Engine](../modules/engine.md#checks-and-documents) for the runner and
  the documents, and [Core](../modules/core.md#the-check-contract-and-the-split-loader)
  for the contract and the split loader.
