# @okfit/profiles

Profiles for [okfit](https://github.com/okfit-dev/okfit), and the derivation rules for `generated.at` and `generated.by`. A profile is a manifest (`okfit-profile.toml`, decoded by `Profile.decodeManifest` from `@okfit/core`) plus, when it has checks, a code module whose `register(api)` returns them. The one profile okfit ships, `software-project`, describes a software repository's knowledge bundle; it is written on that contract like any other profile and handed to the engine by the front ends from `@okfit/profiles/builtin`.

> **Pre-release.** Part of the `@okfit/*` kit, in early development.

## The `software-project` profile

`@okfit/profiles/software-project` exports its `manifest` (a typed literal of `Profile.Manifest`) and, as its default export, the `register` of its code module; `@okfit/profiles/builtin` exports `BUILTIN_PROFILES`, the list a front end gives the engine's `ProfileResolver`. The manifest's definition tables are a hand-authored `OkfitConfig` fragment (P-25) that sets only `bundle.non_concepts` (the four names OKF 0.3 §3.2 lists), `concepts`, `types`, `tags`, `extensions: {}`, and seven `lint` keys (`status_missing = "warn"`, so a concept with neither `status` nor `verified` is reported instead of silently reading as stable, and the six `shape_*` codes at `off`, see [Document shapes](#document-shapes)); `okf_version`, `bundle.path` and `bundle.profile`, `lifecycle`, `actors`, and every other `lint` severity are inherited from `OkfitConfig.DEFAULTS` by whoever merges it (the CLI applies `DEFAULTS < profile < file` with `OkfitConfig.merge`). The engine's `ProfileResolver` resolves a profile by its exact name and answers `Option.none` for `"none"` and unknown names. The TOML below decodes to the exact same value and is checked against the literal by `__test__/SoftwareProject.test.ts`:

```toml
[bundle]
non_concepts = ["**/README.md", "**/AGENTS.md", "**/CONTRIBUTING.md", "**/SKILL.md"]

[concepts]
required = ["title", "description"]
tags.required = []

[lint]
status_missing = "warn"
shape_section_missing = "off"
shape_section_order = "off"
shape_section_content = "off"
shape_section_unexpected = "off"
shape_section_duplicate = "off"
shape_lead_missing = "off"

[styles.plain]
description = "Plain technical English for a developer who was not there when the text was written and may not have English as a first language."

[styles.plain.rules.sentence-length]
level = "info"
max_words = 40

[styles.plain.rules.avoid]
level = "warn"

[styles.plain.rules.avoid.phrases]
"in order to" = { use = "to" }
"due to the fact that" = { use = "because" }
"at this point in time" = { use = "now" }
simply = { use = "" }

[types.Project]
description = "The repository's root concept: its purpose, boundaries, and non-goals."
guidance = "Exactly one Project exists and it lives at the bundle root as the project file. State the purpose in one paragraph and list what is deliberately out of scope so a reader never infers boundaries from silence."

[types.Project.scaffold]
file = "project.md"
body = """# {title}

## Purpose

Describe what this project is for in one paragraph.

## Boundaries

Describe what this project owns and what it deliberately leaves to others.

## Non-goals

List what this project will not do, so a reader never infers it from silence.
"""

[types.Project.scaffold.options.title]
description = "The project's name: the title of the project file."
required = true

[types.Project.scaffold.frontmatter]
title = "{title}"
description = "What this project is, its boundaries, and its non-goals."
status = "draft"

[types.Project.shape]
order = ["purpose", "boundaries", "non-goals"]

[types.Project.shape.sections.purpose]
heading = "Purpose"

[types.Project.shape.sections.boundaries]
heading = "Boundaries"

[types.Project.shape.sections.non-goals]
heading = "Non-goals"

[types.Module]
description = "A unit of code with an owner and a boundary."
guidance = "One per workspace package, plugin, website, action, worker, test harness, or config dependency. Link to the Decisions that shaped it and the Conventions it is bound by."
required = ["resource", "x-okfit-kind"]

[types.Module.fields.x-okfit-kind]
description = "What sort of unit this is; drives which conventions apply."
values.workspace = "The monorepo root: tooling, CI, release, shared config."
values.package = "A publishable npm package under packages/."
values.website = "A docs or marketing site, usually RSPress."
values.plugin = "A Claude Code or editor plugin distributed outside npm."
values.action = "A GitHub Action."
values.worker = "A detached runtime unit, such as a sidecar or worker bundle, spawned by another module with its own lifecycle and not itself a package or action."
values.harness = "A private test-only package or package group that exercises built artifacts and is never published."
values.config-dependency = "A package consumed through pnpm configDependencies rather than dependencies, loaded before the workspace resolves."

[types.Module.fields.resource]
description = "A path relative to this concept file, normally escaping the bundle, for example ../../packages/core."
kind = "path"

[types.Module.fields.x-okfit-layer]
description = "The dependency layer this module sits in under the repository's own layering scheme, for example L2, so a reader can query every module at one layer."

[types.Module.fields.x-okfit-pins]
description = "Paths to the sibling Module concepts this module is exact-version-pinned alongside, one entry per sibling."
kind = "path"

[types.Module.shape]
order = ["purpose", "layout"]

[types.Module.shape.sections.purpose]
heading = "Purpose"

[types.Module.shape.sections.layout]
heading = "Layout"
required = false

[types.Decision]
description = "A choice made, the alternatives rejected, and why."
guidance = "Edit a Decision when the choice still stands and its text has drifted or is incomplete, which voids its verification until a human verifies it again; deprecate it and write a successor only when the choice itself changes and its history matters: set superseded_by on the deprecated Decision to the successor, and supersedes on the successor to the Decision it replaces. Name the file for the topic in two to four words, not the conclusion, which goes in the title."
require_verified = true

[types.Decision.fields.x-okfit-supersedes]
description = "The Decision this one replaces."
kind = "path"

[types.Decision.shape]
order = ["context", "decision", "alternatives-rejected", "consequences"]

[types.Decision.shape.sections.context]
heading = "Context"

[types.Decision.shape.sections.decision]
heading = "Decision"

[types.Decision.shape.sections.alternatives-rejected]
heading = "Alternatives rejected"
aliases = ["Rejected", "Alternatives considered"]

[types.Decision.shape.sections.consequences]
heading = "Consequences"

[types.Convention]
description = "A rule contributors and agents must follow."
guidance = "State the rule as an instruction rather than a description of current behaviour. Give it a staleness window so it is re-examined on a cadence instead of rotting silently."

[types.Convention.shape]
order = ["rule", "why", "where-stated"]

[types.Convention.shape.sections.rule]
heading = "Rule"

[types.Convention.shape.sections.why]
heading = "Why"
required = false

[types.Convention.shape.sections.where-stated]
heading = "Where stated"
aliases = ["Where it's restated"]
required = false

[types.Interface]
description = "A contract others depend on."
guidance = "Document the contract from the consumer's side: what stays stable, not how it is built. Point resource at the file, endpoint, or schema the promise lives in."
required = ["x-okfit-kind"]

[types.Interface.fields.x-okfit-kind]
description = "What kind of contract this is."
values.api = "A programmatic library surface: exported functions, classes, and types."
values.cli = "A command-line interface: commands, flags, and exit codes."
values.config = "A configuration file schema other tools read or write."
values.wire = "A network or IPC wire format."
values.mcp = "An MCP tool or resource surface."
values.runtime = "A runtime binding or platform capability consumers invoke rather than a shape they write: worker bindings, environment contracts, platform flags."

[types.Interface.fields.resource]
description = "A path relative to this concept file, normally escaping the bundle, for example ../../packages/core/src/index.ts."
kind = "path"

[types.Reference]
description = "Mirrored external material kept under the references directory."
guidance = "Only for material this repository must cite reliably even if the original moves. Every Reference declares where it came from in sources."
required = ["sources"]

[types.Runbook]
description = "A repeatable operational procedure with a trigger and an observable end state."
guidance = "Write the steps in the order they are performed, not as rules. Name the trigger that starts the procedure and the observable state that means it succeeded."

[types.Runbook.fields.resource]
description = "A path relative to this concept file to the script, workflow, or config the procedure runs through, when one exists in this repository."
kind = "path"

[types.Runbook.shape]
order = ["trigger", "steps", "observable-end-state"]

[types.Runbook.shape.sections.trigger]
heading = "Trigger"

[types.Runbook.shape.sections.steps]
heading = "Steps"
contains = ["ordered_list"]
role = "procedure"

[types.Runbook.shape.sections.observable-end-state]
heading = "Observable end state"
aliases = ["End state"]

[types.Glossary]
description = "A term this repository uses in its own sense, one term per concept."
guidance = "Define the term as this repository means it, not as the wider ecosystem means it, and say plainly where the two differ. A term earns a concept on a collision or a trap; one that merely names a Module belongs in that Module."

[types.Glossary.shape]
lead = "required"

[types.Limitation]
description = "A known edge of a contract: something that does not work, and why that is acceptable."
guidance = "State the condition that triggers it and the observable symptom, not just the cause, and name the Interface or Module whose promise it bounds. If it is fixable and merely unfixed, say what the fix would take."

[types.Limitation.fields.x-okfit-bounds]
description = "The Interface or Module concept whose promise this limitation bounds."
kind = "path"

[types.Limitation.shape]
order = ["condition", "symptom", "why-acceptable"]

[types.Limitation.shape.sections.condition]
heading = "Condition"

[types.Limitation.shape.sections.symptom]
heading = "Symptom"

[types.Limitation.shape.sections.why-acceptable]
heading = "Why it is acceptable, and what would fix it"
aliases = ["Why it is acceptable", "Why it is acceptable now", "Why this is acceptable"]

[types.DataModel]
description = "An internal source-of-truth structure that other artifacts are derived from."
guidance = "Document the shape from the maintainer's side: what an entry contains, what is derived from it, and what breaks if an entry is wrong. Distinct from Interface, which documents a promise to consumers."
required = ["resource"]

[types.DataModel.fields.resource]
description = "A path relative to this concept file, normally escaping the bundle, to the file or directory that holds the structure."
kind = "path"

[types.Gotcha]
description = "A state or result that looks like one thing and is the opposite: breakage that is transient, or success that did nothing."
guidance = "Describe what a reader sees, what they will wrongly conclude, and what is actually true, and point resource at the code or command that produces the misleading signal, or omit resource and name the outside system when nothing in this repository produces it. Give it a staleness window, since a trap fixed upstream turns into misinformation; a known bug nobody is scheduled to fix is a Gotcha, and becomes a Roadmap once the fix is planned."

[types.Gotcha.fields.resource]
description = "A path relative to this concept file to the code, script, or config that produces the misleading signal."
kind = "path"

[types.Consumer]
description = "An external application that consumes this repository and thereby scopes it."
guidance = "Name the surfaces it exercises, where the edge between the two repositories sits, and the open questions it raises, so the boundary of this repository is read from its consumers rather than inferred. Deprecate it when the consumer stops consuming."
required = ["x-okfit-repository"]

[types.Consumer.fields.x-okfit-repository]
description = "Where the consumer lives, as a URL or an owner/name pair, since it is outside this repository."

[types.Roadmap]
description = "A gate and the forward-looking work behind it, held as intent rather than as a Decision."
guidance = "List the phases and what remains in each, and give it a staleness window so queued work is re-examined instead of read as settled. Deprecate it when the gate holds and write the Decisions the work produced; a known bug with nobody queued to fix it is a Gotcha, not a Roadmap."

[types.Roadmap.fields.x-okfit-gate]
description = "The observable condition that closes this roadmap, for example a release shipped or a benchmark met."

[types.Roadmap.shape.sections.gate]
heading = "Gate"

[types.Measurement]
description = "A dated empirical result: what was measured, how, and what the numbers ruled in or out."
guidance = "Record the inputs, the method, and the numbers so a reader can judge whether they still hold, and give it a staleness window because numbers rot. A Decision links to the Measurement that justified it instead of embedding the result in its body."

[types.Measurement.fields.x-okfit-justifies]
description = "Paths to the Decisions this measurement supports, one entry per Decision."
kind = "path"

[types.Invariant]
description = "A property the code holds by construction: enforced by the type system or pinned by a test, not followed by people."
guidance = "State the property, name the mechanism that enforces it, and say what a refactor would have to break for it to stop holding. Distinct from Convention, which a contributor can choose to ignore."

[types.Invariant.fields.resource]
description = "A path relative to this concept file to the type, function, or test that enforces the property."
kind = "path"

[types.Incident]
description = "A dated production failure: what shipped broken, what it looked like to the consumer, the root cause, and the guard that now stops it."
guidance = "Keep the whole narrative in one record rather than splitting the misleading signal into a Gotcha and the guard into a Decision, and link both where they exist. Set x-okfit-occurred to the date it happened so a reader can weigh how far the code has moved since."
required = ["x-okfit-occurred"]

[types.Incident.fields.x-okfit-occurred]
description = "The ISO 8601 date the failure happened or was first observed."

[types.Incident.fields.x-okfit-guard]
description = "A path relative to this concept file to the test, check, or config that now stops the failure recurring."
kind = "path"

[types.Surface]
description = "A documentation surface: where one kind of published docs lives, who reads it, and how it is written."
guidance = "Write the body as instructions to the author of a page on this surface: tone, structure, required and forbidden sections, and what belongs on another surface instead. Keep one Surface per audience and location, and point x-okfit-links-to at the Surface this one routes readers to."
required = ["x-okfit-kind", "x-okfit-audience", "resource"]

[types.Surface.fields.x-okfit-kind]
description = "How the surface is published."

[types.Surface.fields.x-okfit-kind.values]
site = "A built website workspace, such as an RSPress site, published at a URL."
repo = "Markdown read in place on the forge, such as a docs/ directory on GitHub."
readme = "README files: the repository root's, each package's, or both."

[types.Surface.fields.x-okfit-audience]
description = "Who the surface is written for."

[types.Surface.fields.x-okfit-audience.values]
users = "People installing or calling what this repository ships."
contributors = "People changing this repository: setup, workflow, and internals."
agents = "Coding agents working in this repository."

[types.Surface.fields.resource]
description = "A path relative to this concept file to the surface root, or a glob pattern when the surface spans many directories, such as every package directory."
kind = "path"

[types.Surface.fields.x-okfit-url]
description = "Where a site surface is published, as an absolute URL."

[types.Surface.fields.x-okfit-links-to]
description = "The Surface this one routes readers to, such as a one-page README pointing at the site."
kind = "path"

[types.Surface.shape]
order = ["who-reads-this", "required-structure", "other-surfaces", "prose-rules"]

[types.Surface.shape.sections.who-reads-this]
heading = "Who reads this"

[types.Surface.shape.sections.required-structure]
heading = "Required structure"

[types.Surface.shape.sections.other-surfaces]
heading = "Other surfaces"
required = false

[types.Surface.shape.sections.prose-rules]
heading = "Prose rules"

[types.Publication]
description = "A published page that restates facts this bundle owns, and the concepts it was rendered from."
guidance = "Create one only for a page whose content comes from bundle concepts; the bundle is the source of truth and the page is re-rendered when a source changes. Use the body for rendering notes: what is audience-specific, what is deliberately left out, and what a re-render must keep."
required = ["resource", "x-okfit-surface", "x-okfit-renders"]

[types.Publication.fields.resource]
description = "A path relative to this concept file to the published page."
kind = "path"

[types.Publication.fields.x-okfit-surface]
description = "The Surface concept this page is published on."
kind = "path"

[types.Publication.fields.x-okfit-renders]
description = "The source concepts as a list of entries that each hold a path and a body digest; okfit sync --publication stamps each digest."
list = true

[types.Publication.shape.sections.rendering-notes]
heading = "Rendering notes"

[types.Flow]
description = "A named runtime sequence that crosses several modules: where it starts, which modules it passes through in order, and how it fails."
guidance = "Write the steps in the order they happen and put the failure modes in the body, naming what a reader observes at each point it breaks. Distinct from Interface, which is a promise to consumers, from Runbook, which a person follows, and from Module, which owns one boundary rather than a sequence across several."

[types.Flow.fields.x-okfit-entry]
description = "A path relative to this concept file to the code or config where the sequence starts."
kind = "path"

[types.Flow.fields.x-okfit-crosses]
description = "The Module concepts the sequence passes through, as paths, in the order it reaches them."
kind = "path"

[types.Flow.fields.resource]
description = "A path relative to this concept file to the code, script, or config that implements the sequence end to end, when one place does."
kind = "path"

[types.Fixture]
description = "A stand-in for an external thing that tests or tooling depend on: a recorded response, a sample repository, a vendored sample."
guidance = "Name the external thing it stands in for, how it was captured, and what breaks when it drifts from the real one. Give it a staleness window, 90 days by default, since a fixture quietly diverges from what it imitates."
required = ["resource"]

[types.Fixture.fields.resource]
description = "A path relative to this concept file to the external thing the fixture stands in for, or to the fixture itself when it lives in this repository."
kind = "path"

[types.Fixture.fields.x-okfit-runbooks]
description = "The Runbook concepts that regenerate, refresh, or verify the fixture, as paths."
kind = "path"

[tags.architecture]
description = "Concerns the shape of the system rather than one module."

[tags.testing]
description = "Concerns how the system is verified: strategy, fixtures, and coverage policy."

[tags.release]
description = "Concerns how changes ship: versioning, changelogs, publishing, and tagging."

[tags.security]
description = "Concerns trust boundaries, secrets, permissions, or attack surface."

[tags.performance]
description = "Concerns speed, memory, or resource cost and the trade-offs made for them."

[tags.dx]
description = "Concerns the experience of the people and agents who author, build, and debug the code."

[tags.ci]
description = "Concerns the unattended path: what runs without a human present, and how it fails."

[tags.compat]
description = "Concerns compatibility across versions of the runtime, the package manager, or a dependency, and portability across agent hosts, runtimes, and operating systems."

[tags.bundle]
description = "Concerns install weight and reachability: tree-shaking, subpath entrypoints, and dependency edges declined for their cost."

[tags.observability]
description = "Concerns how the system reports on itself: events, metrics, logs, sinks, and artifacts."

[tags.deps]
description = "Concerns how third-party dependencies are declared, pinned, and distributed."

[tags.github]
description = "Concerns the GitHub platform surface: the REST and GraphQL APIs, Apps and installation tokens, Actions, Packages, check runs, and pull request conventions."

[tags.docs]
description = "Concerns the documentation itself: provenance, rot, re-derivation, and what a claim would take to falsify."

[tags.config]
description = "Concerns the project's own user-facing configuration: file format, discovery and resolution, schema validation, defaults, and drift between config and behavior."
```

Only `concepts`, `types`, and `tags` carry real vocabulary; the literal's `extensions: {}` is `OkfitConfig`'s one required key and never appears on disk, since the codec folds unknown top-level keys into it (P-24: `fields.<k>.kind = "path"` and the `tags` table are vocabulary only — core enforces none of it yet). `Reference.required = ["sources"]` checks presence only: `sources = []` passes, and each entry's shape is core's `family-invalid` (P-23).

The profile's two checks run through the engine like core's: `software-project/project` enforces, outside `OkfitConfig` entirely, that exactly one `Project` concept exists and lives at the bundle root (P-21), and `software-project/publications` compares a Publication with what it renders. Their codes are namespaced under the profile's name, and a project configures them in `[lint.software-project]`, with the key the code's hyphens turned to underscores:

| Code | `[lint.software-project]` key | Default | Reports |
| :-- | :-- | :-- | :-- |
| `software-project/project-missing` | `project_missing` | `error` | no `Project` in the bundle |
| `software-project/project-multiple` | `project_multiple` | `error` | more than one `Project`, one diagnostic per extra concept |
| `software-project/project-not-at-root` | `project_not_at_root` | `error` | a `Project` whose path contains `/` |
| `software-project/publication-drift` | `publication_drift` | `warn` | a source changed since the Publication was rendered |
| `software-project/publication-orphan` | `publication_orphan` | `error` | a Publication names a surface or source that is no concept of the right type; a source written `name:path` is left to core's `reference-*` codes |

`publication_drift` and `publication_orphan` were once keys of core's `[lint]` table; they are not any more, and a config that still sets one there gets a `config-unknown-key` warning that names the new home.

A render source written `name:path` is a reference into another bundle. The engine reports it as `reference-undeclared` or `reference-missing` (both `warn`) or `reference-not-mounted` (`info`), set in `[lint]`, and never as an orphan. When it is a concept of a mounted bundle, `publication-drift` reports it once the concept's body changes, as for a source in the same bundle. In a bundle that declares no references it is always `reference-undeclared`.

## Document shapes

Ten types declare a shape, the sections their concepts' bodies hold: `Project`, `Module`, `Decision`, `Convention`, `Runbook`, `Glossary`, `Limitation`, `Roadmap`, `Surface` and `Publication`. The TOML above lists each one. The profile sets the six lint codes behind them to `off`, so nothing is reported until your config turns one on:

```toml
[lint]
shape_section_missing = "warn"
shape_section_order = "info"
```

A shape you declare yourself needs the same under this profile. A project can change one key of a section and keep the rest (`[types.Decision.shape.sections.consequences]` with `required = false`), or drop a type's shape (`[types.Decision]` with `shape = false`). The shapes are drawn from okfit's own bundle, so when you opt in expect to relax or drop the ones your concepts do not follow, most likely `Convention`, `Module` and `Limitation`. The six keys are `shape_section_missing`, `shape_section_order`, `shape_section_content`, `shape_section_unexpected`, `shape_section_duplicate` and `shape_lead_missing`.

## Writing style

The profile declares one writing style, `plain`: a sentence of at most 40 words, reported at `info`, and four phrases to avoid, reported at `warn`. It is okfit's own advice and claims to follow no published standard. It does nothing until a bundle selects it:

```toml
[bundle]
style = "plain"

[styles.plain.rules.sentence-length]
max_words = 30

[styles.plain.rules.avoid.phrases]
simply = false
utilise = { use = "use" }
```

The tables merge key by key, as above, so a project changes the limit, adds a phrase or switches one off. `okfit context` prints what the selected style asks for.

## Layout

The manifest's `[layout]` is scaffolding data for `okfit init`, never part of `OkfitConfig` (P-26); the bundle root's `index.md` and `log.md` are `okfit init`'s own, and the project file is the `Project` type's scaffold `file`:

```text
directories:
  modules/       -> Module
  decisions/     -> Decision
  conventions/   -> Convention
  interfaces/    -> Interface
  references/    -> Reference
  runbooks/      -> Runbook
  glossary/      -> Glossary
  limitations/   -> Limitation
  models/        -> DataModel
  gotchas/       -> Gotcha
  consumers/     -> Consumer
  roadmaps/      -> Roadmap
  measurements/  -> Measurement
  invariants/    -> Invariant
  incidents/     -> Incident
  surfaces/      -> Surface
  publications/  -> Publication
  flows/         -> Flow
  fixtures/      -> Fixture
```

Each directory carries its own `index.md`. What `okfit init` writes into these files is the CLI plan's concern, not this package's.

## What a front end shows of a profile

`okfit context` and the MCP server's `describe_vocabulary` say where a profile's vocabulary came from, so a reader sees what a profile adds to the project and what the project changed. Both answer `profile_source` (the manifest's `name`, `version`, `description` and `contract`, and whether its code ran), `codes` (each `[codes.<name>]` entry namespaced as `<profile>/<name>`, with its default level, the level the config resolves it to and its `description`), and, per type, `origin` (`profile`, `project` or `both`) and `scaffold` (the file pattern and options `okfit new` takes, with the ones a required key derives from `fields` listed too), `pending` (the required keys the scaffold leaves for the author to add) and `shape` (the sections a body of the type holds, with every default filled in). The profile's own strings (`version`, `description`, a code's `description`, a scaffold option's `description` and `values`, a section's `heading` and `aliases`) are written by whoever wrote the manifest, so a front end prints each as one plain line: no control character, bidi override or line break reaches a terminal or an agent. Keep that in mind when you write one; a manifest needs no escaping of its own.

## Derivation

`Derivation` is package-global, not per profile:

- **`generated.at` is the author date, not the stamp date (P-4).** Walking a path's git history newest-first, the commit that changed the body is the one whose blob first differs from its predecessor's; that commit's *author* date (`%aI`) is `generated.at`. Its committer date, author name, and author email are carried on the result for callers that want a history-based policy later, but `generated.at` itself is never the date of a later frontmatter-only stamp.
- **The path log is `@effected/git`'s `Git.log(cwd, { paths: [path], follow: true, firstParentDiffMerges: true })` (P-5, amended P-46, decision 56).** `firstParentDiffMerges` surfaces a conflict-resolving merge whose blob differs from both parents (probed on git 2.54.0), which plain `--follow` can omit and which would otherwise attribute that body change to the wrong commit. `Git.log`'s unconditional `-z` makes `--name-only` emit paths raw — no C-style quoting — so no `core.quotePath` override is needed and a path containing a space, a quote, or a newline round-trips verbatim. The dirty check compares the worktree body against `Git.show(root, "HEAD", path)`, never against the newest log entry. `--follow`'s rename detection can itself stop at a commit that renames a file and rewrites its content enough that git no longer treats it as a continuation of the same history; when that happens, `generated.at` answers that rename commit rather than an older one.
- **Uncommitted is the caller's to interpret (P-10).** `Derivation.generatedAt` reports `{ _tag: "uncommitted", reason: "untracked" | "dirty" | "unborn" }` and never substitutes `now`. The recommended policy, followed by the snippet below: omit `generated.at` entirely until the body is committed.
- **The body digest answers "has the body changed", where dates cannot (issue #19).** `Derivation.bodyDigest(text)` is a 16-hex SHA-256 prefix over the same normalised body `Derivation.body` produces (CRLF and lone CR to LF, trailing whitespace at end of text removed), so a `core.autocrlf` worktree and a trailing-newline change hash identically and a frontmatter-only edit does not move the digest at all. It is computed through core's `Digest` service (`effect/crypto`) rather than `node:crypto`, so it carries `Digest.Digest` in its R channel and cannot fail with a typed error; provide a `Digest` layer such as `NodeCrypto.layerDigest` from `@effect/platform-node` (`NodeServices.layer` carries no crypto since Effect 4.1). `okfit sync` records it as `x-okfit-integrity.generated.body` — okfit's own extension key, not an OKF v0.3 field — and `Provenance.lint` compares it. Git cannot make this judgement on its own: the stamp lives in the same blob as the body, so a squash merge (one new commit carrying both) is indistinguishable by history from a body edited without a re-stamp.
- **Integrity is okfit's own signal, and it follows OKF 0.3 §5.3 (`Trust.evaluate`).** A concept's integrity is `current` only when its bound `x-okfit-integrity.verified` entry is the latest human entry, the actor passes the `[actors].humans` allow-list, the content digest still matches, and the entry is a current event: its `at` is equal to or later than `generated.at`. A binding made before the last change reads `drifted` with the reason `verified-before-change` (a before-change binding by an actor outside the allow-list reads `actor-not-allowed` instead) (`Trust.boundEntry` returns the bound entry, if any), so `okfit verify --all` and the picker no longer skip such a concept as already verified. The OKF tier itself comes from core's `Derive.trustTier`.
- **Human actor resolution (P-13).** Given git identity `{ name?, email? }` and `config.actors.humans`, the first hit wins: (1) `git config okfit.actor`, which must be a `human:<id>` with no `@` and no `*` or `?` (`ActorConfigInvalidError` otherwise); (2) a literal `human:<id>` entry (glob entries are skipped) whose id matches the email's local part or the name's slug, case-insensitively (config spelling returned); (3) `human:<local part>`; (4) `human:<slug of name>`; (5) unresolved (`HumanActorUnresolvedError`). `Derivation.verifier` runs that resolution and then checks the `[actors].humans` allow-list with core's `Actor.allowed`: an empty or absent list allows anyone, a non-empty one fails with `HumanActorNotAllowedError`, which is what `okfit verify`, `--revoke` and the language server's verify actions surface. okfit never stores an email; the trust signal reports `actor-not-allowed` (a `DriftReason`) for a verifier outside the list. The slug lowercases `name`, replaces runs of whitespace and characters outside `[A-Za-z0-9._-]` with `-`, and trims leading and trailing `-`.
- **Identity is read at merged config scope (P-15).** `Derivation.generatedBy` calls `Git.configGet(cwd, "user.name")` and `Git.configGet(cwd, "user.email")` with no `scope` option. Environment overrides (`GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `EMAIL`, `user.useConfigOnly`) are out of scope for phase 1.
- **`stale_after` is pure addition (P-19).** `Derivation.staleAfter(from, config)` is `from + (config.lifecycle?.default_stale_after ?? OkfitConfig.DEFAULTS.lifecycle.default_stale_after)`, falling back to 90 days. `from` should be `generated.at` when the provenance is `committed`, otherwise the caller's own `now`; re-stamp whenever `generated.at` changes.

Recommended stamping policy, followed end to end:

```ts
const by = yield* Derivation.generatedBy({ writer, cwd: path.dirname(file), config }); // P-16; agent needs actors.agent (P-17)
const provenance = yield* Derivation.generatedAt({ file, config });                    // P-2, P-9, P-39
const at = provenance._tag === "committed" ? Option.some(provenance.at) : Option.none(); // omit `at` until committed (P-10)
const staleAfter = Derivation.staleAfter(Option.getOrElse(at, () => now), config);       // P-19; `now` is the caller's
// serialisation is the CLI's: Schema.encodeSync(Timestamp) writes "...T08:00:00Z" after the P-18 core patch (P-41)
```

Frontmatter serialisation, the uncommitted policy's enforcement, `now`, layer composition (`Layer.mergeAll(Git.layer, GitHistory.layer).pipe(Layer.provideMerge(NodeServices.layer))`), exit codes, and everything `okfit init` writes belong to the CLI plan, not this package (P-30, P-41, P-44).

## Provenance

The `generated-at-drift` lint (`lint.generated_at_drift`, config default `"warn"`) is two
engine checks, `Provenance.bodyCheck` and `Provenance.gitCheck`, one per tier (issue #19).

Tier 1 applies to a concept that records `x-okfit-integrity.generated.body`: the
recorded digest is compared against
`Derivation.bodyDigest(concept.document.source)`, a pure comparison over
text already in memory with no git call and no filesystem read. Drift here
means the body has changed since it was last stamped -- never that a squash
or rebase merge minted a new author date for the commit that carried it.
Because the comparison is against the worktree, a body edited but not yet
committed reports immediately.

Tier 2 applies to a concept stamped before the digest field existed: the
original walk, one `Derivation.generatedAt` per concept, reporting when a
committed body's `generated.at` is missing or is not the derived instant
(compared as decoded `DateTime.Utc` values, never encoded strings). Tier 2
is silent for an uncommitted body and for a document outside a git
repository (tier 1 still reports there).

A concept with no `generated` block is skipped by both tiers. The lint
emits no `range` -- tier 1's message carries both digests and tier 2's
carries both instants and a 7-character sha, which is what a reader acts
on. It is a plain facade over `Derivation`, not a `Profile` member:
`severityFor`, the `[lint]` table, the renderers, the PostToolUse hook, and
the MCP `validate_bundle` tool all treat its `Diagnostic`s like every other
lint. It is total over severity
(S-28): when the resolved `generated-at-drift` severity is `"off"` it
returns `[]` before any per-concept work and before any git call, so it is
safe to call at any severity. The CLI (`okfit validate`, `okfit sync`'s own
reporting) also gates on `"off"` before calling at all; the two agree by
construction.

## License

[MIT](LICENSE)
