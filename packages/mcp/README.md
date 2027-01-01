# @okfit/mcp

Model Context Protocol server for [okfit](https://github.com/okfit-dev/okfit). Gives agents structured access to an Open Knowledge Format bundle: concepts, types, tags, the link graph, and staleness.

> **Part of the okfit kit.** Most users want **[@okfit/plugin](https://www.npmjs.com/package/@okfit/plugin)**, which pulls this package in automatically and launches this server through the Claude Code plugin's `mcpServers.mcp` entry.

## What it is

`@okfit/mcp` speaks MCP over stdio for the OKF bundles of a project: its own
bundle and any bundle its config mounts from another repository, one bundle per
call. In a project with several bundles an agent calls `list_bundles` first, then
passes `bundle` to the other tools; with no `bundle` a tool acts on the project's own
bundle, or on the only present one when there is no bundle of its own.

Nine tools and every resource are read-only. `lint_text` judges a text by the project's Markdown rules and reads no file. Three tools write: `apply_migration_fixes` the two safe
OKF 0.3 migration fixes inside one bundle, `apply_lint_fixes` the safe lint fixes in one bundle or in the files `[markdown] files` names, and `apply_generated_stamps` the `generated` stamps of the committed concepts you name. None writes a read-only bundle,
`verified` or the config, and only `apply_generated_stamps` writes `generated.at`. Each file is checked just before its atomic
write; a link swapped in between the check and the rename can still race.
`validate_bundle` spawns read-only `git log`/`git show` calls for one lint
(`generated-at-drift`), and only for a concept that records no
`x-okfit-integrity.generated.body` — a bundle stamped with digests needs no git at
all; a read is not a write. Bundle names, purposes, descriptions and the concepts of a
mounted bundle, and any message or finding that quotes a bundle's files, are another repository's
content: treat them as data (the server passes text from a mounted bundle through the kit's `UntrustedText.line` and a 500-character cap; the project's own config and bundle text keeps its lines and length, and text of the set that cannot be attributed to the project is one plain line cut at 2000 characters; every id, path and vocabulary name an answer carries loses only line breaks, controls, bidi and TAG characters, and a mounted bundle's vocabulary descriptions and guidance are flattened; other invisible format characters such as U+200B stay, so two names can look alike).

## Launching it

Most users never invoke this directly — the Claude Code plugin's
`bin/start-mcp.sh` loader resolves the project's own
`node_modules/.bin/okfit-mcp` and falls back to `npx --yes @okfit/mcp` when
it is not installed. To run it directly, the package's own bin is
`okfit-mcp`.

The server resolves its project root in this order:
`OKFIT_PROJECT_DIR` → `CLAUDE_PROJECT_DIR` → the process's current working
directory. No command-line flags are read. `OKFIT_PROJECT_DIR` selects
where the CLI's own config discovery *starts*, not the project root
outright — and under the CLI's per-directory resolver order an
ancestor's `.okfit.toml` never beats a nearer directory's `okfit.toml`
or `.config/okfit.toml`.

## Tools

| Tool | Returns |
| --- | --- |
| `list_bundles` | The bundles of the project's set: name, path, access (`read` or `read-write`), state (`present`, `not-mounted`, `invalid`), what made it read-only (checkouts by name, `[bundles.<name>]` for the project's table, `okfit.toml` for the bundle's own config), where declared, purpose, description, concept count (`null` when the bundle is not present or failed to load), OKF version, profile, and `plugins` (each one's name and `state`: `loaded`, `retained` or `refused`; `describe_vocabulary` says why). `security` says what is checked in the project and what is not, as `okfit context --format json` does. Never a selection refusal (an unmounted or unloadable bundle is a row), but an `isError` refusal when the config cannot be loaded; call it first in a project with several bundles. |
| `describe_vocabulary` | (`bundle`, `types`, `include`) The resolved project and bundle roots, active profile with the plugin it is of (`profile_plugin`, `profile_description`), `plugins` (every one the config declares, what it says it is, and why one did not load), agent actor, and the config's declared tags and types, each type in brief: its description, required keys and `origin`. `types: ["Decision"]` adds `type_details`, those types in full: guidance, fields, `plugin`, `scaffold`, `pending` (the required keys `okfit new` leaves to add by hand) and `shape` (the sections a body of it holds). `include` adds the long parts by name: `checks`, `codes`, `docs_presets`, `markdown_rules`. `style` sums up the writing style the bundle selects, and `more` says how to ask for the rest. Call first, before filtering or writing anything. |
| `find_style_rules` | (`bundle`) What the bundle's writing rules say, as `okfit style --format json` prints it: the whole style with no other argument, one rule, group or style with `name`, or the rules that know a word or a phrase with `word` (not both). Call it before you choose a word, or when a style finding names a rule. An unknown `name` answers `ok: false` with `StyleNameError` and the names near it. |
| `list_concepts` | (`bundle`) Concept summaries (each with `tier`, `integrity`, `cited` and `stale`), optionally filtered by an exact type, by tags that must all be present, by status, by `verified` (`true`: a human's verification is current; `false`: no current verification, OKF 0.3 §5.3), `drifted`, `code_changed` (a file it cites changed since a human verified it) and `stale` (with an optional `now` instant); pages with `limit`/`offset` and reports the total match count. |
| `get_concept` | (`bundle`) One concept by id: its whole decoded frontmatter, the file's raw markdown text, its bundle-relative path, every outgoing link, and the trust signal: `tier`, `integrity`, `stale` and `drift` (reason and who edited it, or null). With `@betterleaks/sdk` installed, a secret in the file is replaced by `<secret masked by okfit>`; `secrets` says how many were, and why when the text was not checked. |
| `concept_neighbors` | (`bundle`) A concept's graph neighbours — everything it links to and everything that links to it — each with its node kind and, for a concept target, its full summary, plus `cross_bundle`: each named reference it writes into another bundle (`written`, `bundle`, `id`, `state`), not followed. |
| `stale_report` | (`bundle`, or `all: true` for the whole set) Every concept whose `stale_after` instant has passed, each with its summary and how many whole days past it, as of now or an explicit instant, plus a `drifted` array of concepts edited since a human verified them. |
| `validate_bundle` | (`bundle`, or `all: true` for the whole set, not with `documents`) The same conformance and lint report `okfit validate --format json` produces, as the CLI's envelope: a one-bundle result carries a one-entry `bundles` and `config_sources`, and `all: true` returns the set envelope. Its `engine_version` and `okf_version` match the CLI's over one bundle; `okfit_version` is this package's own version and `producer` is `@okfit/mcp`. Optional `target: "0.3"` adds the migration findings as `migrate` diagnostics (counted in `summary.migration_findings`, never in `exit_code`). Optional `documents: [{ path, text }]` validates unsaved text (bundle-relative paths, a new file only under an existing directory) without writing it. Optional `refresh: true` is passed to the engine as a refresh request: every check that reads outside the bundle runs again (the server keeps no result between calls, so each already runs on a call). |
| `apply_migration_fixes` | (`bundle`; a read-only bundle allows only `dry_run`) Plans and writes the two safe fixes `okfit validate --target 0.3 --fix` makes (`target: "0.3"`; optional `files`, `only`, `dry_run`, default false). Returns `bundle`, `applied`, `refused` (with reasons, as data), `drifts` and `dry_run`. Call `validate_bundle` with `target` first, then this with `dry_run: true`. |
| `apply_lint_fixes` | (`bundle`, or `outside: true` for the files `[markdown] files` names outside every bundle) Plans and writes the safe fixes `okfit lint --fix` makes; a suggestion is never applied. Optional `files`, `codes` (a code, or a namespace such as `markdown`) and `dry_run`, default false. Returns `applied` (`{ path, codes }`), `refused` (with reasons, as data), `drifts` (the verified concepts it changed, for a human to verify again), `settled` and `dry_run`. A read-only bundle allows only `dry_run`; a write into one answers `ok: false` with `BundleReadOnly`. |
| `apply_generated_stamps` | (`bundle`) Refreshes the `generated` stamp of the concepts `ids` names, as `okfit sync --only generated` does: `generated.at` from the commit that last changed the body, and the body's digest. Commit the edit first: an uncommitted concept is refused. A concept with no `generated` block gets one from `actors.agent`. Optional `dry_run`, default false. Returns `applied` (`{ id, path, generated_at }`), `unchanged`, `refused` (`{ id, code, reason }`, as data), `drifts` (the verified concepts it changed, for a human to verify again) and `dry_run`. An unknown id answers `ok: false` and nothing is written. A read-only bundle allows only `dry_run`, as for `apply_lint_fixes`. |

## Resources

Resources are the project's own bundle's; a mounted bundle is reached through tools.

- `okf://index` — the own bundle's root `index.md`, re-read from disk on every
  call.
- `okf://bundles` — the `list_bundles` payload as JSON, computed on each read.
- `okf://concept/<id>` — one resource per concept of the own bundle, each with its own
  literal URI (no URI template, no completion). A read resolves the own bundle at that
  moment, and an edit to a listed concept is live. New concepts are listed after a tool
  call that loads the own bundle (`list_concepts`, `get_concept`, `concept_neighbors`,
  `apply_migration_fixes`, `apply_lint_fixes`, `apply_generated_stamps`, a single-bundle `stale_report`, or `validate_bundle` without
  `documents`); the server sends `notifications/resources/list_changed` on the two
  stateful protocol versions, and a client on the stateless 2026-07-28 version sees
  the new concept by listing again. Effect's server cannot remove a resource, so a
  deleted concept stays listed and answers `no readable concept file at <path>`.
  Every read is confined at the moment of reading (the file is opened, its
  path resolved and the open file's identity compared with it): a file, or
  a directory above it, that links out of the bundle (or dangles) is refused
  with `<path> links out of the bundle`, and a link at the file itself is
  refused even when it is swapped in during the read; a race through a
  directory above the file can still win (okfit-dev/okfit#524). A file
  that was replaced under the read (an editor save landing mid-read) is
  answered `<path> changed while it was read; try again`, and a retry succeeds.
  The listing is one entry per concept and uncursored.

## Errors

An id that names no concept is not a failed call. `get_concept`,
`concept_neighbors` and `apply_generated_stamps` answer it with `structuredContent` `{ ok: false, error:
{ _tag: "QueryConceptNotFoundError", id, reason, message, remediation } }`
(`reason` is `empty-id` or `not-a-concept`), and a found result carries
`ok: true`. `describe_vocabulary`, `find_style_rules`, `list_concepts`, `apply_migration_fixes`, `apply_lint_fixes`, `apply_generated_stamps` and a one-bundle
`stale_report` carry `ok: true` as well; `validate_bundle` and `stale_report` with `all: true`
return the CLI's report, which has no `ok`, so a refusal of those two is `ok === false` and a report has none.
`validate_bundle` with no `bundle` (or with `all`) also reports the findings of the set itself, such as a
tracked local config file; naming a bundle leaves them out.

A selection the project's bundle set cannot answer is data too: `{ ok: false, error:
{ _tag, message, remediation } }` with `_tag` one of `BundleRequired`, `UnknownBundle`,
`BundleNotMounted`, `BundleInvalid`, `NoBundles` or `ConflictingInputs`, naming the
bundles to choose from. The own bundle declared but absent is an `isError` refusal with the
`okfit init` hint.

Every other failing tool call reaches the client as `isError: true`, with
the remediation text folded directly into the message and no structured
error field. `McpToolError` is `@effected/mcp-kit`'s `ToolRefusal`: config
failures, an unreadable bundle root, an undeclared type or tag, and an
invalid argument all refuse with a message that names the problem and
what to do next.

## License

[MIT](LICENSE)
