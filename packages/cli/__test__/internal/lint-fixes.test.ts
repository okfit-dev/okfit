import { assert, describe, it } from "@effect/vitest";
import type { BundleEntry } from "@okfit/engine";
import { Effect, Option } from "effect";
import { checkCodes } from "../../src/internal/lint-fixes.js";

/** An entry whose loaded profile `fx` declares the code `c`: all that `checkCodes` reads of one. */
const WITH_PROFILE = {
	profile: Option.some({ name: "fx", manifest: { codes: { c: { description: "A code." } } } }),
} as unknown as BundleEntry;

describe("checkCodes", () => {
	it.effect("takes a core code, a markdown code, a loaded profile's code, and the namespace of either", () =>
		Effect.gen(function* () {
			yield* checkCodes(
				["broken-links", "markdown/no-bare-urls", "markdown/no-invisible-characters", "markdown", "fx/c", "fx"],
				[WITH_PROFILE],
			);
			yield* checkCodes([], []);
		}),
	);

	it.effect("refuses any other, naming each on one line", () =>
		Effect.gen(function* () {
			for (const code of ["nope", "fx", "fx/c", "markdown/", "markdown/MD009", "", "dangling\nlink"]) {
				const error = yield* Effect.flip(checkCodes([code, "broken-links"], []));
				assert.notInclude(error.message, "\n");
				assert.notInclude(error.message, "broken-links");
			}
			assert.include((yield* Effect.flip(checkCodes(["fx/d", "nope"], [WITH_PROFILE]))).message, "--code fx/d, nope:");
		}),
	);
});
