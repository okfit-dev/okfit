# Making a pull request

Follow these rules before you open a pull request against okfit. They cover where the work happens, how to write imports, where tests go, and how to write commits.

## Work on a branch

Never commit directly to `main`. Create a branch for each task and do the work there, so every change is reviewed before it merges into the branch other work builds on.

## Write imports the way okfit does

- End every relative import specifier in `.js`, even though the file on disk is `.ts`. ESM resolution needs the emitted extension.
- Prefix Node.js built-ins with `node:`.
- Put a type-only import in its own `import type` statement; never mix it into a value import.

```typescript
import { readFile } from "node:fs/promises";
import type { ExampleType } from "./example-module.js";
import { exampleValue } from "./example-module.js";
```

Bare package specifiers such as `effect` are not affected. These rules apply to relative and built-in specifiers only.

## Put tests in `__test__/`

Every package keeps its tests under `__test__/`. Nothing under `src/` is a test file. This includes the okfit agent plugin, whose BATS suite lives in `plugin/__test__/`. Reviewers enforce this rule; no tool checks it yet.

### Adding a test file

Where a test file sits and what it is called decide which test tier runs it. The [test tiers Decision](https://github.com/okfit-dev/okf/blob/main/bundles/tooling/decisions/test-tiers.md) explains the tiers; these are the steps you take:

- Name an end-to-end test `*.e2e.test.ts` (or `.tsx`) and give it the `e2e` module tag. The `e2e` tier runs it, unless it is listed as release-only or as an `okf` file (below); the `fast` tier does not.
- If a test that is not an e2e file builds a path to `dist/prod` from `import.meta`, itself or through a module it imports, add it to `FAST_BUILD_READS` in `lib/scripts/test-builds.ts`, so the `fast` tier builds the package it reads. A guard test in `@okfit/plugin` fails when the entry is missing.
- If only a release should run a file, or its depth changes what it checks, add it to `RELEASE_ONLY_TESTS` or `DEPTH_AWARE_TESTS` in `lib/scripts/test-tiers.ts`.
- Put a test that reads this repository's own pages, which are mounted from `okfit-dev/okf`, in a file of its own, and add it to `OKF_TESTS` in `lib/scripts/test-tiers.ts`. It belongs to the `okf` tier. In CI, only the OKF lane mounts the pages, so a reader left in another tier fails there or, if it skips on a missing file, passes for want of input. Such a test checks okfit, not the pages: a change to a page must not fail it. Nothing scans for a reader that is not listed. Tag a BATS case that reads the bundle `okf` instead, and `test:bats:okf` runs it.

## Write the commit

- Start the subject in conventional-commit form: `type(scope): summary`. The type and scope decide which changelog section the commit lands in.
- End the message with a `Signed-off-by:` trailer. This is the DCO sign-off and is required on every commit.
- Write the message to a file and commit with `/silk:commit-create`'s contract rather than passing a raw message string.
