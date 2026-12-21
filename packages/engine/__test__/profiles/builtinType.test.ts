import { assert, describe, it } from "@effect/vitest";
import { assertSame } from "@effected/plugin/testing";
import type { BuiltinProfile as Shipped } from "@okfit/profiles/builtin";
import { BUILTIN_PROFILES } from "@okfit/profiles/builtin";
import type { BuiltinProfile } from "../../src/profiles/resolver.js";

// The engine cannot import `@okfit/profiles/builtin` (boundaries.test.ts) and the profiles package cannot import the
// engine, so each declares the shape of a built-in profile. They are one type: this is where that is pinned, at compile
// time (`types:check` runs `assertSame`, vitest does not).

describe("the built-in profile type", { timeout: 60_000 }, () => {
	it("is the same type in the engine and in @okfit/profiles/builtin", () => {
		assertSame<Shipped, BuiltinProfile>();
		// What the distribution ships is what the resolver takes.
		const handed: ReadonlyArray<BuiltinProfile> = BUILTIN_PROFILES;
		assert.isAbove(handed.length, 0);
	});
});
