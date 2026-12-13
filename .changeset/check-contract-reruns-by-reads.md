---
"@okfit/core": minor
---

## Breaking Changes

Every lint now runs as a check that the engine reruns by what it read, so core no longer exports a function that runs them all. `@okfit/engine` runs the checks, and `okfit validate`, `okfit lint`, the MCP server and the language server report the same findings as before.

* `Validate.lint` and `Validate.all` are removed. `Validate.conformance` and `ValidationReport` stay.
* `ValidateOptions` is removed.
* `LINT_CODE_ORDER` lists the lint codes in the order they report in.

**Migration:** a caller that ran `Validate.lint` over a loaded bundle runs the engine instead (`@okfit/engine`'s `run`, or an engine built with `makeEngine`), whose report carries the same lint findings. A caller that wanted a code left out passes `disabledChecks` to the engine, or sets the code to `off` in `[lint]`.

## Features

### The check contract

A check is declared in `@okfit/core` as data plus an Effect: its `id`, the `codes` it may emit, its report `source`, `scope` (`document`, `bundle` or `set`), `status`, the facts it `reads`, the outside state it `requires` and a `kind`. `Check.make` builds one and throws, as a programming error, on a check with no code, a namespaced code, a memoized check that declares `refresh`, an opaque check that declares `requires`, or a bundle- or set-scope check that reads a document-scope fact.

* `memoized` checks run again only when a fact they read changed. A memoized check's `run` takes a `MemoizedInput` (root, file and the read values) with no clock, so one that reads `now` does not compile: it reads `Facts.Now`.
* `opaque` checks read what the engine cannot see and follow an optional `RefreshPolicy`: a `maxAge`, or a pure `check` over the facts it lists that answers a boolean, `Check.refresh(reason)` or `Check.reuse(reason)`. Their `run` takes an `OpaqueInput`, which adds `now`.
* `requires: ["git" | "disk"]` lets a memoized check use the engine's `GitFacts` and `DiskFacts`. `Check.make` types the check's requirements as `Digest` plus the services it declares, so a `run` that needs git without declaring it does not compile.
* The types `Check`, `CheckDeclaration`, `AnyCheck`, `MemoizedInput`, `OpaqueInput`, `CheckReads`, `CheckScope`, `CheckStatus`, `ReadValues`, `RefreshPolicy` and `RefreshAnswer` are exported.

### Facts

`Facts` names what a check can read: `Facts.Document` (one file's parse), `Facts.LinkTargets` and `Facts.Bundle`, then `Facts.Now` (the clock, set scope), the narrow config projections `Facts.TypeRules`, `Facts.Actors`, `Facts.ConfigFile` and `Facts.NonConcepts`, and `Facts.Layout`, `Facts.DeclaredVersion` and `Facts.Walk`. A check reads only its part of the config, so another key's change does not rerun it.

### Outside state

`GitFacts` and `DiskFacts` (with their shapes, `EngineFactServices`, `OutsideState` and `OutsideService`) are the services a check that declares `requires` is given. `DiskFacts` answers `exists`, `stat`, `lstat`, `realPath`, `confinedReal`, `relativeWithin` and `matches`.

### Every lint is a check

`CoreChecks` holds a check for each lint core reports: `broken-links`, the per-document lints, the bundle-level lints (`config-unknown-key`, `config-okf-version-stale`, both halves of `actor-email`, `missing-index`) and the load-time findings (`load-walk` and `load-document`). The conformance tier stays `Validate.conformance`.

* `isLintCode` is the one guard for a lint code.
* `loadTimeLint(bundle, severity)` answers the load-time findings, the ones the two load-time checks give, for a caller that holds a bundle.
* `Derive.layout(bundle)` builds the layout that `missing-index` reads; it is `@internal`, public only so the engine shares it.

### A loader that can be driven in pieces

`Bundle.load` is now the composition of four steps that are each exported: `Bundle.read` (walk the bundle and read every Markdown file, parsing nothing), `Bundle.readFile` (read one file), `Bundle.parseFile` (parse one file's text, purely) and `Bundle.assemble` (build the `LoadedBundle` from a read and the parsed files, parsing any entry that has no parse yet). A caller that holds parsed files can reparse one and assemble again instead of loading the whole bundle. The result of `Bundle.load` is unchanged. The new `BundleRead`, `BundleReadEntry` and `ParsedFile` types describe the pieces.

### Per-document links

* `Graph.documentEdges(concept, targets)` returns the edges of one document, each with the kind of its target node, so a dangling link is `kind: "missing"`. They match the edges `Graph.fromBundle` holds for that document.
* `Graph.linkTargets(bundle)` returns what every document's links resolve against: the walked files, the concept ids, the root fallback and each concept's heading slugs.
* `Graph.resolveIn(targets, from, raw, field?)` resolves a link over those targets, with the same answer as `Graph.resolve`.
* `LinkTargets.equals(a, b)` is true when no link in any document could resolve or anchor differently, whatever else changed. A prose edit leaves two values equal.
