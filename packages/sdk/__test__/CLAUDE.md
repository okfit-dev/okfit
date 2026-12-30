# @okfit/sdk tests

```text
__test__/
  index.test.ts   # definePlugin and defineProfile: what they return, that it decodes, and what does not compile
  built.test.ts   # the built package (dist/prod): no import at run time, declarations over @okfit/core alone, the README's plugins compile with `declaration` on; named in FAST_BUILD_READS
```

`@effect/vitest` with `assert`, never `expect`.
