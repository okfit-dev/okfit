# @okfit/profiles

Opinionated layer over `@okfit/core`. Ships the `software-project` profile, written on core's public profile
contract (a manifest plus a code module: types, tags, fields, lint severities, codes, checks, docs presets, layout),
plus derivation code (`generated.at` from git, human actor from git config). Core stays opinion-free; everything that
says what a bundle *should* contain lives here.

## Layout

```text
src/
  index.ts            -- public barrel; never exports from internal/
  builtin.ts          -- `BUILTIN_PROFILES` (the subpath `@okfit/profiles/builtin`): the profiles okfit ships, each `{ manifest, register }`, which the front ends
                         (cli, mcp, lsp) hand to the engine's `ProfileResolver.layer`; the engine imports neither this subpath nor `./software-project`
  software-project/   -- the built-in profile, on core's contract (the subpath `@okfit/profiles/software-project`: `manifest` and, as the default export, `register`):
    manifest.ts         -- `manifest`: a typed literal of core's `ProfileManifest` (`[profile]`, `[concepts]`, `[bundle] non_concepts`, `[types]` with the Project scaffold and ten document shapes (their six lint codes `off`), `[styles]`,
                         `[tags]`, `[lint]`, `[codes]`, `[checks]`, `[[docs_presets]]`, `[layout]`); the README's TOML fence decodes to its definition tables
    styles.ts           -- `PLAIN`, the writing style `plain`: declared, selected by nobody, in our own words
    register.ts         -- `register(api)`: the two checks, built from `api` (`api.Check`, `api.Facts`, `api.Diagnostic`, `api.Effect`), never core imported by value
    project.ts          -- the `software-project/project` check (bundle scope, memoized, reads `Facts.Bundle`): `project-missing`, `project-multiple`, `project-not-at-root`
    publications.ts     -- the `software-project/publications` check (bundle scope, memoized, reads `Facts.Bundle` and `Facts.ReferencedConcepts`, needs Digest): `publication-drift` (a named source, `Publications.isNamedSource`, by the digest that fact holds, named only as the page wrote it), `publication-orphan` (never for a named source: the engine's `references` check reports it);
                         honours `off` per code, so a code set to `off` hashes no source
    presets/            -- the docs presets as manifest data (`DOCS_PRESETS`, one file per preset family)
  Trust.ts            -- Trust facade: signal/signals, evaluate, `verified-drift` as a check; `Trust.check` (@internal; memoized, document scope, reads
                         Facts.Document and Facts.Actors, needs Digest; built in under every profile, no clock read) is the `verified-drift` lint (it shares `integrityOf` and
                         `driftFinding` with the signal)
  Publications.ts     -- Publications facade: `resolveRef`, `isNamedSource` (a `<name>:<path>` source) and `rendersOf` (what a Publication renders), SURFACE_TYPE and PUBLICATION_TYPE; the check itself is `software-project/publications`
  GitHistory.ts       -- PathHistoryEntry, GitHistoryError, PathLogOptions, GitHistoryShape, GitHistory service (layer, makeTest, layerTest);
                         a thin adapter over `@effected/git`'s `Git.log` -- scopes the whole-repository log to one
                         path (`--follow`, `--diff-merges=first-parent`) and decodes it into `PathHistoryEntry`.
                         No `internal/` spawn modules remain: `Git.log` owns the spawn, the argv, the record
                         parsing, and the stderr classification.
  RepositoryGit.ts    -- inBundleRepository (a bundle-repository read: the kit's strict allow-list by default, its pin form
                         inside asConsumerRepository), asConsumerRepository (the grant, ignored inside a sealed scope),
                         asDeclaredCheckout (seals strict), RepositoryTrust (the Context.Reference behind both;
                         it and asConsumerRepository are @internal trust grants, kept on the index for the engine's
                         repositoryTrustFor, since the build does not strip @internal from the emitted types),
                         RepositoryConfigRefusedError (a refusal, keys redacted) and refusedRepositoryKeys
  BodyProvenance.ts   -- BodyCommitted | BodyUncommitted tagged union
  Derivation.ts       -- Writer, GitIdentity, the four actor errors (HumanActorUnresolvedError, AgentActorUnconfiguredError, ActorConfigInvalidError, HumanActorNotAllowedError), Derivation facade: body, digest, bodyDigest, contentDigest, generatedAt, digestBytes (bytes, CRLF folded to LF: a cited file's digest), humanActorId, generatedBy, verifier, staleAfter
                         bodyDigest/contentDigest are 16-hex SHA-256 prefixes via core's `Digest` service (`effect/crypto`) (issue #19); core holds the field, never computes it
  Canonical.ts        -- Canonical facade: contentInput (a Result: the exact string a content digest hashes, via
                         @effected/jsonc's RFC 8785 canonicalization), EXCLUDED_KEYS; ContentUnhashableError (an
                         unpaired surrogate is refused, never hashed; okfit#327)
  internal/body.ts    -- the normalised-body helper shared by Derivation and Canonical (breaks the import cycle)
  Provenance.ts       -- Provenance facade: `Provenance.bodyCheck` and `Provenance.gitCheck`, the generated-at-drift lint (S-8); not a Profile member;
                         ranges at generated.at's own value (phase 4 decision 2), range-less only when the concept's document has no frontmatter
                         Two tiers: x-okfit-integrity.generated.body when recorded (pure, no git, catches a dirty body), the git date walk otherwise
                         Registered as two engine checks, `Provenance.bodyCheck` (@internal; memoized, document scope, reads Facts.Document,
                         needs only Digest: tier 1) and `Provenance.gitCheck` (@internal; memoized, document scope, `requires: ["git", "disk"]`, reads Facts.Document, needs
                         GitFacts and Path (the document's file and directory are `Path.join` and `dirname` of the root): tier 2, one document at a time, every git answer asked of `GitFacts` (which the engine keeps per git
                         revision), over `Derivation.generatedAtWith` and `GitHistory.make(gitFacts)`; a document outside git answers [] and
                         says nothing for tier 1). Run one document at a time; a bundle outside git still reports tier 1
```

Tests live in `__test__/`, never in `src/`; see `__test__/CLAUDE.md`.

## Rules

- Effect v4 only, at the version in `catalog:effected`. `@okfit/core`, `@effected/git`, `@effected/glob`, `@effected/jsonc`, `@effected/markdown` and `@effected/walker` are peers (Convention A; digests hash through core's `Digest` service, jsonc canonicalizes, and glob is walker's own peer); nothing under `src/` imports `@effect/platform-node` or `node:child_process` directly — `GitHistory.layer` goes through `effect/process`.
- `src/software-project/` is reachable only through its own subpath (`@okfit/profiles/software-project`) and `@okfit/profiles/builtin`, never from `src/index.ts`: a front end imports `BUILTIN_PROFILES`, and the engine never names a profile. Nothing under `internal/` crosses the barrel.
- A profile's codes are namespaced under its name (`software-project/publication-drift`) and configured in `[lint.software-project]`; the old bare codes (`publication-drift`, `project-missing`, ...) and the top-level `[lint]` keys `publication_drift` and `publication_orphan` are gone with no alias.
- `Derivation` is package-global, not per profile. It never rewrites `generated.by` on re-derivation and never substitutes `now` for an uncommitted body — both are the caller's decision.
- No `process.cwd()` and no environment reads anywhere in `src/`: `writer` and `cwd` are explicit arguments (P-16).
- Relative imports use `.js` extensions; built-ins use `node:`; type imports are separate `import type` statements; TSDoc `@public` on every export from `src/`; tab indentation.
- `Context.Service` and `Schema.TaggedError` classes (`GitHistory`, `GitHistoryError`, `HumanActorUnresolvedError`, `AgentActorUnconfiguredError`) are declared inline; the bundler's default `_base` `ae-forgotten-export` suppression covers the synthesized base, so `effected.toml` lists no rules of its own.
- `software-project` sets `bundle.non_concepts` to `**/README.md`, `**/AGENTS.md`, `**/CONTRIBUTING.md`, `**/SKILL.md` (`**/` matches the bundle root too); core's `non-concept-unlisted` lint reads it.
- The `README.md` TOML fence is a test fixture: `__test__/SoftwareProject.test.ts` decodes it and deep-equals it against the `software-project` manifest's definition tables. Change both together.
