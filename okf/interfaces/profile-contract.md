---
type: Interface
title: The profile contract
description: What a profile is to okfit, the okfit-profile.toml manifest and its tables, the optional code module and the ProfileApi it receives, the namespaced ids and codes, the contract version, the reserved names, how a profile is loaded and matched, and the findings a refusal makes.
x-okfit-kind: api
resource: ../../packages/core/src/Profile.ts
status: draft
tags:
  - architecture
  - config
generated:
  by: okfit/claude-code
  at: 2026-12-27T00:22:19Z
x-okfit-integrity:
  generated:
    body: 7ea71017318330e5
---

# The profile contract

A profile is a **manifest** (data, always loaded) and an optional **code module** (a program, loaded only where
[the trust rules](../decisions/profile-code-trust.md) and [the grant](../decisions/profile-code-grants.md) allow it).
The contract is the part of `@okfit/core` a profile author depends on: the `Profile` object and the types it names.
Why it has this shape is [the Decision](../decisions/profile-contract.md); how config names a profile and where it
may live is [a profile resolves from a path or a package](../decisions/profile-resolution.md).

## The manifest

`okfit-profile.toml`, decoded by `Profile.decodeManifest(parsedToml)`: strict (an unknown key, at any depth, is a
problem, never silence), a `Result` of the manifest or a list of `ManifestProblem` (`path`, `message`), one per
problem. `Profile.Header` decodes the `[profile]` table alone, so an unsupported `contract` is named as such for a
manifest whose body this okfit cannot decode. The file must be called exactly `okfit-profile.toml`.

| Table | Holds |
| --- | --- |
| `[profile]` | `name` (required: the namespace of the profile's codes and check ids), `contract` (required: the contract major it was written for), `version` and `description` (informational, shown by `okfit context`), `checks` (the code module, a path relative to the manifest; absent means no code) |
| `[concepts]`, `[types.<Name>]`, `[tags.<name>]` | The same definition tables `okfit.toml` has, merged `DEFAULTS < profile < file`; a type may carry a `scaffold` and a [`shape`](okfit-config-schema.md#typesnameshape) (the sections of its concepts' bodies), which core's own `shape` check reads, so it is checked with the profile's code withheld |
| `[styles.<name>]` | [Writing styles](okfit-config-schema.md#stylesname-and-bundle-style) a bundle on this profile can select. The manifest cannot select one |
| `[bundle] non_concepts` | The only `[bundle]` key a profile contributes; the bundle's `name`, `path` and `profile` belong to the project |
| `[lint]` | A core code's default severity under this profile, restricted by `PROFILE_MAY_DEFAULT`: a key about a trust, provenance, confinement or config code is refused, naming the code |
| `[overrides.<id>]` | [Severities for some of the files](okfit-config-schema.md#overridesid), relative to the project root of the config that uses the profile. Its `lint` is held to `PROFILE_MAY_DEFAULT` as `[lint]` is, and it must have `files`, `kinds` or both. It beats a general `[lint]` key of the project, which changes it by writing the same id |
| `[markdown.rules.<id>]` | The settings of one markdown rule |
| `[codes.<name>]` | A code the profile owns: `description` and `default` severity, written without the namespace |
| `[checks.<name>]` | A check the code module must provide: `codes`, `scope` (`document`, `bundle` or `set`), `kind` (`memoized` or `opaque`) and optional `requires` (`git`, `disk`). A `document` check does not run for a file where all its codes are `off`, so give a check that reports about other files the scope `bundle` |
| `[[docs_presets]]` | The docs-surface presets the profile offers |
| `[layout]` | What `okfit init` scaffolds |

A profile's `[lint.<namespace>]` sub-table in the project's config sets the severity of its own codes
(`[lint.recipes] missing_photo = "off"`: the code's name with each hyphen written as an underscore, as core's own keys are); a key there the bundle's profile does not declare is `config-unknown-key`, and in a manifest a problem.
`default` is no key of a profile's own table: it sets nothing there and is reported the same way. It works in `[lint.markdown]`, a family core owns.
A manifest cannot carry `[profiles]`, `[checkouts]` or trust of any kind: the schema is closed and refuses them.
A path in `[layout]` or a preset is relative and stays inside the bundle (`Profile.bundlePathProblem`).

## Names, ids and codes

- A profile's `name` is a reference-style name (lower case, two to 32 characters; `Profile.NAMESPACE_PATTERN`). It is
  the namespace of every code and check the profile owns: `<namespace>/<name>`, qualified by the engine
  (`Profile.qualify`); the manifest's `[codes]` and `[checks]` keys are written without it.
- A local name starts with a lower-case letter and has at most 64 characters (`Profile.LOCAL_NAME_PATTERN`). It may
  not be `default` (the group key of a `[lint.<namespace>]` table) nor a name every object already has
  (`constructor`, `toString`).
- A namespace may not be `none`, a bare core `[lint]` key (today `stale`) or one of `core`, `okf`, `okfit`,
  `markdown`, `markdownlint`, `shape`, `style`, `security`, `profile` and `migrate`
  (`Profile.isReservedNamespace`). The bare lint keys grow with `LintTable`, so a later core key reserves its name.
- A diagnostic's `code` is a core conformance or lint code, a code of a family core owns (`markdown/<alias>`) or a
  profile code. There is no bare alias for a profile
  code: the five codes of the built-in `software-project` profile are `software-project/project-missing`,
  `project-multiple`, `project-not-at-root`, `publication-drift` and `publication-orphan`, set in
  `[lint.software-project]`. A profile's check may also emit a core lint code, never a conformance code or a core
  family's `markdown/<alias>`.
- Where a finding is reported from (`Profile.reportSource`): a conformance code is `core.conformance`, a core lint
  code `core.lint`, a `markdown/<alias>` code `markdown`, a profile code `profile`.

## The code module

The default export is `ProfileRegister`: `(api: ProfileApi) => ProfileModule`, where `ProfileModule` is
`{ checks }`. `ProfileApi` is a frozen copy of the values of the running okfit: `contract`, `Check`, `Facts`,
`Diagnostic`, `DiagnosticFix`, `DiagnosticRange`, `Effect`, `Path` and `Digest`. A module imports only types from `@okfit/core` and
builds every Effect with `api.Effect`, because a repository's dependencies and a globally installed okfit resolve
different copies of `effect` and the runner cannot run an Effect from another copy. A profile defines no facts: it
declares checks that read the facts `api.Facts` publishes, and a check that reads a key the engine does not supply
refuses the profile.

A check's diagnostic may carry a `fix` ([why](../decisions/fixes-on-diagnostics.md)), built with `api.DiagnosticFix.make` or as plain data: a one-line `title`,
`edits` (each `offset`, `length` and `content`, over the text of the diagnostic's own file without a byte order mark), and
`safe`. `okfit lint --fix` applies it when `safe` is `true`, and the editor offers it either way. okfit removes hidden
characters from the title and the text, ignores a `group`, and drops a fix whose edits overlap, leave the text or start or end
inside a character or a CRLF, that throws when it is read, or that is not of this form; the finding is reported all the same.
Several inserts at one offset are written in the order they are listed, before a replacement that starts there.

`api.Facts` is `ProfileFacts`, a frozen object of fifteen facts and not every fact core has: `Document`,
`LinkTargets`, `SupersededByTarget`, `Bundle`, `Now`, `TypeRules`, `Tags`, `Scaffolds`, `Actors`, `ConfigFile`,
`NonConcepts`, `Layout`, `DeclaredVersion`, `Walk` and `ReferencedConcepts`. A fact core adds for its own checks (`Outline`, `OutlineShape`,
`Markdown`, `MarkdownSettings`, `Shapes`, `Prose`, `Style`, `OverrideSelectors` and `UnknownLintKeys` today) is not in it and is no part of the contract until it is added on purpose
([why](../decisions/profile-contract.md)).

A check reads another bundle only through a published fact, and never loads one. That fact is `ReferencedConcepts` (bundle scope). It is a read-only map from a named reference to `{ bundle, id, body }`:

- The key is the reference as the bundle wrote it, with no space around it, such as `kit:modules/core.md`.
- `bundle` is the name of the bundle in the set, and `id` is the concept's id there.
- `body` is the digest of the concept's body, the one `x-okfit-renders[].body` is stamped with. A change of its frontmatter alone leaves it.

The map holds the path fields and body links that are a concept of a loaded bundle. It leaves out a name that is not declared, a bundle that is not mounted, a path that is missing or cannot be read, and a plain file. It is empty for a bundle that declares no references. It carries no text, frontmatter or path on disk of the other bundle. A check that reads it reruns only when an entry changes. On a keystroke the other bundles are as the last load left them.

## The contract version

`Profile.CONTRACT` is `{ current: 1, supported: [1, 1] }`; `Profile.supports(n)` is the test. A manifest written for
another major still decodes (its `[profile] contract` is any positive integer), so the loader can name it.

**Before okfit 1.0.0 the version does not move.** Contract 1 changes in place until then: a key, a table or a member may
be added to it and the number stays 1. An okfit released before such an addition answers `manifest-invalid` or
`code-failed` for a profile that uses it, so until 1.0.0 a profile and the okfit that reads it are upgraded together.

**What a new version means.** From okfit 1.0.0 on, any addition a profile can come to depend on is a new contract version: a
manifest key or table, a `ProfileApi` member, a new value of an existing key. An older okfit then refuses a newer profile as
`profile-contract-unsupported`, with the message "written for contract N; this okfit supports M", and not as
`manifest-invalid` (the strict decode meeting a key it does not know) or `code-failed` (the module reaching a member that
is not there). The loader reads `[profile] contract` on its own and first, so the refusal holds whatever else in the
manifest, the `[profile]` table included, this okfit cannot read. There is no separate version-floor key such as
`okfit = ">=x"`: the contract major is the floor. A change a profile written for the current contract keeps working under
(a fix, a clearer message) is not a new version.

## Loading

The engine's `loadProfile` is the one loader of every profile, built-in or not:

1. Read `[profile] contract` first; an unsupported major refuses the profile as `contract-unsupported`.
2. Decode the whole manifest strictly (`manifest-invalid`).
3. If the profile has code and the code is not withheld, call `register` with a frozen copy of the API, read its
   answer once (a throwing getter or a Proxy is `code-failed`), and match the checks to the manifest.
4. The match is exact: the same qualified ids, the same codes, scope, kind and requires (codes and requires as sets),
   status `implemented` and source `profile`; a check registered twice, registered and not declared, or declared and
   not registered is a `checks-mismatch`. A manifest that declares `[checks]` with no code module is one too.
5. Any refusal rejects the profile whole as `ProfileRejected` (`manifest-invalid`, `contract-unsupported`,
   `code-failed`, `checks-mismatch`), with one plain line per problem; nothing is half loaded.

The result, `LoadedProfile`, has the manifest, its definitions as a partial config, the checks and a code state:
`ran`, `none` (no code), `disallowed` (profile code is switched off) or `untrusted` (the trust rules or the grant
withhold it). In the last two the module is never imported, `checks` is empty, and `okfit context` and
`describe_vocabulary` list each declared check with the status `profile-code-disallowed` or `checkout-untrusted`.

A profile built into the okfit distribution (`BUILTIN_PROFILES` of `@okfit/profiles/builtin`; its default profile is
`@okfit/profiles/software-project`) loads through the same function and is never withheld. A front end passes that
list to the engine's `ProfileResolver.layer({ builtins })`; the engine imports neither subpath.

## What the user sees when a profile does not load

Three core lint codes, each with a `[lint]` key (`profile_unloadable`, `profile_contract_unsupported`,
`profile_code_skipped`) that a profile can never default and a checkout's own config cannot set:

- `profile-unloadable` (default `error`): the manifest, module, path or package was refused; one cleaned line, never
  an absolute path. The bundle validates against the defaults, or against the last good profile when a language
  server holds one. Also a code module that changed while it was loading: the manifest is kept, code from the module has already run, and none of its checks does.
- `profile-contract-unsupported` (default `error`): names the profile, its contract and the supported range.
- `profile-code-skipped` (default `info`): the profile has code that did not run; says why and how many checks.

An unknown built-in name in the string form of `[bundle] profile` keeps its older behaviour: a warning on stderr and
the defaults, not a finding.
