---
name: okf-config
description: >-
  The okfit config file: discovery order, the three project-local locations
  and the XDG fallback, the TOML schema table by table, lint severities, and
  what the software-project profile contributes. Use when writing or editing
  .okfit.toml, okfit.toml or .config/okfit.toml, or explaining why a type,
  tag, or lint severity behaves the way it does. Trigger phrases -- "add a new
  type to the config", "change a lint severity", "where does okfit look for
  its config", "what does software-project add", "set actors.agent".
allowed-tools: Read, Grep
---

# okf-config

## Discovery order and the three file locations

With no `--config` flag, `okfit` walks upward from `--root` (default: the
current directory), checking each directory for `<dir>/.okfit.toml`, then
`<dir>/okfit.toml`, then `<dir>/.config/okfit.toml` before moving up one
level -- so a child directory's `okfit.toml` always beats a parent's
`.okfit.toml`. The walk stops at the root of the git repository that holds
the directory (the nearest `.git` directory or file), so a config above the
repository is never found. Past the project it falls back to
`$XDG_CONFIG_HOME/okfit/config.toml`, then the OS-native config directory,
then `/etc/okfit/config.toml` on Linux and macOS. First match wins; nothing
merges across levels.
`--config <file>` bypasses all of it: no upward walk, no XDG probe happens
once it is given.

A malformed config fails with one error that lists every bad key at once, so
fix them all in one pass; a TOML syntax error still reports the parse failure.

Outside a repository the walk goes on to the filesystem root, so there
`~/.config/okfit.toml` and `~/okfit.toml` are project-tier files that shadow
the XDG tier and anchor the project root at `$HOME`. Personal defaults belong
at `$XDG_CONFIG_HOME/okfit/config.toml` instead.

`okfit init` scaffolds `.config/okfit.toml` with a `#:schema` directive
pointing at the published JSON Schema (`schemas/1.0/config.json`
in this repo), so a Tombi- or taplo-aware editor gets completion and
validation on the file without any further setup.

## The TOML schema, table by table

- `okf_version` -- a string with no default. When set, it is the version
  okfit writes into a bundle-root `index.md` that declares none (`okfit init`,
  `okfit sync`); it never overrides what a bundle declares, and the
  bundle's own declaration decides how it is read. When the root index
  declares a different version, the lint `config-okf-version-stale` reports
  the config value as stale; okfit never edits the config file.
- `[bundle]` -- `path` (default `"okf"`), `profile` (default
  `"software-project"`: the name of a built-in profile, `"none"` for none, or
  `"<plugin>/<profile>"` for a profile of a declared plugin), and `non_concepts`, an array of globs naming the
  typeless or frontmatter-less `.md` files the bundle allows (OKF 0.3 §3.2
  lets such files exist; this is okfit's opinion). Core has no default; the
  software-project profile sets `**/README.md`, `**/AGENTS.md`,
  `**/CONTRIBUTING.md` and `**/SKILL.md`. A value in the config replaces
  that list; `[]` allows none; an invalid glob, or one with a `[` or `{` that never closes (to match the character write '\[' in single quotes or "\\[" in double quotes), fails config load. With no
  key at all the lint `non_concept_unlisted` is silent.
- `[bundle] access` -- `"read"`, the only value, in a bundle's own `okfit.toml`: every other project that mounts the bundle gets it read-only and cannot raise that, nor by declaring a directory inside or around it; the repository that holds it is not affected. Anywhere else (a user-level or local config, or a config whose `[bundle] path` is another directory) it does nothing and is `config-misplaced-key`.
- `[plugins.<name>]` -- a plugin: a module that adds concept types, tags, checks,
  writing rules and styles, and profiles. Exactly one of `path = "tools/okf.js"` (a module
  file in this repository, a path from the project root) or `package =
  "@acme/okfit-plugin"` (an npm package, with an optional exact `version` it
  must have and an optional `registry` URL with no credentials, query or fragment), and optional `types` and `tags`: lists of what to take from the
  plugin without choosing a profile of it. Declaring a plugin is trusting it, as
  with a dependency: okfit runs its module with the user's permissions, so do not
  add one the user did not ask for. Only a project's config can declare one; a
  user-level or system config that does gets `config-misplaced-key`.
  A package is used from the project's `node_modules`, else from okfit's own
  cache, which only `okfit plugins install` fills. That command needs a
  `version`, runs no plugin, uses the user's npm settings and never the project's `.npmrc`, and
  refuses a package with `dependencies`. Run it when a `plugin-unloadable`
  finding names it, and not for a plugin the user did not ask for.
- `load_plugins` (top level, default `true`) -- `false` in the project's config, the
  local file, or a user-level or system config keeps every declared plugin and
  every module of markdown rules off; `true` never undoes a `false`, and
  `--no-local` still obeys a local one. An editor workspace in restricted mode
  keeps them off too, and so does a config found in a directory above the one
  okfit runs in when neither is in a git repository.
- A bundle in a declared checkout runs its plugins only when the project's config
  says `[checkouts.<name>] trusted = true` (default `false`; the project file or
  the untracked local file alone can say it), or when the project declares a
  plugin with the same name, `package` and `version`: the project's own copy is
  then used. A plugin that did not run is one finding, `plugin-not-loaded`
  (`info`), which says why; `plugin-unloadable` and `plugin-contract-unsupported`
  (`error`) say its module could not be used.
- Old forms are not read: `[bundle.profile]` as a table, `[profiles]` and an
  `okfit-profile.toml`. `config-unknown-key` says what to write for each. An old
  `[profiles] allow_code = false` still keeps plugins off; write
  `load_plugins = false`.
- `private` (default `false`) on `[bundles.<name>]` or `[checkouts.<name>]` --
  `private = true` says no public file of the project may name the bundle's
  concepts; a private checkout covers every bundle in it, and any `true` wins.
  `private_concept_named` (`warn`) reports a `CLAUDE.md`, `AGENTS.md` or
  `README.md` that does. It judges only a bundle that is present.
- `[concepts]` -- `required` (array of frontmatter keys every concept must
  carry) and `tags.required` (array of tags every concept must carry).
- `[lifecycle]` -- `default_stale_after`, a `StaleAfterDuration`: either
  `^(\d+)(h|d|w)$` or Effect's `"<n> <unit>"` form. `DEFAULTS` is 90 days.
  This shorthand is a *config* value only: a concept's own `stale_after`
  frontmatter is an absolute ISO 8601 instant with an explicit offset, and
  `stale_after: 90d` on a concept fails `family-invalid`.
- `[actors]` -- `agent` (a branded `Actor`) and `humans` (an array of
  `ActorPattern`: `human:<id>` ids or globs using `*` and `?`, matched
  case-insensitively, with no emails). `DEFAULTS` sets only `humans: []`, so
  `actors.agent` is absent unless a config or profile sets it. An empty
  `humans` lets any resolved identity verify; a non-empty one is an
  allow-list that gates `okfit verify` and `--revoke`
  (`HumanActorNotAllowedError`, exit 64). A person sets their own id with
  `git config okfit.actor human:<id>`, which is read before anything else.
- `[lint]` -- one `LintLevel` (`off | info | warn | error`) per lint code,
  snake_case keys. The defaults, in `DEFAULT_LINT` order, without the nine about a
  set of bundles (`reference_*`, `config_misplaced_key`, `config_local_tracked`,
  `private_concept_named`, `bundle_config_invalid`, and `checkout_unsettled`
  (`warn`): a checkout okfit submits from has an unfinished move, or a pull
  request that needs a person):

  | Key | Default |
  | --- | --- |
  | `broken_links` | `warn` |
  | `missing_index` | `warn` |
  | `unknown_type` | `error` |
  | `required_key_missing` | `error` |
  | `field_value_unknown` | `error` |
  | `require_verified_unmet` | `error` |
  | `verified_before_change` | `warn` |
  | `family_invalid` | `error` |
  | `computation_runtime_missing` | `error` |
  | `footnote_source_unknown` | `warn` |
  | `footnote_undefined` | `warn` |
  | `log_frontmatter` | `warn` |
  | `actor_prefix_unknown` | `info` |
  | `actor_email` | `warn` |
  | `verified_actor_unknown` | `warn` |
  | `legacy_timestamp` | `info` |
  | `config_unknown_key` | `warn` |
  | `config_okf_version_stale` | `warn` |
  | `scaffold_invalid` | `warn` |
  | `stale` | `info` |
  | `walk_unreadable` | `warn` |
  | `read_changed` | `warn` |
  | `generated_at_drift` | `warn` |
  | `verified_drift` | `warn` |
  | `status_missing` | `off` |
  | `source_resource_missing` | `warn` |
  | `resource_ignored` | `error` |
  | `resource_untracked` | `warn` |
  | `resource_outside_project` | `info` |
  | `superseded_by_orphan` | `warn` |
  | `superseded_by_unresolved` | `warn` |
  | `generated_missing` | `warn` |
  | `computation_missing` | `warn` |
  | `generated_at_future` | `warn` |
  | `surface_unmatched` | `warn` |
  | `index_metadata_invalid` | `warn` |
  | `entry_ignored` | `warn` |
  | `value_malformed` | `warn` |
  | `value_unknown` | `warn` |
  | `frontmatter_missing` | `warn` |
  | `type_missing` | `warn` |
  | `symlink_escape` | `warn` |
  | `non_concept_unlisted` | `warn` |
  | `plugin_unloadable` | `error` |
  | `plugin_contract_unsupported` | `error` |
  | `plugin_not_loaded` | `info` |
  | `plugin_definition_clash` | `warn` |
  | `plugin_style_invalid` | `warn` |
  | `shape_section_missing` | `warn` |
  | `shape_section_order` | `info` |
  | `shape_section_content` | `warn` |
  | `shape_section_unexpected` | `info` |
  | `shape_section_duplicate` | `warn` |
  | `shape_lead_missing` | `warn` |
  | `shape_section_words` | `warn` |
  | `style_avoid` | `off` |
  | `style_sentence_length` | `off` |
  | `style_paragraph_length` | `off` |
  | `hard_wrapped_paragraph` | `off` |
  | `cited_concept_missing` | `off` |
  | `resource_changed` | `info` |
  | `override_unmatched` | `warn` |
  | `path_hidden_character` | `warn` |
  | `suppression_unused` | `warn` |
  | `suppression_invalid` | `warn` |

  The `shape_*` keys compare a concept's body with the `shape` its type declares; `shape_section_words` reports a section with fewer words than its `min_words`, which no shape of the software-project profile sets. That profile sets the other six to `off`. `override_unmatched` reports a glob in an override's `files` that matches no file of the bundle, and an override with neither `files` nor `kinds`. `path_hidden_character` reports a file or directory name that holds a character a reader cannot see: rename it.

  The `style_*` keys judge a concept's prose by the style that `[bundle] style` selects, and report nothing with none selected. The style comes from a plugin: `plain` is okfit's, and `"<plugin>/<style>"` is one a declared plugin has. No profile selects one, and a `[styles]` table is not read (`config_unknown_key`). The style turns the keys on, and each finding has its rule's level; another level set in `[lint]` holds for every finding of that key. To change one rule or add a word, the user needs a plugin whose style extends the one in use, so do not answer a finding you disagree with by turning the key off. `<okfit> style <rule>` prints a rule. `plugin_style_invalid` reports rules or styles that do not fit together, such as a rule name that does not exist; the style it reaches then checks nothing.

  `hard_wrapped_paragraph` reports a paragraph broken over several source lines, in a bundle and in the files of `[markdown] files`; `okfit lint --fix` joins the lines where nothing is known to read them otherwise, and leaves the rest reported with no fix. A joined verified concept reads as changed.

  `cited_concept_missing` reports a code span that is the id of a concept with no file, such as `decisions/some-name`, where `decisions/` is a top-level directory of concepts. Write the concept, correct the id, or link it so `broken_links` checks it.

  A comment in a file suppresses a lint finding there:
  `<!-- okfit-disable-next-line broken-links, markdown/line-length -- why -->`
  for the next line that is not blank, `okfit-disable-file` for the whole file,
  frontmatter included, and `okfit-disable` up to `okfit-enable` or the end of
  the file. Codes are written as reports spell them, or `markdown/*` for a whole
  namespace, and at least one is required. `suppression_unused` reports a code
  that suppressed nothing and `suppression_invalid` one that cannot be
  suppressed; conformance errors never can. Fix the finding before you suppress
  it. In an `index.md` use an override with `kinds = ["index"]` instead, since
  `okfit sync --index` rewrites the file and drops the comment.

  `walk_unreadable` is a bundle directory the walk could not read (its
  files are left out), or a `.md` path that is a FIFO, a socket or a device,
  which okfit never opens. `read_changed` is
  a file replaced or removed while it was being read, left out of that load
  and transient: read again. A load that reports it should not be used to
  write anything derived from the bundle, so `okfit sync` holds those
  writes back as `changed-during-read`.

  Two extra facts worth stating: `unknown_type` is forced `off` when the
  merged config declares no types at all, and `status_missing` (a concept
  with neither `status` nor `verified`, which the spec reads as `stable`)
  is the one severity the software-project profile raises, to `warn`.

  A profile's own codes are written `<profile>/<name>` and are set in a
  sub-table, `[lint.<profile>]`, under the name with its hyphens turned to
  underscores. `software-project` has five: `project_missing`,
  `project_multiple` and `project_not_at_root` (default `error`),
  `publication_drift` (default `warn`) and `publication_orphan` (default
  `error`). The last two used to be keys of `[lint]` itself; set there now,
  they draw `config_unknown_key`, which names the table they moved to.
- `[overrides.<id>]` -- severities for some of the files: `files` (globs from the
  project root; a `!` entry leaves files out), `kinds` (`concept`, `index`,
  `log`, `bundle-file`, `file`) or both, and a `lint` table like `[lint]`. It beats
  `[lint]` for the files it selects; overrides apply in the order of their ids
  and the last one that sets a code wins. Write a path with no leading `./` and
  no trailing `/`. A wildcard never matches a segment that starts with a dot, so
  for a bundle at `.okf` write `.okf/**`.
- `[markdown] files` and `exclude` -- globs from the project root of Markdown
  files outside every bundle that `okfit lint` also judges, by the markdown
  rules and `hard_wrapped_paragraph` only. Without `files` none is read. Only the project's own config may
  set them; an override reaches the files with `kinds = ["file"]`.
- `[markdown.rules.<id>]` -- the settings of one markdown rule, also allowed
  inside an override. The rules are markdownlint's, with its setting names
  (`[markdown.rules.line-length] line_length = 100`), and all start `off`:
  `[lint.markdown]` (`default`, or one key per rule, `line_length = "warn"`)
  holds the severities. okfit reads no markdownlint config file. One rule is
  okfit's own and starts at `warn`: `markdown/no-invisible-characters`. Delete
  a stray one it reports; in a script that needs the character, use an override.
- `[markdown.custom_rules.<id>]` -- a module of the project's own markdown rules: `module` (a path from the project root) and `files` (the globs its rules judge), both required. A finding is `markdown/<alias>`, and each rule is `off` until `[lint.markdown]` names it. The module is code, and it runs by the same rule as a plugin of the project: naming it in the config is enough, and `load_plugins = false` keeps it off. `markdown-rules-skipped` says it did not run and why.
- Secrets: `secret_detected` (`error`) reports what Betterleaks finds. Its rules
  are not in okfit's config: they are `.config/betterleaks.toml`, else
  `betterleaks.toml`, at the project root, else built in. When it reports one,
  tell the user and never repeat the value; do not add an allow marker or an
  allow-list entry unless the user says the finding is false. An `okfit-disable`
  comment cannot cover it. `secrets: not checked` means just that, not clean.
- `[types.<Name>]` -- `description?`, `guidance?`, `required?: string[]`,
  `require_verified?: boolean`, and a `fields.<key>` sub-map (each field is
  `{description, values?, kind?: "path"}`).
- `[tags.<name>]` -- `description?` only. Unlike a type, a tag has no
  `guidance` key at all -- the asymmetry is deliberate, not an oversight.
- `extensions` -- unknown top-level keys are preserved verbatim rather than
  erroring; `config_unknown_key` warns about them.
- Merge order is `DEFAULTS < profile < file`, applied by the CLI, never by
  core. Plain objects deep-merge key-wise; arrays and scalars in the
  override replace wholesale -- a config's `concepts.required` replaces the
  profile's list rather than appending to it.

## What software-project contributes

The `software-project` profile (`bundle.profile`'s default) sets twenty
types and fourteen tags on top of `OkfitConfig.DEFAULTS`, plus
`concepts.required = ["title", "description"]`.

Types, one sentence each:

- `Project` -- "The repository's root concept: its purpose, boundaries, and
  non-goals."
- `Module` -- "A unit of code with an owner and a boundary."
- `Decision` -- "A choice made, the alternatives rejected, and why."
- `Convention` -- "A rule contributors and agents must follow."
- `Interface` -- "A contract others depend on."
- `Reference` -- "Mirrored external material kept under the references
  directory."
- `Runbook` -- "A repeatable operational procedure with a trigger and an
  observable end state."
- `Glossary` -- "A term this repository uses in its own sense, one term per
  concept."
- `Limitation` -- "A known edge of a contract: something that does not
  work, and why that is acceptable."
- `DataModel` -- "An internal source-of-truth structure that other
  artifacts are derived from."
- `Gotcha` -- "A state or result that looks like one thing and is the
  opposite: breakage that is transient, or success that did nothing."
- `Consumer` -- "An external application that consumes this repository and
  thereby scopes it."
- `Roadmap` -- "A gate and the forward-looking work behind it, held as
  intent rather than as a Decision."
- `Measurement` -- "A dated empirical result: what was measured, how, and
  what the numbers ruled in or out."
- `Invariant` -- "A property the code holds by construction: enforced by
  the type system or pinned by a test, not followed by people."
- `Incident` -- "A dated production failure: what shipped broken, what it
  looked like to the consumer, the root cause, and the guard that now
  stops it."
- `Flow` -- "A named runtime sequence that crosses several modules: where
  it starts, which modules it passes through in order, and how it fails."
- `Fixture` -- "A stand-in for an external thing that tests or tooling
  depend on: a recorded response, a sample repository, a vendored sample."
- `Surface` -- "A documentation surface: where one kind of published docs lives, who reads it, and how it is written."
- `Publication` -- "A published page that restates facts this bundle owns, and the concepts it was rendered from."

Ten of the types also declare a `shape`, the sections their bodies hold:
`Project`, `Module`, `Decision`, `Convention`, `Runbook`, `Glossary` (text
under the title, no sections), `Limitation`, `Roadmap`, `Surface` and
`Publication`. The profile sets the six `shape_*` keys that are checked to
`off`, so nothing is reported, for a shape the project declares either, until
the config turns a key on:

```toml
[lint]
shape_section_missing = "warn"

# relax one section of the profile's shape
[types.Decision.shape.sections.consequences]
required = false

# or drop a type's shape
[types.Module]
shape = false
```

`packages/profiles/README.md` lists every section of the ten shapes.

Choosing between the near neighbours: a Limitation is "this cannot do X";
a Gotcha is "this looks broken (or looks fine) and is the opposite". A
Runbook is followed in order and has no staleness cadence; a Convention is
a rule re-examined on one. A DataModel is documented from the maintainer's
side (what breaks if an entry is wrong); an Interface from the consumer's.
A Glossary term earns a concept on a collision or a trap, not merely
because a word is used. A Roadmap is queued work behind a gate, not a
choice made: a draft Decision that decides nothing is a Roadmap. A
Measurement is the evidence a Decision cites, kept out of the Decision's
body so it can rot on its own `stale_after`. A Consumer is a downstream
repository, not a Module of this one. An Invariant is held by a brand, a
union, or a pinned test and nobody "follows" it; a Convention is a rule a
contributor could ignore. An Incident is one dated narrative -- what
shipped broken, how it looked, the root cause, the guard -- where a Gotcha
is only the misleading signal and a Decision only the guard; write the
Incident and link the other two if they exist. A known bug nobody is
scheduled to fix is a Gotcha with a `stale_after`, not a Roadmap; it
becomes a Roadmap once the fix is planned. A Gotcha whose signal comes
from outside the repository (a GitHub platform behaviour, a consumer's
bundler) omits `resource` and names the outside system in the body rather
than pointing `resource` at a directory that merely sits nearby. A Flow
is one runtime sequence across several Modules, with its failure modes in
the body (`x-okfit-entry`, `x-okfit-crosses` in order, optional `resource`); a Module owns
one boundary, an Interface is a promise to consumers, and a Runbook is
followed by a person. A Fixture (`resource` required, optional `x-okfit-runbooks`
that refresh it) has a staleness window, 90 days by default, because it
drifts from the thing it imitates.

Each type's full `guidance` string is longer than is worth reproducing here;
read it from the merged config (`okfit context --format json`, which also
lists each type's `required` keys, `require_verified`, and declared
`fields` with their enum values) or `packages/profiles/README.md` rather
than trusting a paraphrase.

Tags: `architecture`, `testing`, `release`, `security`, `performance`,
`dx`, `ci`, `compat`, `bundle`, `observability`, `deps`, `github`, `docs`,
`config` -- each a one-sentence `description`, no `guidance`. `bundle` is install
weight and reachability (tree-shaking, subpath entrypoints, edges declined
for their cost) where `performance` is runtime cost; `observability` is
how the system reports on itself; `deps` is how third-party dependencies
are declared, pinned, and distributed; `github` is the GitHub platform
surface (the APIs, Apps and tokens, Actions, Packages, check runs, pull
request conventions) where `ci` is the unattended path wherever it runs;
`docs` is the documentation itself (provenance, rot, re-derivation, what
would falsify a claim) where `dx` is tooling; `config` is the project's own
user-facing configuration (format, discovery, schema, defaults, drift);
`compat` covers versions and also portability across agent hosts,
runtimes, and operating systems.

Framework tags are deliberately not in the profile. A concern that names
one framework -- Effect layer memoisation, React hook ordering, Django
migrations -- is a fact about the repository, not about the
software-project shape, so a repo that keeps hitting one declares it
locally as a plain tag with a one-sentence description:

```toml
[tags.effect]
description = "Concerns an Effect v4 idiom: layers, services, error channels, or the test runner."
```

Name it after the framework, not `framework:<name>` (a colon in a tag is
legal but reads as a namespace the profile does not define). A migration
that finds the same framework idiom recurring across three or more
concepts should add the tag then, not tag by hand afterwards.

Details that surprise:

- `Module` requires `resource` and `x-okfit-kind` (`workspace | package | website |
  plugin | action | worker | harness | config-dependency`; `worker` is a
  detached sidecar or worker bundle another module spawns, with its own
  lifecycle, that is not itself a package or action); `DataModel` requires
  `resource`; `Interface` requires `x-okfit-kind` (`api | cli | config | wire | mcp
  | runtime`); `Consumer` requires `x-okfit-repository` (free text, a URL or an
  owner/name pair, since it lives outside this repository); `Incident`
  requires `x-okfit-occurred` (free text, an ISO 8601 date -- core has no date
  field kind); `Reference` requires `sources`; `Fixture` requires
  `resource`; `Surface` requires `x-okfit-kind`, `x-okfit-audience` and `resource`;
  `Publication` requires `resource`, `x-okfit-surface` and `x-okfit-renders` -- the other types
  (`Project`, `Decision`, `Convention`, `Runbook`, `Glossary`, `Limitation`,
  `Gotcha`, `Roadmap`, `Measurement`, `Invariant`, `Flow`) have no `required`
  list at all.
- `Module` also declares two optional structured fields: `x-okfit-layer` (free
  text, the repository's own layering label such as `L2`) and `x-okfit-pins` (the
  sibling Module paths this one is exact-version-pinned with). `Roadmap`
  declares an optional free-text `x-okfit-gate`; `Measurement` an optional
  path-kind `x-okfit-justifies` (the Decisions it supports). `Invariant` declares
  an optional path-kind `resource` (the type or test that enforces it);
  `Incident` an optional path-kind `x-okfit-guard` (what now stops the failure).
- `Decision` sets `require_verified = true` -- a Decision is not settled
  until a human verifies it. That is exactly the field `okf-authoring`'s
  rule 2 forbids the agent from writing. A Decision with `status: draft`
  is exempt from `require-verified-unmet`, so a freshly authored bundle
  can validate clean before anyone has run `okfit verify`.

The profile also carries a `layout` (nineteen
directories: `modules/`, `decisions/`, `conventions/`, `interfaces/`,
`references/`, `runbooks/`, `glossary/`, `limitations/`, `models/`,
`gotchas/`, `consumers/`, `roadmaps/`, `measurements/`, `invariants/`,
`incidents/`, `surfaces/`, `publications/`, `flows/`, `fixtures/`) that `okfit init` scaffolds from. That layout is **not** part
of `OkfitConfig` itself -- it never appears in a config file, and it does
not bound where concepts may live. `okfit sync` and the `missing-index`
lint work from the bundle on disk, not from the layout: any directory that
holds a concept gets an `index.md`, so a custom `[types.Consumer]` under
`okf/consumers/` (or any directory name you choose) is indexed exactly like
a layout directory (issue #71).

## actors.agent must be set for this plugin's agent

`actors.agent = "okfit/claude-code"` must be present in the repository's
config for `{{agent okf-docs}}` to have an actor identity to stamp `generated.by`
with. Nothing in this plugin writes that key: the profile states the reason
as doctrine -- "`actors.agent` is deliberately unset (P-17): which agent
writes is a fact about the repository, not about the software-project
shape." The
session hook nudges when it is null; a human or a skill-guided edit sets
it.

## Linting the bundle with markdownlint

If the repository lints markdown, the bundle needs two exemptions from
markdownlint's defaults, and neither can be satisfied at the source: MD025
(one top-level heading) counts a concept's frontmatter `title:` as its H1,
so the body H1 the spec requires reads as a second one, and the spec shapes
every `index.md` as `# Section` groups, one H1 per concept type. `log.md`
is fine: `init` and `sync` both start it with `# Log`. Add this to the
config markdownlint actually loads: the file a `lint:md`-style script names
with `--config` (in a Silk repository,
`lib/configs/.markdownlint-cli2.jsonc`), otherwise the root
`.markdownlint-cli2.jsonc`. Creating a new root file next to a
`--config`-loaded one has no effect, because markdownlint-cli2 reads only
the file `--config` names. Adjust the bundle path if `bundle.path` is not
`okf`:

```jsonc
"overrides": [
 {
  "combine": "merge",
  "config": { "MD025": { "front_matter_title": "" } },
  "filter": ["okf/**/*.md", "!okf/**/index.md"]
 },
 {
  "combine": "merge",
  "config": { "MD025": false },
  "filter": ["okf/**/index.md"]
 }
]
```

Do not reach for a nested `okf/.markdownlint-cli2.jsonc` as a shortcut.
markdownlint-cli2 does not merge a nested file's `config` block into the
root's; it replaces it wholesale. A one-line nested file carrying only
`{ "config": { "MD025": false } }` therefore re-enables every rule the root
turned off -- in a Silk repository the `changeset-*` custom rules, disabled
at the root, fire CSH001/CSH002 on every concept. If the root config
genuinely cannot express `overrides`, the nested file must restate the
whole root `config` block with `MD025` off; the bundle loader ignores
non-markdown files, so the nested file itself is harmless to okfit.

If the root config declares `globs`, a per-file run must pass `--no-globs`
(`pnpm exec markdownlint-cli2 --no-globs <your files>`, or
`npx markdownlint-cli2 --no-globs ...`). markdownlint-cli2 unions the
config's `globs` with the file arguments, so without the flag the run lints
and, with `fix: true`, rewrites every file the globs match.

## A worked example

Load `references/example-config.toml` when: writing a config from scratch.
The smallest useful edit is just naming the profile and the agent:

```toml
[bundle]
profile = "software-project"

[actors]
agent = "okfit/claude-code"
```
