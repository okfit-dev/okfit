# @okfit/sdk

What a plugin author imports: `definePlugin`, `defineProfile`, `defineStyleRule`, `defineStyle` and the types of a plugin. The contract itself is `@okfit/core`'s (`Plugin.ts`); this package only types it and adds `contract: 1`.

## Rules

- **It imports nothing at run time.** Every import in `src/` is an `import type` from `@okfit/core`, or a relative one. `__test__/built.test.ts` holds the built entry to it.
- **The built declarations name `@okfit/core` alone,** so it is a `dependency`. A type from `effect` or the kit reaches an author through core's own declarations, never by an import here.
- `definePlugin` refuses at compile time what `Plugin.decode` refuses at load time, where the compiler can see it: a type or tag a profile lists and the plugin does not define, and a key that does not exist. It judges nothing at run time.
- Tests live in `__test__/`, never in `src/`. A type test is a `@ts-expect-error` beside the value `Plugin.decode` refuses.
