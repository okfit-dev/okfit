---
type: Decision
title: The MCP server serves the bundle set one bundle per call, chosen by a bundle input
description: "okfit-mcp resolves the bundle set on every call and acts on exactly one bundle named by an optional bundle input, defaulting to the project's own; concept ids stay bundle-relative, all: true is only on the two reporting tools, and resources stay the project's own bundle's."
tags:
  - architecture
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
sources:
  - resource: ../../packages/mcp/src/internal/servedSet.ts
    title: The per-call seam that resolves the set, chooses one bundle and loads it.
  - resource: ../../packages/mcp/src/internal/bundleRefusal.ts
    title: The six selection refusals, answered as data.
  - resource: ../../packages/engine/src/config/choose.ts
    title: chooseBundle, the selection rule shared with the CLI's outcomes.
  - resource: ../../packages/mcp/src/internal/conceptRegistry.ts
    title: The concept resources, kept equal to the own bundle through the kit's McpResourceSet.
  - resource: ../../packages/mcp/src/server.ts
    title: SERVER_INSTRUCTIONS, the text served to clients.
x-okfit-integrity:
  generated:
    body: 2c96da83ca91f840
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 2abdc87a4f537eb7
    resources:
      '../../packages/mcp/src/internal/servedSet.ts': 1c30eab29d6665bd
      '../../packages/mcp/src/internal/bundleRefusal.ts': 17be0f588e775ce8
      '../../packages/engine/src/config/choose.ts': b7800198d7815f46
      '../../packages/mcp/src/internal/conceptRegistry.ts': ba8aed2c5028af2a
      '../../packages/mcp/src/server.ts': c2f4fcda934b8c07
verified:
  - by: human:spencer
    at: 2026-12-04T20:26:35Z
  - by: human:spencer
    at: 2026-12-04T21:30:44Z
  - by: human:spencer
    at: 2026-12-05T23:43:53Z
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-27T15:41:36Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# The MCP server serves the bundle set one bundle per call, chosen by a bundle input

## Context

An agent in a repository with mounted bundles could reach only the repository's
own bundle through `okfit-mcp`, a mounted bundle got no tools, and a config that
declares a bundle set with no bundle of its own was refused on every call (see [A
missing mount is not mounted](missing-mounts.md)). The CLI already acts on the
whole set. The owner asked for a server in which an agent is deliberate: it picks
one bundle from a short list before it reads any concept. This is the first piece of
slice 4 of [the multi-bundle roadmap](../roadmaps/multi-bundle-sets.md).

## Decision

**Every tool takes an optional `bundle` and acts on exactly one bundle.** The
name is a bundle name from the set. An omitted `bundle` means the project's own
bundle, even when other bundles are present; with no own bundle and exactly one
present bundle, that one; otherwise the call is answered with a refusal that lists
the names. The rule is the engine's `chooseBundle`, so the CLI and the server
share one selection rule and map its outcomes to their own words.

**Concept ids stay bundle-relative paths.** Qualified ids such as
`infra:decisions/x` are not accepted: a reference name is chosen by each bundle and
need not equal the bundle's name in the set, and two ways to name one concept would
let two answers disagree. A link into another bundle comes back from
`concept_neighbors` as a `cross_bundle` entry (`written`, `bundle`, `id`,
`state`), found by the reference root's location, and is not followed; the agent
makes a second call with that `bundle`.

**`list_bundles` and `okf://bundles` say what exists.** One payload, read fresh:
each bundle's name, path, access (`read` or `read-write`), state, where it is
declared, purpose, description, concept count, OKF version and profile. Purposes
and descriptions come from other repositories, so they are cut to 500 characters
and run through the kit's `UntrustedText.line`, and the server instructions call them
data. A first call never pulls a bundle's concept list into the agent's context.

**`all: true` only on `validate_bundle` and `stale_report`.** They return the set
envelope the CLI prints; `all` with `bundle`, or with `documents`, is a refusal.
Every other tool is one bundle, because reading is deliberate. `validate_bundle`
reports the findings of the set itself (a tracked local config file) when no `bundle`
is named or `all` is true, and leaves them out for a named bundle, as `okfit validate`
and `--bundle` do.

**A selection the set cannot answer is data, not `isError`.** The answer is
`{ ok: false, error: { _tag, message, remediation } }` with `_tag` one of
`BundleRequired`, `UnknownBundle`, `BundleNotMounted`, `BundleInvalid`, `NoBundles`
and `ConflictingInputs`, and the names to choose from. A one-bundle success carries `ok: true`; the two
reports that print the CLI's envelope (`validate_bundle`, and `stale_report` with
`all`) have no `ok`, so for them a refusal is `ok === false` and a report has none.
The project's own bundle declared but
absent keeps today's `isError` refusal with the `okfit init` hint, except for
`describe_vocabulary`, which still answers. A config that cannot load stays an
`isError` refusal.

**`apply_migration_fixes`, `apply_lint_fixes` and `apply_generated_stamps` write any selected bundle that is not read-only.** A
bundle with `access = "read"` is refused by the engine's own write guard (a dry run is allowed).
The write stays confined to the selected bundle's root, and edits to a mounted bundle
travel through `okfit bundles submit`.

**Resources stay the project's own bundle's, plus `okf://bundles`.** A sole mounted bundle gets
no resources, because that would advertise another repository's content before the
agent asked. The concept list follows the project's own bundle without a restart: a tool call
that loads the project's own bundle makes the list match it (ids gained are added, ids lost are
dropped, a changed title is renamed), and a read resolves the project's own bundle at read time. A deleted concept
leaves `resources/list` and reads as a URI that was never registered, through the kit's
`McpResourceSet`.

**Text from another repository's files is plain before it reaches an answer.** An issue
message, an error message or a finding that quotes a mounted bundle's config keys, paths
or names goes through the kit's `UntrustedText.line` and the same 500-character cap as
`purpose` (the project's own config and own bundle keep their lines and length; text of
the set that cannot be attributed to the project is one plain line cut at 2000
characters, and an id or path an agent passes back loses only line breaks,
controls, bidi and TAG characters, as does a vocabulary name; a mounted bundle's
vocabulary descriptions and guidance are flattened), so a hostile key cannot carry a bidi override, a TAG character or a line
break into the agent's context. Concept text is not rewritten; the server instructions
call it data.

**The set is resolved on every call.** A call resolves the set, chooses one bundle
and loads that bundle alone; only calls that follow references load the others. The
seam is `internal/servedSet.ts`, so a cache can later replace it without touching a
tool.

## Alternatives rejected

- **Qualified ids and one flat namespace.** Rejected for the reason above: a name in
  a reference is not a bundle's name in the set.
- **A cached set with a file watcher.** Faster on a large set, but it gives the
  server long-lived state over untrusted checkouts and a new class of stale answers.
  It is the expected later step, once the per-call path has had its kinks worked out;
  a single call must always be able to resolve on its own (a cold start, a cache
  miss, a changed config), so the cache will sit in front of the per-call path.
- **Shelling out to the CLI.** Identical output for free, but a process per call and
  no typed refusals.
- **Resources for mounted bundles.** They are reached through tools only.

## Consequences

Every call runs `resolveBundleSet`, which runs git per checkout; that cost is
accepted for this piece. `resources.listChanged` is advertised on all three protocol
versions, the two stateful ones deliver the notification, and the stateless
2026-07-28 adapter over stdio does not, so such a client sees a change by
listing again. The language server now serves the set too ([The language server serves
every present bundle](lsp-one-bundle-per-document.md)); the VS Code extension shows every
declared bundle in its explorer ([VS Code Extension](../modules/vscode-extension.md)).

## Cost

Measured by a probe that starts the server over the test harness on the
`mounted-set` fixture (an own bundle, two mounted bundles, one not mounted, one
invalid) and times 20 calls after one warm-up, on one developer laptop, on
2026-12-04. Medians, from two runs:

| Call | Median |
| --- | --- |
| `get_concept` | 31 ms |
| `list_bundles` | 39 to 44 ms |
| `validate_bundle` with `all: true` | 88 to 92 ms |
| `resources/read` of one concept | 27 to 32 ms |

A `resources/read` now loads the project's own bundle on every read. These are numbers for a
small fixture on one machine, not a budget; they are the baseline for the cache
decision. The same call on this repository with the sandbox mounted was not timed.
