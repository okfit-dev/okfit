---
"@okfit/core": minor
---

## Breaking Changes

* `DiagnosticCode` has a new member, `markdown/<alias>`, the codes of a family core owns, and `Profile.reportSource` and a check's `source` can be `markdown`. An exhaustive match over either needs a case for it. No check reports a `markdown/` code yet.
* `CheckStatus` no longer has the string `"unavailable"`. A check that cannot run now says why: `{ unavailable: "<reason>" }`, and `Check.make` refuses a reason with no visible text. Migrate by replacing `status: "unavailable"` with `status: { unavailable: "why it cannot run" }`.
* `CheckStatus` has a new value, `disabled-by-front-end`, for a check that a front end switched off. Only a front end's switch gives it, so `Check.make` refuses a check that declares it. An exhaustive match over `CheckStatus` needs a case for it.

## Features

* `CORE_CODE_NAMESPACES` lists the code families core owns, each with the report source its findings carry. Today it holds `markdown`.
* `MarkdownCode` is the schema of a `markdown/<alias>` code.
* `coreNamespaceOf(code)` gives the core-owned family a code belongs to, or `undefined`.
* `CodeSource` is the type of a code's report source. `Profile.reportSource` now looks the source up where the code is defined.
