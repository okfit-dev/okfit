import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { Bundle } from "../src/Bundle.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { lintOf } from "./utils/lintChecks.js";
import { platformWithFaults } from "./utils/memPlatform.js";

/** The `code` findings over one concept `/b/a.md`, as their messages. */
const messages = (frontmatter: string, config: Parameters<typeof OkfitConfig.merge>[1], code: string) =>
	Effect.gen(function* () {
		const bundle = yield* Bundle.load({ root: "/b" });
		return lintOf(bundle, OkfitConfig.merge(OkfitConfig.DEFAULTS, config))
			.filter((d) => d.code === code)
			.map((d) => d.message);
	}).pipe(Effect.provide(platformWithFaults({ "/b/a.md": `---\n${frontmatter}\n---\n\n# A\n` }, {})));

describe("a name every object inherits is not a declaration (#545)", () => {
	for (const name of ["constructor", "toString"]) {
		it.effect(`a type named ${name} is unknown until [types] declares it`, () =>
			Effect.gen(function* () {
				const of = (types: Record<string, object>) =>
					messages(`type: ${name}`, { types, extensions: {} }, "unknown-type");
				assert.deepStrictEqual(yield* of({ Decision: {} }), [`Type "${name}" is not declared in [types]`]);
				assert.deepStrictEqual(yield* of({ Decision: {}, [name]: {} }), []);
			}),
		);

		it.effect(`a field value ${name} is unknown until the field lists it`, () =>
			Effect.gen(function* () {
				const of = (values: Record<string, string>) =>
					messages(
						`type: Decision\nx-kind: ${name}`,
						{ types: { Decision: { fields: { "x-kind": { description: "A kind.", values } } } }, extensions: {} },
						"field-value-unknown",
					);
				assert.deepStrictEqual(yield* of({ one: "The one." }), [`Value "${name}" for "x-kind" is not one of: one`]);
				assert.deepStrictEqual(yield* of({ one: "The one.", [name]: "Listed." }), []);
			}),
		);

		it.effect(`a required key ${name} is missing until the concept writes it`, () =>
			Effect.gen(function* () {
				const config = { types: { Decision: { required: [name] } }, extensions: {} };
				assert.deepStrictEqual(yield* messages("type: Decision", config, "required-key-missing"), [
					`Required key "${name}" is missing`,
				]);
				assert.deepStrictEqual(yield* messages(`type: Decision\n${name}: x`, config, "required-key-missing"), []);
			}),
		);
	}
});
