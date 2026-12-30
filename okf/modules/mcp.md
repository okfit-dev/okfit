---
type: Module
title: MCP
description: The okfit-mcp Model Context Protocol server, exposing nine read-only tools and three write tools (the safe OKF migration fixes, the safe lint fixes and the generated stamps) over the bundles of the project's set, one bundle per call, with the project's own bundle's concept resources over stdio.
status: stable
resource: ../../packages/mcp
x-okfit-kind: package
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
x-okfit-integrity:
  generated:
    body: 11e23ce40ac76c5e
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: ff555b691104abe2
verified:
  - by: human:spencer
    at: 2026-12-23T20:32:26Z
  - by: human:spencer
    at: 2026-12-24T02:21:58Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-27T12:59:52Z
  - by: human:spencer
    at: 2026-12-27T15:41:36Z
  - by: human:spencer
    at: 2026-12-27T17:34:59Z
  - by: human:spencer
    at: 2026-12-30T16:15:30Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# MCP

## Purpose

`@okfit/mcp` is the `okfit-mcp` bin. It implements MCP tools over
`@okfit/core` and the engine's bundle set: `list_bundles`, `list_concepts`, `get_concept`, `concept_neighbors`,
`stale_report`, `validate_bundle`, `lint_text`, `describe_vocabulary` and the write tools `apply_migration_fixes`, `apply_lint_fixes` and `apply_generated_stamps` — see
`okf/interfaces/okfit-mcp.md` for the exact contract. It gives agents
structured access to an OKF bundle (`packages/mcp/README.md:3`). `describe_vocabulary` also returns the
resolved profile's `docs_presets`, the `checks` that profile runs with their status and the
`config_states` of the config files it read, computed from the registry and the config with no engine. For the
`generated-at-drift` lint's fallback tier (a concept with no recorded
`x-okfit-integrity.generated.body` or a legacy `generated.body_sha256`), `validate_bundle` still spawns read-only `git
log`/`git show` through its `Git`/`GitHistory` dependencies — the server's
read-only promise of the read tools stands, since a read is not a write. For a
migrated concept the same lint now runs as pure content comparison
through `Digest.Digest`, also part of `validate_bundle`'s platform services,
with no git call at all — see [Every okfit digest lives in one integrity
family](../decisions/integrity-family.md). `validate_bundle` also reports
the `verified-drift` lint, since it runs the same engine validation, and an optional
`target` (`"0.3"`) adds `migrate` diagnostics that never change `exit_code`; the
read tools stay read-only, and no tool writes `x-okfit-integrity.verified` (see [okfit's keys carry the x-okfit- prefix](../decisions/okfit-keys-carry-x-okfit-prefix.md)). `list_concepts` filters by
`verified` (`true` keeps a current, bound human verification; `false` keeps
concepts with no current verification), `drifted`, `stale` and `current`, `get_concept` reports tier,
integrity, stale, drift, `raw_status` and the `replacement` of a deprecated
concept, and `stale_report` lists the drifted concepts and the concepts whose
`stale_after` is malformed too (see [okfit-mcp](../interfaces/okfit-mcp.md)); the
trust signals come from [Profiles](profiles.md)' `Trust.evaluate` and are
computed even when the `verified-drift` lint is off. `get_concept` and the concept resource [mask secrets](../interfaces/okfit-mcp.md#masked-secrets) (`internal/secretMask.ts`, over
scanners the server keeps between calls). A bundle's `secrets` in its report, and the `secrets` check of `describe_vocabulary`, say whether it was [checked for secrets](../interfaces/cli-commands.md#secrets-that-were-not-checked). The git config of a checkout okfit manages is untrusted: `validate_bundle` runs its git under the kit's strict allowlist for that checkout, which refuses a config naming an fsmonitor or gpg program without running git there. The consumer's own repository, and a checkout of `kind = "path"`, are read with such programs pinned. `__test__/mountedGitTrust.test.ts` shows the refusal runs nothing and that the pinned repositories' gpg and fsmonitor programs do not run. Text from a mounted bundle's files in a refusal or finding is one plain line capped at 500 characters, while the project's own config and bundle text keeps its lines and length (text of the bundle set that cannot be attributed to the project, a mounted checkout's root config included, is one plain line cut at 2000 characters); every id, path and vocabulary name an answer carries loses only line breaks, controls, bidi and TAG characters (other invisible format characters stay, so two names can look alike), and a mounted bundle's vocabulary descriptions and guidance are flattened. One-bundle successes carry `ok: true`. The server
instructions carry a trust paragraph, while the resource descriptions stay
unchanged because a snapshot taken at registration would mislead later.

Three tools write: `apply_migration_fixes` the two safe OKF 0.3 fixes, inside the bundle; `apply_lint_fixes` the safe lint fixes, in one bundle or in the files `[markdown] files` names; and `apply_generated_stamps` the `generated` stamps of the committed concepts a call names, as `okfit sync --only generated` does. What is refused is returned as data, the calls of the three are serialized by one semaphore, and `verified` and the config are never touched. Only `apply_generated_stamps` writes `generated.at`. See [The MCP server writes through one tool per kind of change, and only changes okfit can work out by itself](../decisions/mcp-writes-only-safe-fixes.md).

`validate_bundle` runs on the engine's folder recipe, as `okfit validate` does: each call builds one
`makeEngine` in its own scope, resolves the project folder once, selects the bundle, hands any
`documents` to the engine as open buffers (`openDocuments`) and validates through `runEntries`, so the report equals
the CLI's for the same tree (`__test__/tools/validateEngine.test.ts`). With a `bundle` named the engine is built without the
three checks of the set itself (`config-local-tracked`, `private-concept-named` and `checkout-unsettled`), whose findings the report omits. A named bundle fails only when it,
or a bundle its references point into, cannot be loaded, the same as `okfit validate --bundle`. A call's
spans read `tools/call validate_bundle` > `Engine.dispatch` > `Engine.bundleStep` > `Validate.run`. The other tools
and the resources do not run on the engine yet: an engine built per call holds nothing between calls, so reading
through it would add a whole validation per read for no gain; they move when an engine outlives a call. A
folder that does not resolve is refused by the phase its engine state names: a failure to read the project's config or
its local override keeps the project-file text, with the config hint and `describe_vocabulary` as the suggested tool, and
a failure to build the bundle set, which can quote a checkout's files, is one plain line with the config hint and no
suggested tool. A read that failed is led by its phase (`reading the local config file failed: ...`). The other tools
resolve the config themselves and refuse with the same hint and suggested tool; their text has no phase and can word a
failed read another way.

`validate_bundle` takes an optional `refresh: true`, passed to the engine event as a refresh request: every opaque
check, and every check that requires git or disk, runs again with fresh answers. The
engine is built per call and keeps no check result between calls, so every such check already runs on a call and
the flag only marks the run (the `Check.run` span's `okfit.check.refresh`). Results are in memory only, so it
changes nothing more until they persist ([A check is declared in core as data with an
Effect run, and the engine reruns it by what it read](../decisions/engine-check-contract.md)).

This package depends on [Engine](engine.md) directly -- for the platform
layer (`OkfitPlatform`), the config/bundle loading `validate_bundle`
wraps, and the `render`/`json` envelope pieces its tools re-export
unchanged -- and no longer depends on `@okfit/cli` at all, so
`pnpm add -D @okfit/mcp` no longer resolves `@effected/cli-kit` or the
command tree. See [A shared @okfit/engine package replaces
cli-as-copy-contract](../decisions/engine-front-end-split.md).

It also depends directly on `@effected/mcp-kit` and `@effected/kit`: the
server assembly, its error shape, and project-root resolution build on
that kit rather than on hand-rolled equivalents -- see [okfit's front ends
build on @effected/{engine,cli,mcp} rather than hand-rolled
equivalents](../decisions/effected-kit-adoption.md).

## Status

The server implements MCP over stdio, on `@effected/mcp-kit`'s
`McpStdio`/`McpToolkit` (themselves built on `effect/ai/McpServer`):
nine read-only tools, three write tools and the concept resources of the project's own bundle; the resources read
confined to the bundle at the moment of reading (core's `readConfinedString`: open, resolve, compare identity); see
`okf/interfaces/okfit-mcp.md`. `list_concepts`, `get_concept` and
`concept_neighbors` delegate to [Engine](engine.md)'s `ConceptQuery`; the
wire contract is unchanged.

The server serves every bundle of the project's set, one bundle per call
(see [The MCP server serves the bundle set one bundle per
call](../decisions/mcp-one-bundle-per-call.md)). Each call resolves the set
(`internal/servedSet.ts`), chooses one bundle with the engine's `chooseBundle` (the
named bundle, else the project's own, else the only present one) and loads that bundle
alone. A selection it cannot answer is data (`BundleRequired`, `UnknownBundle`,
`BundleNotMounted`, `BundleInvalid`, `NoBundles`, `ConflictingInputs`), and a config
that describes a set with no `[bundle]` table is served, not refused. `list_bundles`
and `okf://bundles` say what exists and [what is checked](../interfaces/cli-commands.md#what-is-checked-and-what-is-not); `validate_bundle` and `stale_report` take
`all: true` for the whole set; the write tools refuse to write a read-only
bundle. Resources are the project's own bundle's and follow it without a restart. The language
server serves the set too ([decision](../decisions/lsp-one-bundle-per-document.md)); the
[VS Code extension](vscode-extension.md) shows every declared bundle. A write that reads a file
that is not valid UTF-8 fails naming it, and `ToolFailure` now ends a migration
refusal's reason with its own period.

The project is fixed when the server starts, so every answer names the root it was read from (`internal/answeredRoots.ts`). An agent that works in another git worktree of the repository sees by it that the answer is not about its own files.

Layout, `packages/mcp/src`: `bin.ts` (shebang entry point), `main.ts`
(`McpGuard.run` crash guards with an `exitBeforeConnect` policy, `OkfitPlatform`, `McpStdio.launch`/`.teardown`), `index.ts`
(programmatic barrel: `ServerLayer` and the tool schemas), `version.ts`
(`MCP_VERSION`, what `initialize` reports; the `validate_bundle` envelope
names the engine separately — see [The engine version, not the producer
version, is what a report is compared
on](../decisions/comparable-version.md)),
`server.ts` (`ServerLayer`: the toolkit and resource layers passed as
`McpStdio.layer({ registrations })`, so they build before the first
request with their build logs on stderr; its three-adapter `protocols` list and the exported
`SERVER_INSTRUCTIONS` string -- see [The MCP server is Effect-native and
lists the stateless 2026-07-28 adapter
first](../decisions/mcp-protocol-versions.md)), `toolkit.ts` (`OkfitToolkit`, the twelve tools plus
handler wiring and the write tools' semaphore; tools declare no `dependencies`, because in Effect 4.1 a
declared dependency becomes a per-request `McpRequest` requirement --
`ToolsLayer` instead captures the platform services (the exported
`ToolServices`: FileSystem, Path, AppDirs, Xdg, Digest, Git, GitHistory)
once at build and provides them on each call, as `IndexResource` does), `errors.ts` (`McpToolError`, an alias of
`@effected/mcp-kit`'s `ToolRefusal`, plus `@effected/kit`'s `Remediation`),
`schema/` (per-tool parameter and success
schemas), `tools/` (one file per tool), `resources/` (the index, bundles and
concept resources), `internal/` (project root resolution over
`@effected/kit`'s `LaunchContext.projectDir`, `servedSet.ts`'s per-call
set resolution and bundle loading, the refusals, the bundle list, the concept
registry, the optional-`now` helper).

`McpToolkit.layer` closes every served tool's `inputSchema`
(`additionalProperties: false` at every object node) and rejects an
unknown argument with one `InvalidParams` naming every unknown key at
every depth; `McpStdio.layer` answers a non-JSON stdin line with a
JSON-RPC `-32700` and valid JSON that is not a JSON-RPC message with
`-32600`, in both cases without dropping the connection. See
`okf/interfaces/okfit-mcp.md` for the tool and resource contract this
holds for.

Telemetry: the `okfit-mcp` bin's OTLP export follows [Telemetry export at the three entry points](../interfaces/telemetry.md).
