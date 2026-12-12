# @okfit/profiles

Opinionated layer over `@okfit/core`. Ships named profiles: a complete okfit
config value (types, tags, fields, lint severities) plus derivation code
(`generated.at` from git, human actor from git config). Core stays
opinion-free; everything that says what a bundle *should* contain lives here.

## Layout

```text
src/
  index.ts            -- public barrel; never exports from internal/
  Profile.ts          -- PROFILE_NAMES, ProfileName, Layout, LayoutDirectory, ProfileDiagnosticCode, ProfileDiagnostic, Profile
                         (`Profile.checks` is an @internal list of engine checks the profile adds for its bundles; software-project lists `Publications.check`)
  Trust.ts            -- Trust facade: signal/signals, evaluate, the `verified-drift` lint; `Trust.check` (@internal; memoized, document scope, reads
                         Facts.Document and Facts.Actors, needs Digest; built in under every profile, no clock read) shares `integrityOf` and
                         `driftFinding` with `Trust.lint`
  Publications.ts     -- Publications facade: the publication lints; `Publications.check` (@internal; id `publications`, memoized, bundle scope, reads
                         Facts.Bundle, needs Digest and no disk: every source it hashes is in the bundle) shares `publicationFindings` with `Publications.lint`
  SoftwareProject.ts  -- the software-project literal, layout, and check; NOT re-exported (reachable only via Profiles.softwareProject)
  Profiles.ts         -- Profiles facade: get(name), softwareProject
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
  Derivation.ts       -- Writer, GitIdentity, the four actor errors (HumanActorUnresolvedError, AgentActorUnconfiguredError, ActorConfigInvalidError, HumanActorNotAllowedError), Derivation facade: body, digest, bodyDigest, contentDigest, generatedAt, humanActorId, generatedBy, verifier, staleAfter
                         bodyDigest/contentDigest are 16-hex SHA-256 prefixes via core's `Digest` service (`effect/crypto`) (issue #19); core holds the field, never computes it
  Canonical.ts        -- Canonical facade: contentInput (a Result: the exact string a content digest hashes, via
                         @effected/jsonc's RFC 8785 canonicalization), EXCLUDED_KEYS; ContentUnhashableError (an
                         unpaired surrogate is refused, never hashed; okfit#327)
  internal/body.ts    -- the normalised-body helper shared by Derivation and Canonical (breaks the import cycle)
  Provenance.ts       -- Provenance facade: Provenance.lint(bundle, config, options?), the generated-at-drift lint (S-8); not a Profile member;
                         ranges at generated.at's own value (phase 4 decision 2), range-less only when the concept's document has no frontmatter
                         Two tiers: x-okfit-integrity.generated.body when recorded (pure, no git, catches a dirty body), the git date walk otherwise
                         Registered as two engine checks, `Provenance.bodyCheck` (@internal; memoized, document scope, reads Facts.Document,
                         needs only Digest: tier 1) and `Provenance.gitCheck` (@internal; memoized, document scope, `requires: ["git"]`, reads Facts.Document, needs
                         GitFacts: tier 2, one document at a time, every git answer asked of `GitFacts` (which the engine keeps per git
                         revision), over `Derivation.generatedAtWith` and `GitHistory.make(gitFacts)`; a document outside git answers [] and
                         says nothing for tier 1). `Provenance.lint` keeps the raw `Git | GitHistory | FileSystem | Path` services, shares the
                         per-concept judgement with the check, and ends with [] at the first NotARepositoryError.
                         `lint` is the two in sequence (tier 1 for every concept, then tier 2), so a bundle outside git still reports tier 1
```

Tests live in `__test__/`, never in `src/`; see `__test__/CLAUDE.md`.

## Rules

- Effect v4 only, at the version in `catalog:effected`. `@okfit/core`, `@effected/git`, `@effected/glob`, `@effected/jsonc`, `@effected/markdown` and `@effected/walker` are peers (Convention A; digests hash through core's `Digest` service, jsonc canonicalizes, and glob is walker's own peer); nothing under `src/` imports `@effect/platform-node` or `node:child_process` directly — `GitHistory.layer` goes through `effect/process`.
- `SoftwareProject.ts` is never re-exported from `src/index.ts`; `softwareProject` is reachable only as `Profiles.softwareProject`. Nothing under `internal/` crosses the barrel.
- `Derivation` is package-global, not per profile. It never rewrites `generated.by` on re-derivation and never substitutes `now` for an uncommitted body — both are the caller's decision.
- No `process.cwd()` and no environment reads anywhere in `src/`: `writer` and `cwd` are explicit arguments (P-16).
- Relative imports use `.js` extensions; built-ins use `node:`; type imports are separate `import type` statements; TSDoc `@public` on every export from `src/`; tab indentation.
- `Context.Service` and `Schema.TaggedError` classes (`GitHistory`, `GitHistoryError`, `HumanActorUnresolvedError`, `AgentActorUnconfiguredError`) are declared inline; the bundler's default `_base` `ae-forgotten-export` suppression covers the synthesized base, so `effected.toml` lists no rules of its own.
- `software-project` sets `bundle.non_concepts` to `**/README.md`, `**/AGENTS.md`, `**/CONTRIBUTING.md`, `**/SKILL.md` (`**/` matches the bundle root too); core's `non-concept-unlisted` lint reads it.
- The `README.md` TOML fence is a test fixture: `__test__/SoftwareProject.test.ts` decodes it and deep-equals it against the `software-project` literal. Change both together.
