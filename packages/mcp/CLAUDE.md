# @okfit/mcp

The `okfit-mcp` bin: an MCP server over stdio, built on `@effected/mcp-kit`'s
`McpStdio`/`McpToolkit` (themselves built on `effect/ai`'s
`McpServer`), exposing twelve tools (`list_bundles` and eight more read-only, plus `apply_migration_fixes`, `apply_lint_fixes` and `apply_generated_stamps`) over the
bundles of the project's bundle set, one bundle per call, and the own bundle's index and concepts
as resources, with `okf://bundles` beside them. Three
tools write: `apply_migration_fixes` the two safe OKF 0.3 migration fixes, inside the
bundle, `apply_lint_fixes` the safe lint fixes, in a bundle or in the `[markdown] files`, and `apply_generated_stamps` the `generated` stamps of the concepts named; never `verified` or the config. Every other tool and
resource only reads — `validate_bundle` spawns read-only `git log`/`git show` for
one lint, but a read is not a write (S-16). See [okfit's front ends build on
@effected/{engine,cli,mcp} rather than hand-rolled
equivalents](tooling:decisions/effected-kit-adoption)
for what moved from a hand-rolled equivalent to the kit.

## Layout

```text
src/
  bin.ts                       -- the shebang entry point: imports and awaits main()
  main.ts                      -- McpGuard.run crash guards (@effected/mcp-kit/guard, policy
                                   exitBeforeConnect), configServicesLayer (@okfit/engine),
                                   McpStdio.launch/.teardown run by the guard.
                                   onRejection is exitBeforeConnect, not the skill's
                                   canonical "log": a rejection before the server is
                                   serving means a broken boot, and logging it would
                                   leave a server that never answers; once serving,
                                   both policies log and keep going
  index.ts                     -- programmatic barrel: ServerLayer for an embedder, the tool schemas and errors for a client; everything else is @internal (__test__/index.test.ts pins it)
  version.ts                   -- MCP_VERSION, read from process.env.__PACKAGE_VERSION__, a
                                   build-time constant the bundler injects -- never a
                                   package.json import, which would report engine's version
                                   for anything that moved there. It is what `initialize`
                                   reports; validate_bundle's envelope names the engine as
                                   engine_version and the launching meta-package as
                                   distribution (tooling:decisions/comparable-version)
  server.ts                    -- ServerLayer: McpToolkit.layer + resource layers passed as
                                   McpStdio.layer's `registrations` (both @effected/mcp-kit)
  toolkit.ts                   -- OkfitToolkit = Toolkit.make(...twelve tools); ToolsLayer captures
                                   ToolServices and the write tools' one Semaphore once at build
  errors.ts                    -- McpToolError = @effected/mcp-kit's ToolRefusal, plus
                                   @effected/kit's Remediation
  schema/
    ConceptSummary.ts          -- the one shared concept summary schema
    tools.ts                   -- per-tool Parameters/Success structs
  tools/
    describeVocabulary.ts      -- Tool.make + handler, one file per tool; brief by default, because Claude Code refuses a result over 25,000 tokens: `types` adds `type_details`,
                                  `include` adds `checks`, `codes`, `docs_presets` and `markdown_rules`; `checks` (the engine's `describeChecks` over the
                                  bundle's config and profile) and `config_states` (`describeConfigStates` over the set's sources); each description and guidance is cleaned
                                  when the bundle is not the project's own or the string is a profile's (`entry.profileProse`, the engine's `isProfileProse`), and raw only
                                  where the project's own config wrote it; a docs preset's name and description are always cleaned (a profile's data); the
                                  `plugins` rows and `profile_description` come clean from the engine; each `codes[].description` and a scaffold option's description
                                  are cleaned through `untrustedLine` too (the engine's `describeProfile` has cleaned the profile-written ones already)
    applyMigrationFixes.ts     -- plans and writes the two safe migration fixes
    applyLintFixes.ts          -- plans and writes the safe lint fixes of one bundle (`applyFixes`), or with `outside` of the `[markdown] files` (`fixRepository`); a read-only bundle is the refusal `BundleReadOnly`, as data
    applyGeneratedStamps.ts    -- stamps the named concepts of one bundle through the engine's `stampConcepts` (sync's own plan and write); an unknown id, a read-only bundle and what sync skips are data
    listBundles.ts             -- list_bundles: the set's bundles as rows (a bundle that is not mounted or fails to load is a row)
    listConcepts.ts
    getConcept.ts
    conceptNeighbors.ts
    staleReport.ts
    validateBundle.ts
    findStyleRules.ts          -- find_style_rules: the engine's styleEnvelope over the bundle's plugins; loads no bundle; a name nothing has is `StyleNameError` as data
    lintText.ts                -- lint_text: judges a text by the markdown rules (the engine's textLinter); reads only config, never the file `path` names;
                                  messages over a text with a secret come from a run over the redacted text
  resources/
    conceptResource.ts         -- okf://concept/<id> for the own bundle: registered at boot through the ConceptRegistry; each read resolves the own bundle then and is confined (core readConfinedString)
    indexResource.ts           -- okf://index, re-read from disk on every call, confined
    bundlesResource.ts         -- okf://bundles, the list_bundles payload as JSON, computed on each read
  internal/
    projectRoot.ts             -- resolveMcpProjectRoot(env, cwd): @effected/kit's
                                   LaunchContext.projectDir over the env precedence, called
                                   once from main.ts with process.env/process.cwd()
    servedSet.ts               -- the seam: resolveSet resolves the engine's BundleSet per call, selectEntry
                                   chooses one bundle (`chooseBundle`, preferOwn), loadContext loads it,
                                   loadContextWithReferences also loads the set and the reference context,
                                   resolveServedFolder resolves the project folder once on an engine (`resolveFolderSet`;
                                   `validate_bundle` only), configRefusal is the one mapper from a failed config
                                   resolution to a ToolRefusal,
                                   loadOwnContext loads the own bundle alone (resource reads), OwnBundleLoaded is
                                   the per-call observer the toolkit uses to reconcile the concept resources. The
                                   own bundle declared but absent stays a `ToolRefusal`; every other selection
                                   problem is a `BundleRefusalEnvelope`
    answeredRoots.ts           -- answeredRoots: the `project_root` and `bundle_root` every answer carries (a tool's result, a concept that is
                                   not found, the `_meta` of a resource's contents, the end of a failed resource read's message by `servedSet.ts`'s namingRoots), so an agent in another worktree sees what was read
    bundleRefusal.ts           -- the selection refusals as data (BundleRequired, UnknownBundle, BundleNotMounted,
                                   BundleInvalid, NoBundles, ConflictingInputs): an `ok: false` envelope member
                                   of a tool's `success`, never `isError`
    bundleList.ts              -- bundleList: the engine's `bundleRows`, with another repository's words cleaned here, and its `securityStatus` as `security`
    conceptRegistry.ts         -- ConceptRegistry and conceptRegistryLayer (the toolkit and ConceptResources must share one
                                   instance, which ServerLayer wires): the concept resources registered so far and `reconcile`, the one way
                                   to change them (a `McpResourceSet` that follows the own bundle in both directions)
    untrustedText.ts           -- untrustedLine (re-exported from the engine's `render/plainLine.ts`, a wrapper over the kit's `UntrustedText.line`; names and paths use `UntrustedText.verbatim` directly), bundleText (own text whole, mounted text flattened), unattributedLine (set-level text: one plain line, 2000), cleanEnvelopePaths, cleanFinding: every piece of text that
                                   originates in a bundle's files passes through them before it enters a refusal, an isError text or a finding
    referenceLanding.ts        -- bundleAtRoot: the set bundle a reference root points at, by location, never by name
    resolveNow.ts              -- optional ISO `now` argument else the Effect clock
```

`validate_bundle` runs on the engine's folder recipe, as `okfit validate` does: one
`makeEngine` per call, built in the call's scope (a call that names a bundle disables the set's own git checks); the folder resolved once
(`resolveServedFolder`), the bundle chosen with `selectEntry`, any `documents` opened as buffers by the engine's
`openDocuments`, then `runEntries`. A call's spans read `tools/call validate_bundle` > `Engine.dispatch` >
`Engine.bundleStep` > `Validate.run`. The other tools and the resources (`loadOwnContext`) do not run on the engine yet:
an engine built per call holds nothing between calls, so a read through it would validate the whole bundle (and load
every bundle it references) to give what one `Bundle.load` reads; they move when an engine outlives a call, so the
boot emits no engine span. A failed config resolution is one mapper, `configRefusal(text, step)`: `project` keeps the text and
suggests `describe_vocabulary`, `set` is one plain line with no tool. `resolveSet` knows its step by the call that failed;
`resolveServedFolder` reads the engine's `site.phase` and leads the text with it (`describeFolderError`). `__test__/tools/validateEngine.test.ts` pins the report to the CLI's for the same tree.

No tool declares `dependencies`: since Effect 4.1 a declared dependency
becomes a per-request `McpRequest<"Requires", S>` requirement that a plain
`Layer.provide` cannot meet. `ToolsLayer` and `IndexResource` capture the
platform services (`ToolServices`) when they build instead; they are fixed
for the server's lifetime.

One responsibility per file. `toolkit.ts` is the single place a tool's
`Tool.make` value and its handler meet, so a structural test can import the
served toolkit with no bin or platform dependency. `main.ts` is the only
place `process.env`/`process.cwd()` are read in this package --
`internal/projectRoot.ts` takes both as plain arguments so it stays pure
and testable; `version.ts` also reads `process.env.__PACKAGE_VERSION__`,
but that is a build-time constant `effected package build` replaces at compile
time, not a runtime environment read, the same distinction `@okfit/cli`'s
boundary-test allowlist comment draws for its own copy of that pattern.
This package has no boundary test of its own (no scanner, no
`boundaries.test.ts` under `packages/mcp/__test__`), so this rule lives
only in prose here and nothing enforces it. **Only `apply_migration_fixes`,
`apply_lint_fixes` and `apply_generated_stamps` write**, each through the engine's own planner and its one confined writer: the
engine re-checks each file with `escapesBundle` just before its atomic write, which
narrows the plan-to-write window to check-to-rename without closing it (upstream
spencerbeggs/effected#1452). Every other tool and resource only reads the bundle
and the config.

## The program is bundled

`effected.toml` bundles `./main`, which the bin runs, and leaves the library entry `.` with its imports (`tooling:decisions/programs-are-bundled`). Its `bundle` list repeats `dependencies`: add a new one to both.

## Resources follow the own bundle

Resources are for the project's own bundle only (a sole mounted bundle gets none:
that would advertise another repository's content before the agent asked), plus
`okf://bundles`, the `list_bundles` payload computed on each read. `resources/conceptResource.ts`
registers one literal `okf://concept/<id>` resource per concept of the own bundle
through the `ConceptRegistry` (`internal/conceptRegistry.ts`), plus `okf://index`.
A URI template cannot be used: a parametric segment cannot span the `/` every nested
concept id contains, so each concept gets its own fixed URI.

The list follows the bundle without a restart. The toolkit installs an `OwnBundleLoaded`
observer for each call; `list_concepts`, `get_concept`, `concept_neighbors`, a
single-bundle `stale_report`, `apply_migration_fixes`, `apply_lint_fixes`, `apply_generated_stamps` and `validate_bundle` (without
`documents`) call it when they load the own bundle, and after the call answers the
registry hands the bundle's concepts to the kit's `McpResourceSet.reconcile`, which makes the
listed resources exactly those: an id it gained is added, an id it lost is dropped, and a
changed title replaces the listed entry in place. A deleted concept leaves `resources/list` and
reads as a URI that was never registered (`-32002` `Resource '<uri>' not found` on the stateful
revisions, `-32602` with `data.uri` on 2026-07-28); put back, it is listed and readable
again. Until a call reloads the bundle, a concept deleted meanwhile is still listed and its read
answers `no readable concept file at <id>.md`, as does a file that is no longer a concept of the own
bundle. `name` and `description` go to the set exactly as the own bundle holds them, the same way
on every reconcile (only the own bundle reaches the registry; the set cleans nothing, so text of a
mounted bundle must never be handed to it). The `McpServer` layer must outlive the
reconciles, which `ServerLayer` guarantees by building both in one scope. All three
protocol versions advertise `resources.listChanged: true`; the two stateful ones deliver
`notifications/resources/list_changed` when a reconcile changed the list (none when it
changed nothing), the stateless 2026-07-28 adapter over stdio does not, so such a client sees a
change only by listing again. `resources/list` is correct on the next list either way.

A read resolves the own bundle at read time (`loadOwnContext`), never from a root
captured at registration, so a config edit that moves the own bundle moves every
concept resource. Each read is confined at the moment of reading
(`@okfit/core`'s `readConfinedString`, with the platform services
captured at layer build, as `IndexResource` does): the file is opened, its
path resolved and the open file's identity compared with it, so a file, or a
directory above it, that links out of the bundle or dangles is refused with
`<path> links out of the bundle`. A link at the file itself is refused even
when it is swapped in during the read; a race through a directory above the file
cannot win on Linux (the open file's true path must lie under the root) and can still win elsewhere (okfit-dev/okfit#524). A file that changed under the read is
answered `"<path>" changed while it was read; try again`, never labelled a link.
A hard link to a file under the root is read. A resource failure
is a JSON-RPC error, not `isError`, and its message names the bundle-relative
path. There is no completion, since a fixed list needs none.

## One bundle per call, refusals as data

Every tool but `list_bundles` takes an optional `bundle`; `internal/servedSet.ts#selectEntry`
applies the engine's `chooseBundle` with `preferOwn`: the named bundle, else the project's
own, else the only present one. A selection the set cannot answer is data on the success
channel (`{ ok: false, error: { _tag, message, remediation } }`, tags in
`internal/bundleRefusal.ts`), never `isError`; the own bundle declared but absent, a config
that will not load and a bundle that fails to load stay `ToolRefusal`. `validate_bundle`
and `stale_report` take `all: true` for the set's envelope. `concept_neighbors` adds
`cross_bundle` and finds a reference's bundle by `internal/referenceLanding.ts`.
`apply_migration_fixes` passes the chosen `entry` to the engine, whose write guard refuses a bundle with
`access = "read"` (a dry run is allowed). Every one-bundle success carries `ok: true`; `validate_bundle` and `stale_report` with `all`
return the CLI's envelope with no `ok`. `validate_bundle` keeps the findings of the set itself unless a `bundle` is named. A mounted checkout is untrusted: every path comes from
`resolveBundleSet`, and text from a mounted bundle reaches an answer through the kit's `UntrustedText.line` and a 500-character cap (`bundleText`; the project's own config and bundle text keeps its lines), while every id and path an answer carries (a finding's `file`, a concept id, a root) goes through the kit's `UntrustedText.verbatim` (as does a vocabulary name, which `list_concepts` filters accept cleaned, and so does a concept's frontmatter `type` and `tags` in every summary and in `get_concept`, so an agent can pass back what it read; two declared names that clean to a request, neither exact, are refused as ambiguous, naming the first five with every character `verbatim` removes (a tab, a line break and a direction mark included, in one pass by `markRemoved`) as a `<U+XXXX>` marker and counting the rest; a mounted bundle's vocabulary prose is flattened with `untrustedLine` and `unattributedLine`), and set-level text goes through `unattributedLine`. `UntrustedText.verbatim` keeps other invisible format characters (U+200B, U+2060, U+FEFF, U+00AD, ZWJ, ZWNJ).

## Errors reach the wire as `isError`

Every tool declares `McpToolError` (`@effected/mcp-kit`'s `ToolRefusal`) as its
failure schema. Under `McpServer`'s `failureMode: "error"` (the only mode
this server uses), a declared failure collapses to
`{ isError: true, content: [{ type: "text", text: error.message }] }` --
`structuredContent` is never populated for a failure, and (since
effect@4.0.0-rc.116) no log line is emitted for it either; only an
internal failure is logged. A call site builds one with
`ToolRefusal.refuse(reason, remediation)`, which folds the remediation
into `message`; truncate any caller-supplied value in `reason` first with
`ToolFailure.truncate(value)`. There is no per-failure tag: the reason text
names the id, root or valid names the caller needs.

The one exception is an expected outcome, not a wrong call: an id that names
no concept. `get_concept` and `concept_neighbors` declare their `success` as
`ToolOutcome.envelope(found, [ConceptNotFound, ...BundleRefusalMembers], {
identifier: "GetConceptError" })` (`concept_neighbors`: `ConceptNeighborsError`; `schema/tools.ts`), spread `ToolOutcome.ok` into the
found struct, and run the engine lookup through `ToolOutcome.catchAsEnvelope`
(`internal/conceptNotFound.ts` builds the error fields), so the answer is
`isError` unset with `structuredContent.ok: false`. Use `ToolRefusal` for
anything the caller got wrong; use the envelope only for a domain outcome
the agent branches on.

## Crash guards

`main.ts` runs under `McpGuard.run` with `exitBeforeConnect` for both
`uncaughtException` and `unhandledRejection`: exit `1` until the server is
serving, then log to stderr and keep serving (every tool reloads from disk per call and a write tool writes each file
atomically, so there is nothing to corrupt, and a dead
server deregisters all twelve tools). `OKFIT_MCP_TEST_INJECT_CRASH=<load|connected|signal>:<kind>`
feeds the guard's `injectCrash` (`signal` raises the crash on `SIGUSR2`, so a test picks the moment; POSIX only);
only `__test__/e2e/crash-guards.e2e.test.ts` and `__test__/e2e/telemetry.e2e.test.ts` set it.

## Strict input, every unknown key named at once

`server.ts` registers the toolkit through `@effected/mcp-kit`'s
`McpToolkit.layer`, not core's own `McpServer.toolkit` directly. Every
served tool's `inputSchema` is closed (`additionalProperties: false` at
every object node), and a call carrying an argument the schema does not
accept fails with one `InvalidParams` naming every unknown key at every
depth, plus the accepted params at that level — not just the first excess
key core's own `registerToolkit` would report on its own. `McpStdio.layer`
(the kit's replacement for hand-wiring `McpServer.layerStdio`) additionally
guards stdin: a line that is not JSON gets a JSON-RPC `-32700` reply and
the server keeps serving, and JSON that is not a JSON-RPC message (`null`,
a bare scalar, an object with neither `method` nor `id`) gets `-32600` and
the server keeps serving too. See [okfit's front ends build on
@effected/{engine,cli,mcp} rather than hand-rolled
equivalents](tooling:decisions/effected-kit-adoption).

## Three protocol adapters, stateless first

`server.ts` declares `[McpProtocol.v2026_07_28, McpProtocol.v2025_11_25,
McpProtocol.v2025_06_18]` and exports `SERVER_INSTRUCTIONS`, surfaced in
both the `initialize` and `server/discover` results. `2026-07-28` is the
stateless adapter (no `initialize`, `_meta`-routed requests); the stateful
two stay because `initialize` only matches stateful adapters. Claude Code
opens with `initialize` by default and with `server/discover` under
`MCP_PROTOCOL_NEGOTIATION=auto`. `cacheHints` sets a one-hour private TTL on
`tools/list` only (the stateless adapter is the only one that carries it);
keep resources and discover unhinted. See
`tooling:decisions/mcp-protocol-versions` for the rationale and
`__test__/protocol.test.ts` for the
revision × outcome matrix (invalid params is a JSON-RPC `-32602` on
`2025-06-18` and an `isError` result on the other two — the runtime's own
split, not a bug).

## Two test tiers

Classified by filename suffix, as the root `vitest.config.ts` already does:

- `.test.ts` — in-process against `Stdio.layerTest`, no child process;
  `__test__/utils/harness.ts` wraps `@effected/mcp-kit/testing`'s
  `McpHarness` rather than hand-porting the request/response plumbing.
  A count of what the server sent on its own (`list_changed`) is the harness's
  `receivedCount(method)`: cumulative since the harness was made, so assert running
  totals, and keep a control beside every "exactly one" or "none" (it sees what the
  server had queued, not work it starts later by itself).
- `.e2e.test.ts` — spawns the real built bin,
  `dist/prod/npm/pkg/bin/okfit-mcp.js` (under `e2e/utils/bins.ts`'s
  `SIBLINGS_IMPORT`, which loads its `@okfit/*` siblings from their builds through
  `lib/test/built-siblings.mjs`; `OKFIT_E2E_SIBLINGS=source` loads their source
  through tsx instead), through `@effected/mcp-kit/testing`'s
  `McpProcess` (`McpProcess.spawn`/`.readUntilResponse`), which replaced
  this package's own hand-rolled queue/stream reader
  (`__test__/e2e/utils/mcpProcess.ts`, deleted).

## Project root resolution

`internal/projectRoot.ts#resolveMcpProjectRoot` resolves once, at bin
startup: `OKFIT_PROJECT_DIR` → `CLAUDE_PROJECT_DIR` → `cwd`. Built on
`@effected/kit`'s `LaunchContext.projectDir` with an empty `argv` (this
server has no command parser); the plugin's `start-mcp.sh` loader forwards
`"$@"` with nothing in it. `LaunchContext.projectDir` also treats a value
still carrying a literal, unexpanded `${VAR}` placeholder as unusable --
protection the previous hand-rolled `??` chain did not have, against a
launch path that leaves `CLAUDE_PROJECT_DIR` unexpanded.

Tests live in `__test__/`, never in `src/`.

Telemetry: `tooling:interfaces/telemetry` is the contract for OTLP export at the three entry points.
