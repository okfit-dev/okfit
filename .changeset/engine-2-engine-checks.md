---
"@okfit/engine": minor
---

## Features

### Failures that every document shares fold into one

When a check fails the same way for every document (git unreachable, a held `index.lock`), the report used to carry the same finding once per document. The new `foldCheckFailures` takes the findings a front end is about to show and keeps the failure once, on the first document, with `(and N more documents)` appended. Findings that differ in text, check, bundle or severity each keep their own. A front end calls it after narrowing the report, so a run asked about one document still shows that document the failure.

```ts
import { foldCheckFailures } from "@okfit/engine";

const shown = foldCheckFailures(diagnostics);
```

### `untracked` judges files behind named references

A `name:path` resource that reaches a file in the project's own repository is now judged like any other cited path: `resource-ignored` and `resource-untracked` apply. A reference whose directory lies inside a declared checkout (a submodule or a path checkout) is skipped without asking git. `ReferenceRoot` gains an optional `own` flag that marks the first case.

## Performance

* After an edit, the check runner reruns only the checks whose inputs changed, instead of asking every check about every document. A typical edit in this repository's own bundle took roughly a quarter of the time in our measurement on one machine.
* `superseded-by-unresolved` reads only its own document's `superseded_by`, so a heading edit or an unrelated file no longer reruns it.
* A bundle that declares no reference no longer reruns `references` when another bundle is edited.
* `software-project/publication-drift` hashes no source while that code is `off`.
* A concept's trust signal is computed once and kept, so an edit recomputes the edited concept's signal only.

## Bug Fixes

* `Validate.run` ends its span exactly once, with the outcome of the step: a failed or refused bundle ends it as a failure, and an interruption can no longer leave it open. `okfit.diagnostics.count` now includes the `config-misplaced-key` findings a caller appends after the run (set `BundleInputs.entryIssues`).
* A failed `Validate.run` span exports only the error's tag. `describeFailure` and the other failure messages now scrub the repository and work tree paths, anything through a `.git` directory (including paths with spaces and Windows paths), and GitHub tokens wherever they sit. Git's own remedy text shows `<checkout>` where a path stood.
* An empty project root is warned about once, and the lints that judge a file against the project (`resources`, `surfaces`, `untracked`) report nothing for it. An unknown id in `disabledChecks` is logged.
