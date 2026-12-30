---
type: Decision
title: A missing mount is not mounted, never an error, and a set with no bundle of its own has no bundle to serve
description: A declared bundle that is absent, empty or has no okfit.toml is not mounted, listed with that state, and never changes an exit code; a config that describes a set with no bundle of its own makes okfit context report null bundle fields, makes the language server refuse to serve (the MCP server serves the set), and the plugin hooks list the bundles.
tags:
  - architecture
  - compat
sources:
  - resource: ../../packages/engine/src/config/set.ts
    title: describesOwnBundle and the not-mounted state.
  - resource: ../../packages/engine/src/render/context.ts
    title: The nullable bundle_root and index_path of the context envelope.
  - resource: ../../packages/mcp/src/internal/servedSet.ts
    title: How the MCP server serves a set with no bundle of its own.
  - resource: ../../packages/lsp/src/session/registry.ts
    title: The language server's no-own-bundle handling.
  - resource: ../../plugin/hooks/session-start/orientation.sh
    title: The session hook for a set with no bundle of its own.
  - resource: ../../plugin/hooks/post-tool-use/validate.sh
    title: The validate hook over a set.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: a603315e3512f560
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 542a07422272bbb7
    resources:
      '../../packages/engine/src/config/set.ts': bb07e116be7e1efe
      '../../packages/engine/src/render/context.ts': ba6dc3ccff326344
      '../../packages/mcp/src/internal/servedSet.ts': 1c30eab29d6665bd
      '../../packages/lsp/src/session/registry.ts': 13825f003fdf7ee4
      '../../plugin/hooks/session-start/orientation.sh': 36e4e4fa9fba3c3b
      '../../plugin/hooks/post-tool-use/validate.sh': 96a498e2bdd59dc4
verified:
  - by: human:spencer
    at: 2026-11-30T20:02:40Z
  - by: human:spencer
    at: 2026-12-04T20:26:31Z
  - by: human:spencer
    at: 2026-12-05T23:44:28Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-27T12:59:52Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# A missing mount is not mounted, never an error, and a set with no bundle of its own has no bundle to serve

## Context

A repository checked out without its mounts must still work: a private bundle is
absent in a public clone, a submodule is not initialized in CI. A knowledge
repository's own root config describes bundles and has no bundle of its own, so
every front end that assumed "the `[bundle]` bundle" needs an answer.

## Decision

**A bundle that is not there is "not mounted".** A declared bundle whose
directory is absent or empty, or that holds files but has no `okfit.toml` and is not [the bundle a code repository's own config names](config-authority.md), has
state `not-mounted`. It is listed with that state and the reason (a `bundles` entry with `reason`, a `bundle
<name> (<path>): not mounted: <reason>` line) and nothing else is reported about it. It
never changes an exit code. A managed checkout that `okfit bundles mount` cannot reach because the remote refuses access is `unavailable`, exit `0`, and leaves its bundles not mounted (see [mount pins](mount-pins.md)). A project that declares only its own
`[bundle]` and whose root is missing keeps today's failure naming the root,
because nothing declared a set, so nothing is optional. One that declares no bundle at all, with nothing at the default path, has nothing missing: `okfit validate` over it exits `0`. A named reference whose
root is absent is `reference-not-mounted` (see [A reference to another bundle or
to code is name:path](named-references.md)).

**Every "not mounted" says why.** The reasons are that nothing is at the path, that the directory is empty, that it holds no `okfit.toml` (with the config names okfit looked for, in a checkout), and that the checkout's own `[bundle_set]` does not discover it. A checkout that is present and gives no bundle says so too, in `okfit bundles`, `okfit bundles add` and `okfit context`. A mount that silently did nothing looked the same as one that had not been made.

**A bundle a checkout's link leads out of is not "not mounted": it is there,
and hostile.** Under the one boundary rule (a symbolic link that physically
lives inside a declared checkout may not lead outside that checkout; a symbolic
link that lives anywhere else belongs to the consumer and is followed), a
bundle whose path goes through such a link is `invalid` with one
`bundle-config-invalid` finding, and a checkout whose own path does is
`invalid`, contributes no bundles and carries one set-level finding (see
[per-bundle-project-root](per-bundle-project-root.md)). A run over every bundle
reports it and keeps the report commands' exit 0 (a finding of the set itself,
such as a checkout whose bundles could not be resolved, is printed by every set
command and counts toward `sync` and `stale`'s exit, as `validate`'s); a command that names it with
`--bundle` (`stale`, `graph`, `query list`, `context`, as `validate` and `sync`
already did) prints its finding and exits with the code that finding's severity
gives. A named bundle that is merely not mounted keeps exit 0 with its note.

**A set with no bundle of its own.** A config has a bundle of its own when it
has a `[bundle]` table, or declares no `[bundles]`, `[checkouts]` or
`[bundle_set]` at all (the default `okf` path then applies). One that declares a
set and no `[bundle]` has none. For it:

- `okfit context` reports `bundle_root: null`, `index_path: null` and
  `index_exists: false`, with `profile`, `profile_requested` and `trust` null and
  `types` and `tags` empty, never the first declared bundle; `bundles` lists
  them. Text output says the project declares a bundle set with no bundle of its
  own and lists the bundles. The two fields widen from string to string or null,
  a value existing projects never see.
- **The MCP server** serves the set: with no bundle of its own, a call that omits
  `bundle` acts on the only present bundle, and with several it is answered with
  a `BundleRequired` refusal as data listing the names (see [The MCP server serves
  the bundle set one bundle per call](mcp-one-bundle-per-call.md)). It never falls
  back to the default `okf/` the config no longer implies.
- **The language server** logs the same reason once per folder and serves no
  session and no diagnostics for it.
- **The session hook** prints "this project declares a bundle set and no bundle
  of its own", the config path and the declared bundles by name, state, access
  and path, never a path as a bundle root.
- **The validate hook** validates an edited file that lies inside any present
  declared bundle (it reads the list from `okfit context` and lets `okfit
  validate <file>` resolve the holder), notes a read-only bundle, and is a no-op
  for a file in no present bundle and for a shell write. A project that has a
  bundle of its own gets the same for an edit outside it, in a mounted bundle;
  an edit inside the project's own bundle takes the one-bundle path unchanged.

## Alternatives rejected

Failing when a mount is absent would break every checkout without the mounts and
the public-repository case. Pointing `bundle_root` at the first declared bundle
would orient an agent on someone else's bundle. Serving the first bundle from MCP
and the language server was rejected for the same reason; the MCP server now serves
every bundle, one per call, and the language server is the next piece of slice 4.

## Consequences

A typed consumer of the context envelope must accept null in two fields. The
language server (not the VS Code extension's views) serves every present bundle of
the set (see [The language server serves every present bundle](lsp-one-bundle-per-document.md)).
