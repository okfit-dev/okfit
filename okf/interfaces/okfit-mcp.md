---
type: Interface
title: okfit-mcp — MCP tool and resource contract
description: The okfit-mcp server's nine read-only tools and three write tools (the safe OKF migration fixes, the safe lint fixes and the generated stamps), each acting on one bundle of the project's set, its three resource kinds, the bundle refusals answered as data and the McpToolError union.
x-okfit-kind: mcp
resource: ../../packages/mcp/src
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
tags:
  - architecture
verified:
  - by: human:spencer
    at: 2026-09-24T00:18:14.360Z
  - by: human:spencer
    at: 2026-10-11T15:55:11Z
  - by: human:spencer
    at: 2026-10-11T22:01:13Z
  - by: human:spencer
    at: 2026-10-27T16:43:32Z
  - by: human:spencer
    at: 2026-11-02T19:15:49Z
  - by: human:spencer
    at: 2026-11-05T22:58:34Z
  - by: human:spencer
    at: 2026-11-24T02:55:14Z
  - by: human:spencer
    at: 2026-11-24T06:53:02Z
  - by: human:spencer
    at: 2026-11-24T22:21:07Z
  - by: human:spencer
    at: 2026-11-26T06:31:53Z
  - by: human:spencer
    at: 2026-11-27T22:16:13Z
  - by: human:spencer
    at: 2026-11-28T19:32:10Z
  - by: human:spencer
    at: 2026-11-28T19:47:25Z
  - by: human:spencer
    at: 2026-11-30T20:00:57Z
  - by: human:spencer
    at: 2026-12-04T20:26:32Z
  - by: human:spencer
    at: 2026-12-04T21:30:43Z
  - by: human:spencer
    at: 2026-12-05T23:43:54Z
  - by: human:spencer
    at: 2026-12-11T05:46:12Z
  - by: human:spencer
    at: 2026-12-13T19:27:27Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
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
    at: 2026-12-29T14:03:46Z
  - by: human:spencer
    at: 2026-12-30T16:15:30Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
x-okfit-integrity:
  generated:
    body: f7bce98bffabe5b9
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 28d35a1af247d935
---

# okfit-mcp — MCP tool and resource contract

## Tools

Twelve tools, `list_bundles` first: nine that only read and three that write. Every tool but `list_bundles` takes an optional `bundle`
(a bundle name from the project's set) and acts on exactly that bundle; the table
lists each tool's other arguments.

| Tool | Returns | Key argument/filter | Primary failure mode |
| --- | --- | --- | --- |
| `list_bundles` | The project's bundles, in declaration order, as `{ project_root, own, bundles, security }`: `security` is the object `okfit context` prints, [what is checked in the project and what is not](cli-commands.md#what-is-checked-and-what-is-not), with `OKFIT_HOOKS` read from the server's own environment. Each row has `name`, `path`, `access` (`read` or `read-write`), `state` (`present`, `not-mounted` or `invalid`), `declared_in`, `purpose`, `description`, `concepts`, `okf_version`, `profile`, `plugins` (`{ name, state }` for each plugin of the bundle, `state` being `loaded`, `retained` or `refused`; `describe_vocabulary` gives the reason), `private: true` when the config marks the bundle private (absent otherwise) and, when it is read-only, `read_only_by`: the checkouts that made it so by name, `[bundles.<name>]` for the project's own table, `okfit.toml` for [the bundle's own config](../decisions/bundle-access.md) and `code repository` for a mounted code repository's own bundle. A `not-mounted` row has `reason`, one clause that says why. `concepts` is `null` for a bundle that is not present or failed to load (the CLI's JSON reports `0` for a not-present one). A present bundle that failed to load has `error`, the reason as one plain line of at most 500 characters; no other row has it. `purpose` and `description` are another repository's text: cut to 500 characters and plain, so an ANSI sequence leaves visible text such as `[31m`. The same payload as `okf://bundles`. | none | a refusal only when the config cannot be loaded; a bundle that is not mounted or fails to load is a row, never a refusal |
| `describe_vocabulary` | `ok: true`, the chosen bundle (`bundle`), the resolved project and bundle roots, active profile with `profile_plugin` (the plugin it is of) and `profile_description`, `plugins` (each plugin of the bundle as `{ name, origin, declared_as, version, state, reason }`, as [`okfit context` prints them](cli-commands.md#okfit-context); `reason` says why one did not load), configured agent actor, the config's declared type and tag vocabulary (each type with its `origin`, its `plugin` and its `scaffold`, how `okfit new` makes a concept of it, or `scaffold_error`, its `pending`, the required keys `okfit new` leaves out when it is given the required options alone (an empty list for none), and its `shape`, the sections a body of it holds, or `null`; each tag with its `origin` and `plugin`; the same fields `okfit context` prints), `codes` (core's lint codes, each with `owner: "core"`, and those of the plugins, each with its `owner` (the plugin's name), its default and its severity under the config), `docs_presets`, `style` (the selected writing style as [`okfit context`](cli-commands.md#okfit-context) prints it, with `lookup` naming `find_style_rules`; omitted when none is selected or the selected one cannot be used), `checks` (the checks that run on the bundle, those of its plugins included, each with `id`, `source` (an open string whose known values the output schema's description names; a client must accept one it does not know), `scope`, `codes`, `kind`, `severity`, `status` of `implemented`, `planned`, `unavailable`, `disabled-by-config`, `disabled-by-front-end` (which this server never gives, since it switches no check off) or `rule-code-disallowed`, `reason` (why, for an `unavailable` check only) and `requires`; `rule-code-disallowed` lists a module of the project's own Markdown rules, `markdown/<id>`, that was not imported because plugins are off, with the reason as a `markdown-rules-skipped` finding) and `config_states` (each config file the call read, `committed` or `rejected` with a reason; the server fails on a malformed config, so every config file is `committed`; a plugin's module whose current text was refused is listed `rejected` with tier `plugin`, its path and the reason). Every name (type, tag, field, required or pending field, allowed value) is shown with line breaks, control characters, bidi controls and TAG characters removed (a legitimate name is unchanged, with two exceptions: the direction marks U+200E, U+200F and U+061C, and the TAG sequence of a subdivision flag emoji, are removed too); a mounted bundle's descriptions (a scaffold option's included) and the headings and aliases of its shapes are one plain line of at most 500 characters and its guidance one plain line of at most 2000, while the project's own config prose stays as written. What a plugin says (its version, a profile's `description`, a code's description, a scaffold option's description, a section's heading and aliases) is one plain line of at most 500 characters whichever bundle it is shown for. Known limit: the removal keeps other invisible format characters (U+200B, U+2060, U+FEFF, U+00AD, ZWJ and ZWNJ), so two names can look alike and differ. | `bundle` | a refusal when config resolution fails; it still answers for an own bundle that is declared but absent |
| `find_style_rules` | What the bundle's [writing-style rules](okfit-config-schema.md#bundle-style) say: `ok: true`, `bundle`, `project_root`, `bundle_root` and the keys of the envelope [`okfit style --format json`](cli-commands.md#okfit-style) prints. With no argument it gives the whole style, with `name` one rule, group or style, and with `word` the rules that know that word or phrase. It checks no text and runs no examples | `bundle`, `name`, `word` (at most 200 characters) | `StyleNameError` as data for a `name` that is unknown or that several have, with `reason` and `candidates`; `isError` for an empty or too long `word` |
| `list_concepts` | `ok: true`, concept summaries, paged, with a total match count. The `type` and `tags` filters accept a declared name as cleaned of line breaks, control characters, bidi controls and TAG characters (a legitimate name is unchanged, except for the direction marks and the TAG sequence of a flag emoji, which are removed), and the refusal for an undeclared one lists the declared names cleaned and says whose config declares them (this project's, or the mounted bundle's by its name). A declared name that is exactly the request wins. When two declared names clean to the request and neither is exact, the call is refused as ambiguous: the refusal names the first five declared names, each character the cleaning removes (a line break, a tab and a direction mark included, whatever letters stand beside it) written as a `<U+XXXX>` marker and every other character as written, and counts the rest, and says whose config declares them (this project's, or the mounted bundle's by its name). Its hint is to rename one key in that config, because a client reads only the cleaned name and cannot pass either one back; it suggests no tool, since `describe_vocabulary` shows the colliding names alike. Two legitimate configs can meet this refusal: two flag tags that differ only in their TAG sequence (England and Scotland both clean to the black flag), and right-to-left names that differ only by a direction mark. A summary's `type` and `tags` are cleaned the same way (the concept text itself stays as written), and a concept lists a tag once however many of its written tags give it (two that clean to one name, or the same tag written twice), so an agent can pass back what it read. Two limits follow from the filter comparing the type a concept's file writes: a concept whose undeclared hostile `type` cleans to a declared name is shown under that name and is not selected by filtering on it, and a colliding pair of declared names cannot be selected over MCP at all until one is renamed. | optional exact `type`, `tags` (AND), `status` (`draft`, `stable`, `deprecated` or `unknown`), `current` (`true` keeps draft and stable concepts and drops deprecated and unknown-status ones, intersected with `status`), `verified` (boolean: `true` is current, `false` is no current verification, tier unverified), `drifted`, `stale` (with optional `now`), `limit`/`offset` | a refusal for an undeclared type or tag |
| `get_concept` | `ok: true`, one concept's `bundle`, `type` and `tags` (cleaned of line breaks, control characters, bidi controls and TAG characters, like a vocabulary name) and whole decoded frontmatter (as written), raw markdown, bundle-relative path, trust `tier`, `integrity`, `stale`, `staleness`, `raw_status`, `drift` (`reason`, one of `content-changed`, `unbound`, `entry-superseded`, `actor-not-allowed`, `content-unhashable` or `verified-before-change`; `edited_by` and `edited_at` name the editor for `verified-before-change` and are `null` otherwise) when drifted, every outgoing link, and `replacement`: for a deprecated concept, the id of the current concept its `superseded_by` chain ends at, otherwise `null`. Secrets in it are [masked](#masked-secrets), and `secrets` says so. | `id` (tolerant: with or without a leading slash or trailing `.md`) | an `ok: false` `QueryConceptNotFoundError` outcome for an unknown or empty id, as data (see Errors) |
| `concept_neighbors` | `ok: true`, the `bundle` and a concept's graph neighbours — everything it links to and everything that links to it — each with node kind and, for a concept target, its full summary, plus `cross_bundle`: one entry per named reference the concept writes (`written`, `bundle`, `id`, `state`). The bundle a reference lands in is found by the reference root's location, never by name; an edge into another bundle is reported and not followed. | `id` | an `ok: false` `QueryConceptNotFoundError` outcome for an unknown or empty id, as data (see Errors) |
| `stale_report` | For one bundle: `ok: true`, the `bundle` and every concept whose `stale_after` instant has passed, each with its summary and days past, plus a `malformed` list (`{ id, stale_after }`, the value as written) of concepts whose `stale_after` cannot be read, which are never stale and never offered for re-verification, and a `drifted` list of the concepts edited since their verification. | optional `now` (ISO-8601, explicit offset); optional `all: true` (the set's stale envelope, the shape of `okfit stale --format json` over the set, which has no `ok`; not with `bundle`) | a refusal for an unparseable `now`, or when the config or bundle fails to load |
| `validate_bundle` | The same conformance and lint report `okfit validate --format json` produces, (including the `verified-drift` lint at its configured severity) as the CLI's envelope: a one-bundle result carries a one-entry `bundles` and `config_sources`, and runs under that bundle's own config with the references into the other bundles, so `reference-*` lints, `config-local-tracked`, `private-concept-named` and `checkout-unsettled` appear as they do in the CLI. With `all: true` it is the set envelope, each diagnostic naming its bundle. A [mounted code repository's own bundle](cli-commands.md#a-mounted-code-repository) then has its findings counted in `uncounted` only, and naming the bundle lists them. The findings of the set itself (a tracked local config file, a public file that names a private concept, a checkout with work left over, a checkout whose bundles could not be resolved) are added when no `bundle` is named or `all` is true, as `okfit validate` does, and left out when a `bundle` is named, as `--bundle` does. The envelope has no `ok`. A `file` is returned exactly as the engine reports it (the name an agent passes back) unless it holds a line break, a C0 or C1 control character, a bidi control (U+202A-U+202E, U+2066-U+2069, U+200E, U+200F, U+061C) or a TAG character (U+E0000-U+E007F), which are removed to nothing, with no whitespace collapsed or trimmed, so a no-break space or a ZWNJ in a name survives. A `message` of a finding in a mounted bundle is another repository's text: plain (invisible, bidi and TAG characters removed, line breaks to a space) and cut to 500 characters; a finding of the project's own bundle keeps its message as the engine wrote it, and a finding of the set itself (which can quote a mounted checkout's root config, so it is not attributable to the project) is one plain line cut at 2000 characters. Every id and path an answer carries from a bundle (concept `id` and `path`, link and neighbour ids, `root`, `bundle_root`, a bundle's `path`) goes through the same removal, for the own bundle and mounted ones alike, so a concept whose real name holds one of those characters cannot be addressed by the cleaned id. `engine_version` and `okf_version` match the CLI's over one bundle (`okf_version` is the version the bundle's root index declares, `null` when it declares none), while `okfit_version` is this package's own version, `producer` is `@okfit/mcp`, and `distribution` names the meta-package the server was launched through or is `null`. | optional `all: true` (every bundle of the set; refused with `bundle` or `documents`); optional `now`; optional `target` (only `"0.3"`: adds `source: "migrate"` diagnostics, counted in `summary.migration_findings` and never in `exit_code`, and the envelope carries `target`); optional `documents: [{ path, text }]` (bundle-relative posix `.md` paths) validated in place of disk, a not-yet-written file under an existing directory included, nothing written; optional `refresh: true`, passed to the engine event as a refresh request (every check that reads outside the bundle runs again; the server keeps no result between calls, so every such check already runs on a call, and the flag only marks the run as a refresh) | a bundle-selection refusal as data (`ConflictingInputs` for `all` with `bundle` or `documents`); an `isError` refusal for a document path that is absolute, escapes the bundle, is not `.md`, repeats, or sits under a directory that does not exist, and when the config cannot be loaded or a bundle fails to load |
| `lint_text` | The findings the project's `markdown/*` rules and `hard-wrapped-paragraph` have in a text the call gives, with no file read or written: `ok: true`, `bundle` (whose rules judged it, `null` outside every bundle), `path`, `rules_on` (with 0 nothing was judged), `total`, `fixable`, `diagnostics` (the first 200, as `validate_bundle` spells them) and `secrets` (`checked`, `masked`, `reason`). No front matter, link or secret check runs; a message quotes no secret found in the text ([the repository scope](../decisions/repository-scope.md)) | `text` (at most 262144 characters), `path` (at most 4096 characters, relative to the project root, or to the bundle's root with `bundle`; a path in a bundle takes that bundle's rules) | A text or path that is too long, a path that leaves its root and a text nested too deep to parse are `isError` refusals |
| `apply_migration_fixes` | The two safe `okfit validate --target 0.3 --fix` edits, planned and (unless `dry_run`) written: `ok: true`, `bundle`, `root` (the same as `bundle_root`), `target`, `applied` (`{ path, fixes }`), `refused` (each fix the engine declines, with its reason, worded for a tool and not the command line), `drifts` (concepts a human must re-verify) and `dry_run`. Never writes `generated.at`, `verified`, `x-okfit-integrity.verified` or the config; writes only inside the bundle and never through a link. Annotated not read-only, not destructive, idempotent, closed-world; calls run one at a time. A bundle with `access = "read"` is refused by the engine's own write guard unless `dry_run` is true. | required `target` (only `"0.3"`); optional `bundle`; optional `files` (concept ids or project-relative paths, default the whole bundle), `only` (`okf-version`, `root-relative-path`; default both), `dry_run` (default `false`) | a refusal for a `files` entry that names no bundle file, or a failure while planning (nothing was written) or writing (the message names the files already written; nothing is rolled back); a refused fix, including a file that is a link, links out or changed since the plan, is data in `refused`, not a failure |
| `apply_lint_fixes` | The safe fixes `okfit lint --fix` makes, planned and (unless `dry_run`) written: `ok: true`, `bundle` (`null` with `outside`), `applied` (`{ path, codes }`), `refused` (each file with a fix that was not written, with its codes and the reason), `drifts` (the verified concepts it changed, which a human must verify again), `settled` and `dry_run`. A suggestion is never applied. It acts on one bundle, or with `outside: true` on the files `[markdown] files` names outside every bundle and on no other file. Never writes `generated`, `verified`, a recorded digest or the config, and never through a link. Annotated as `apply_migration_fixes` is, and calls of the three run one at a time | optional `bundle`; optional `outside` (not with `bundle`); optional `files` (concept ids or project-relative paths; with `outside` project-relative paths), `codes` (codes, or a namespace such as `markdown`), `dry_run` (default `false`) | A read-only bundle, unless `dry_run` is true, is data: `ok: false` with `BundleReadOnly`. A `files` or `codes` entry that names nothing, `outside` in a project without `[markdown] files`, and a failure while planning or writing (the message names the files already written) are `isError` refusals |
| `apply_generated_stamps` | The `generated` stamps `okfit sync --only generated` writes, for the named concepts alone, planned and (unless `dry_run`) written: `ok: true`, `bundle`, `applied` (`{ id, path, generated_at }`, the stamp the file then has), `unchanged` (the ids whose stamp is of their text), `refused` (`{ id, code, reason }`; `code` is a [skip reason of sync](cli-commands.md#okfit-sync)), `drifts` (the verified concepts it wrote whose verification does not hold for them, which a human must verify again) and `dry_run`. `generated.at` is derived from git, so a concept whose edit is not committed is refused (`dirty`, `untracked`). A concept with no `generated` block gets one from `actors.agent`, and is refused (`generated-missing`) when none is configured. Never writes `verified`, a recorded verification or the config, and never through a link. Annotated as `apply_migration_fixes` is, and calls of the three run one at a time | required `ids` (concept ids); optional `bundle`, `dry_run` (default `false`) | Data, with nothing written: a read-only bundle, unless `dry_run` is true (`BundleReadOnly`), and an id that names no concept (`QueryConceptNotFoundError`). A git query that fails (a bundle in no repository) and a write that fails (the message names the files already written) are `isError` refusals |

**One bundle per call.** The server serves every bundle of the project's set, one per call. An omitted `bundle` means, for every tool but `lint_text` (which takes the bundle `path` lies in, or none), the project's own `[bundle]` bundle, even when others are present; with no own bundle and exactly one present bundle, that one. A config that describes a set and has no `[bundle]` table is served, not refused. Each success result names its bundle: a top-level `bundle` on every tool but `validate_bundle`, whose envelope carries the one-entry `bundles` the CLI prints. A bundle name is returned as it stands, uncleaned, because none can hold a control, bidi or TAG character (a refusal that quotes a mounted bundle's name still cleans and cuts it, as defence in depth): a declared, checkout-declared or discovered name is held to a lowercase letter then lowercase letters, digits or hyphens (two to 32 characters) by the config schema and the discovery rule, and the project's own bundle that sets no `bundle.name` takes its directory's base name with line breaks, control characters, bidi controls and TAG characters removed and everything else as it is (`Docs` and `my_okf` stay as they are). A directory name with nothing left once cleaned gives `okf`; a cleaned name equal to another entry's name fails the set as two entries with one name, as any two equal names do (the error names the project's own bundle as `[bundle] (named from its directory; ...)` and says to set `[bundle] name`), and `bundle.name` is the way out. A client that passes back the name it was shown reaches the bundle. See [The MCP server serves the bundle set one bundle per call](../decisions/mcp-one-bundle-per-call.md).

**Every answer names the root it was read from.** The server resolves its project once, when it starts, and takes no directory in a call. An agent that works in another git worktree of the same repository would otherwise take an answer about the first worktree for one about its own edits. `project_root` and `bundle_root`, both absolute, are on every result for one bundle: `describe_vocabulary`, `find_style_rules`, `list_concepts`, `get_concept`, `concept_neighbors`, `lint_text` (whose `bundle_root` is `null` for a text outside every bundle), `apply_migration_fixes`, `apply_lint_fixes` (`null` with `outside`), `apply_generated_stamps` and a one-bundle `stale_report`. They are also in the `error` of an id that names no concept, because a concept written in another worktree is not found in this one, and in that of a `name` that is no style rule. A refusal to choose a bundle has `project_root` only, and `ConflictingInputs`, which reads nothing, has neither. `list_bundles` has `project_root` and each row's path. The reports of `validate_bundle` and of `stale_report` with `all: true` name it in `root` and `bundles`, as the CLI's do. A caller that sees another root than its own runs `okfit validate` in its worktree.

**A selection the set cannot answer is data.** The call succeeds with `structuredContent` `{ ok: false, error: { _tag, message, remediation, ... } }`, `isError` unset, and `_tag` one of: `BundleRequired` (several bundles are present and none is the project's own; lists the names), `UnknownBundle` (the name is not in the set; lists the names), `BundleNotMounted` (declared, directory not there; the remediation names `okfit bundles mount`), `BundleInvalid` (present but refused by the resolver; carries its issue text, which quotes keys and paths from that bundle's files, so each issue is plain and cut to 500 characters, as is every other message an answer takes from a mounted bundle's files; the project's own config and own bundle keep their lines and full length, and a path a hint names loses only line breaks, controls, bidi and TAG characters), `NoBundles` (no bundle of the set is present) and `ConflictingInputs` (`all` with `bundle`, `all` with `documents`, `outside` with `bundle`, or `name` with `word`). `apply_lint_fixes` and `apply_generated_stamps` also answer `BundleReadOnly`. The project's own bundle declared but absent is not one of these: it is an `isError` refusal with the `okfit init` hint, except for `describe_vocabulary`, which still answers. A config the resolver cannot load stays an `isError` refusal too.

**Recognizing a result.** `describe_vocabulary`, `find_style_rules`, `list_concepts`, `get_concept`, `concept_neighbors`, `lint_text`, `apply_migration_fixes`, `apply_lint_fixes`, `apply_generated_stamps` and a one-bundle `stale_report` carry `ok: true` when they succeed and `ok: false` with `error` for a refusal as data. `validate_bundle` and `stale_report` with `all: true` return the report the CLI prints, which has no `ok`: a refusal of those two is recognized by `ok === false`, and a report has none. The served `outputSchema` of each tool that can refuse is the union of the result and the refusal member.

**Writes follow access.** `apply_migration_fixes`, `apply_lint_fixes` and `apply_generated_stamps` work on any selected bundle and refuse to write one whose `access` is `read`, whether a checkout, the project's table or the bundle's own config made it so (the remediation says which can be changed here); a dry run is allowed. The write stays confined to the selected bundle's root, or with `outside` to the project's. Edits to a mounted bundle travel through `okfit bundles submit`; no write tool submits. `describe_vocabulary` reports the resolved bundle root, never one from the context envelope's nullable field. A write that must read a file as text and finds it is not valid UTF-8 fails
with a message naming the file and writes nothing ([A file that is not valid UTF-8
is refused by name](../decisions/invalid-utf8-files.md)).

Why each write tool is a tool of its own, and what none of them writes: [The MCP server writes through one tool per kind of change, and only changes okfit can work out by itself](../decisions/mcp-writes-only-safe-fixes.md). Each atomic write is confined to the bundle root (a link at the file or below the root is refused, checked again before the temp file opens and just before the rename); a link swapped in between that last check and the rename call can still redirect the rename, because the filesystem names files by path (spencerbeggs/effected#1452).

Every concept summary carries `tier`, `integrity`, `stale` and `staleness` (`fresh`, `stale`, `unknown` or `malformed`), computed from the profile's `Trust.evaluate` whether or not the `verified-drift` lint is on, and `raw_status`: the `status` value as written when it is outside the vocabulary (so `status` is `unknown`), otherwise `null`. A `status` filter value of `unknown` selects those concepts. A summary also carries `cited`, the state of [the files the concept cites](integrity-frontmatter.md#how-it-is-checked): `none`, `unchanged`, `changed`, `not-checked` or `not-recorded`. `list_concepts` takes `code_changed: true` to keep the concepts with a changed file, and `get_concept` names those files in `cited_changed`.

`docs_presets` lists the resolved profile's docs-surface presets, each with `name`, `description`, `additive` and `surfaces` (`file`, `frontmatter`, `body`); the docs skills write those surfaces as Surface concepts. It is `[]` when the profile is `none` or unresolved.

### Masked secrets

`get_concept` and `okf://concept/<id>` put `<secret masked by okfit>` in place of each secret the
[`secrets` check](okfit-config-schema.md#secret-detected-and-the-betterleaks-config) would report in that file, at any level but
`off`. A bundle from another repository is scanned by the project's rules, so its own config and allow markers unmask nothing.
In the frontmatter the whole value on the line is masked. Every other field of `get_concept` is read again from the masked text,
so none can hold what `raw` hides. When the masked text no longer reads as a concept, `frontmatter` is `{}` and `type` and
`title` are the mask. When a secret has no exact place, one is still found after masking, or a frontmatter value holds one only once its escapes or
folded lines are decoded, `raw` is the mask alone.

`get_concept` carries `secrets`: `checked`, `masked` (how many) and `reason`, `null` when there is nothing to say. When
`checked` is `false` the text was returned as it is and may hold a secret. A resource read has no such field, so it adds a second
`text/plain` entry, `okf://concept/<id>#okfit-secrets`, when it masked something or could not check, and none otherwise.

The other tools, `okf://index` and the titles in `resources/list` are not masked: a title or a description they list is
returned as written. An agent that reads the
file itself sees the secret too. `okfit sync --staged` is what [keeps it out of a commit](cli-commands.md).

## Resources

Resources are the project's own bundle's, plus `okf://bundles`. A sole mounted bundle that the tools fall back to gets no resources: that would advertise another repository's content before the agent asked.

- `okf://index` — the project's own bundle's root `index.md`, read from disk on every
  request. With no own bundle it answers one sentence as the resource's text, a successful
  read: "This project has no bundle of its own. Read okf://bundles or call list_bundles, then
  pass a bundle name to the tools." It is text and not a JSON-RPC error on purpose: an error
  makes a client retry the read or hide the resource, where the text tells the agent what to
  do next. A root `index.md` that is a symbolic link out of the bundle, or
  dangling, is refused with `index.md links out of the bundle`, never read.
- `okf://bundles` — the `list_bundles` payload as JSON (mime type `application/json`), computed on each read.
- `okf://concept/<id>` — one resource per concept of the project's own bundle, each with its own
  literal URI; none when there is no own bundle. A read resolves the project's own bundle at read time, so a config edit
  that moves the project's own bundle moves every URI with it, and an edit to a listed concept's file is live. The list follows
  the project's own bundle without a restart: when `list_concepts`, `get_concept`, `concept_neighbors`, a
  single-bundle `stale_report`, `apply_migration_fixes`, `apply_lint_fixes`, `apply_generated_stamps` or `validate_bundle` (without `documents`) loads the project's own
  bundle, the list is made to match it: the ids it gained are added, the ids it lost are dropped and a changed title
  is renamed in place (the kit's `McpResourceSet`). A deleted concept leaves `resources/list` and its read answers
  as a URI that was never registered (`-32002` `Resource '<uri>' not found` on the two stateful revisions, `-32602`
  with `data.uri` on `2026-07-28`); put back, it is listed and readable again. Until a call reloads the bundle, a
  concept deleted meanwhile is still listed and its read answers `no readable concept file at <id>.md`, as does a
  file that is no longer a concept. All three protocol versions
  advertise `resources.listChanged: true`; the two stateful ones (`2025-11-25`, `2025-06-18`) deliver
  `notifications/resources/list_changed` when the list changed (none when it did not), and the stateless `2026-07-28` one does not over
  stdio, so such a client sees a change only by listing again. Every read is confined at the moment of reading:
  the file is opened, its path resolved (a link at the file or at any
  directory above it that leads out of the bundle, or dangles, is refused),
  and the open file's identity compared with the resolved path's. A link at
  the file itself is refused even when it is swapped in during the read; a
  race through a directory above the file cannot win on Linux (the open file's true path must lie under the root) and can still win on other platforms (okfit-dev/okfit#524).
  The refusal is `<path> links out of the bundle` (the path bundle-relative,
  for example `metrics/revenue.md`) and the outside file is not read. A file
  that was replaced under the read is answered
  `"<path>" changed while it was read; try again`, a transient failure, never
  labelled a link; a file that was removed answers
  `no readable concept file at <path>`. An editor save landing mid-read is
  refused this way, and asking again succeeds. A link that stays inside the bundle is served, and so is a
  hard link to a file under the root (OKF 0.3 section 3.2). `okf://index` is
  read the same way.

The contents entry of `okf://index` and of `okf://concept/<id>` carries `project_root` and `bundle_root` in its `_meta`, beside the text and not in it; `bundle_root` is `null` when the project has no bundle of its own. A client decides whether it shows `_meta` to the model, so an agent that must know calls a tool. `okf://bundles` has `project_root` in its JSON.

The bundle root is resolved wherever `okf/` points at each read, so a root
replaced by a link after boot is followed, and the tools and resources
agree on it. A resource read that fails (a refused link, or a concept file
that is gone) names the bundle-relative path, and its message ends with the roots it was made for, `(project_root: <path>, bundle_root: <path>)`, `none` for a project with no bundle of its own. That is the one place it names an absolute path; a config that does not load leaves the roots out. A URI that names no listed concept is answered by the MCP library, `Resource '<uri>' not found`, with no root: `get_concept` says where it looked.

The concept and index resources declare mime type `text/markdown`. Their descriptions
carry no trust state, since a snapshot of drift taken at registration would mislead later in the session.

## Errors

Two channels, split the way `@effected/mcp-kit` splits them.

**An id that names no concept is an expected outcome, not a failed call.**
`get_concept` and `concept_neighbors` answer it on the success channel
(`isError` unset) with `@effected/mcp-kit`'s `ToolOutcome` envelope:
`structuredContent` is `{ ok: false, error: { _tag:
"QueryConceptNotFoundError", id, reason, project_root, bundle_root, message, remediation } }`, where
`reason` is `"empty-id"`, `"not-a-concept"` or `"changed-during-read"` and
`remediation` names `list_concepts` (for the first two). A concept whose file
changed while the bundle was read (an editor save landing mid-read) is answered
with reason `changed-during-read` and the message
`"<path>" changed while it was read; try again`, never `no concept`: call the
tool again and it succeeds. A found result carries `ok: true` beside its fields, so a
caller discriminates on `ok`. The served `outputSchema` is the union of
the two, with the failure member under `$defs/GetConceptError` for `get_concept` and `$defs/ConceptNeighborsError` for `concept_neighbors`, each also holding the bundle refusals.

**A `name` that `find_style_rules` does not know is data too.** The answer is `{ ok: false, error: { _tag: "StyleNameError", name, reason, candidates, project_root, bundle_root, message, remediation } }`. `reason` is `unknown`, with the names that are near it in `candidates`, or `ambiguous`, with the names that it could mean. A word that no rule knows is a found result with no `hits`.

**Everything else is a declared refusal, except the bundle-selection refusals above and what a write tool refuses, which are data.** `McpToolError` is
`@effected/mcp-kit`'s `ToolRefusal`, every tool's declared failure schema. A
refusal covers config discovery, parsing or validation failing, an
unreadable bundle root, a type or tag the config does not declare (the
message lists the valid names), and a tool argument that is structurally
fine but semantically invalid (a `now` without an offset, a document path
outside the bundle). It reaches the client as `isError: true`, with the
remediation hint folded directly into `content[0].text` and no
`structuredContent`; there is no per-failure tag, so a caller reads the
message.

**A resource failure is a JSON-RPC error, not `isError`.** `resources/read`
has no tool-result shape: a refused or unreadable concept or index resource
answers with a JSON-RPC `error` response, and the message carries the reason. The one
exception is `okf://index` in a project with no bundle of its own, which is not a failure and
reads as the sentence above.

## Crash policy

The bin installs crash guards (`McpGuard.run`, policy `exitBeforeConnect` for
both `uncaughtException` and `unhandledRejection`) before it loads the server.
A stray crash once the server is serving is logged to stderr and the server
keeps answering: every tool reloads the bundle per call and a write tool
writes each file atomically, so there is no state to corrupt. A crash before the server is serving, or a load
that rejects, exits `1`. Every report on stderr starts with the label
`okfit-mcp:` (`okfit-mcp: uncaughtException (...)`,
`okfit-mcp: unhandledRejection: ...`, `okfit-mcp: startup failed: ...`).
Stdin EOF is a clean exit `0`.

## Strict input and malformed-frame recovery

Every served tool's `inputSchema` is closed: `additionalProperties: false`
at every object node. A call carrying an argument the schema does not
accept fails with a JSON-RPC `InvalidParams` (`-32602`) or, on a revision
that surfaces tool failures as an `isError` result instead (see the
Errors section above), an `isError: true` result -- either way naming
every unknown key path at every depth in one message, plus the accepted
params at that level, rather than only the first excess key.

Below the tool layer, the transport itself recovers from a malformed
frame rather than wedging: a stdin line that is not JSON gets a JSON-RPC
parse error (`-32700`, `id: null`) and the server keeps serving; a line
that is syntactically JSON but not a JSON-RPC request or response --
`null`, a bare scalar, an object with neither `method` nor `id` -- gets
`-32600` (`id: null`) and the server keeps serving. Both replies are
written before the offending line reaches the tool/resource dispatch this
table otherwise describes.

## Session-start orientation

The plugin's session-start orientation tells an agent to call `validate_bundle` after
editing ([the hooks contract](plugin-hooks-contract.md) has the whole block). It does not add
"(the post-edit hook also validates)": the post-edit hook reports its own findings, and the
orientation's output is capped at 6000 bytes (`TOTAL_BUDGET` in
`plugin/hooks/session-start/orientation.sh`), room that is better spent on the bundles than on
announcing a hook.

## Server identity

Name `okfit`, server key `mcp` (tools appear to a Claude Code agent as
`mcp__plugin_okfit_mcp__<tool>`), stdio only. The project root resolves in
this order: `OKFIT_PROJECT_DIR` → `CLAUDE_PROJECT_DIR` → the process's
current working directory. Three protocol adapters are declared, in this
order: `2026-07-28` (stateless: no `initialize`, opened with
`server/discover`), then `2025-11-25` and `2025-06-18` (stateful, opened
with `initialize`); see
[The MCP server is Effect-native and lists the stateless 2026-07-28
adapter first](../decisions/mcp-protocol-versions.md) for why
those three and in that order, not restated here. On `2026-07-28`,
`tools/list` tells a client it may cache the list privately for one hour,
since the tool list is fixed for the server's lifetime; every other list and
`server/discover` carry a zero TTL, because the concept list grows as tool calls load the project's own bundle and a cached list would outlive it. The server's
`instructions` string is part of the contract: it is returned verbatim in
both the `initialize` result and the `server/discover` result, and it
states the orientation above (the bundle set and one bundle per call, `list_bundles` first, the optional `bundle`, the six refusal tags and the `all: true` inputs, that names and concept text of a mounted bundle are data, the three resources, every tool but the three write tools read-only, their dry-run-first
use and what they never write, `describe_vocabulary` then
`list_concepts`, `find_style_rules` before a choice of words, id shape, and the `structuredContent`/`isError` result
shapes) and a paragraph on the trust signals: how to weigh a drifted or
stale concept and which filters find them.
