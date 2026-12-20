import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Schema } from "effect";
import { CoreChecks } from "../src/CoreChecks.js";
import type { Scaffolds } from "../src/Facts.js";
import { Facts } from "../src/Facts.js";
import type { OkfitConfig } from "../src/OkfitConfig.js";
import { OkfitConfig as OkfitConfigCodec } from "../src/OkfitConfig.js";
import { Scaffold } from "../src/Scaffold.js";

// `scaffold-invalid`: a type whose scaffold cannot be built reports one finding, over `Facts.Scaffolds`, so a profile or a
// project that ships a scaffold no `okfit new` can use hears of it when it validates and not when someone first uses it.

const NOW = DateTime.makeUnsafe("2026-12-20T00:00:00Z");

const configOf = (types: Record<string, unknown>): OkfitConfig =>
	Schema.decodeUnknownSync(OkfitConfigCodec)({ concepts: { required: ["title", "description"] }, types });

/** The fact the engine serves: each declared type's `Scaffold.of`, held as a Result. */
const scaffoldsOf = (config: OkfitConfig): Scaffolds =>
	Object.fromEntries(Object.keys(config.types ?? {}).map((name) => [name, Scaffold.of(name, config)]));

const run = (scaffolds: Scaffolds) =>
	CoreChecks.scaffoldInvalid.run({ root: "/b", file: undefined, values: { scaffolds }, now: NOW });

const HIDDEN = `${String.fromCodePoint(0x1b)}[31m${String.fromCodePoint(0x202e)}x`;

describe("the scaffold-invalid check", () => {
	it.effect("reports a type whose template names an option the scaffold does not take", () =>
		Effect.gen(function* () {
			const found = yield* run(
				scaffoldsOf(
					configOf({
						Note: {
							scaffold: { options: { title: { description: "t", required: true } } },
						},
						Fine: {},
					}),
				),
			);
			assert.lengthOf(found, 1);
			assert.strictEqual(found[0]?.code, "scaffold-invalid");
			assert.strictEqual(found[0]?.file, "");
			assert.include(found[0]?.message ?? "", "Note");
			assert.include(found[0]?.message ?? "", "{description}");
		}),
	);

	it.effect("reports nothing when every scaffold builds, and for no type at all", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* run(scaffoldsOf(configOf({ A: {}, B: { description: "b" } }))), []);
			assert.deepStrictEqual(yield* run({}), []);
		}),
	);

	it.effect("reports one finding per failing type, in the order of the fact", () =>
		Effect.gen(function* () {
			const broken = { scaffold: { options: { title: { description: "t", required: true } } } };
			const found = yield* run(scaffoldsOf(configOf({ B: broken, A: broken })));
			assert.deepStrictEqual(
				found.map((entry) => entry.message.split(":")[0]),
				["Cannot make a B", "Cannot make a A"],
			);
		}),
	);

	it.effect("shows a hostile type or option name as one plain line", () =>
		Effect.gen(function* () {
			const found = yield* run(
				scaffoldsOf(
					configOf({
						[`T${HIDDEN}`]: { scaffold: { options: { title: { description: "t", required: true } } } },
					}),
				),
			);
			assert.lengthOf(found, 1);
			const message = found[0]?.message ?? "";
			assert.notMatch(message, /[\p{Cc}\p{Cf}]/u);
			assert.include(message, "<U+202E>");
		}),
	);

	it("reads Facts.Scaffolds at bundle scope, memoized, and is a core lint", () => {
		assert.deepStrictEqual(
			Object.values(CoreChecks.scaffoldInvalid.reads).map((key) => key.name),
			[Facts.Scaffolds.name],
		);
		assert.strictEqual(CoreChecks.scaffoldInvalid.scope, "bundle");
		assert.strictEqual(CoreChecks.scaffoldInvalid.kind, "memoized");
		assert.strictEqual(CoreChecks.scaffoldInvalid.source, "core.lint");
		assert.deepStrictEqual(CoreChecks.scaffoldInvalid.codes, ["scaffold-invalid"]);
	});
});
