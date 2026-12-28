---
"@okfit/ai-plugins": patch
---

## Bug Fixes

* The hook that keeps an agent from granting profile code no longer refuses a command only because it names a test file under `packages/cli/__test__/` or `packages/plugin/__test__/` next to a variable or a brace list, such as `git restore packages/cli/__test__/a.ts src/{b,c}.ts`. A written-out grant is still refused.
