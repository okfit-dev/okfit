import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { OkfitConfig } from "../src/OkfitConfig.js";

const decode = Schema.decodeUnknownEffect(OkfitConfig);

const RAW = {
	lint: { markdown: { default: "warn", line_length: "off" } },
	markdown: { rules: { "line-length": { max: 100, tables: false } } },
	overrides: {
		generated: {
			files: ["okf/generated/**", "!okf/generated/keep.md"],
			kinds: ["concept"],
			lint: { broken_links: "off", markdown: { default: "off" }, "software-project": { publication_drift: "off" } },
			markdown: { rules: { "line-length": { max: 400 } } },
		},
	},
};

describe("family tables and overrides", () => {
	it.effect("decode, encode back and set no unknown path", () =>
		Effect.gen(function* () {
			const config = yield* decode(RAW);
			assert.isFalse(Object.hasOwn(config, "unknownPaths"));
			assert.deepStrictEqual({ ...config.extensions }, {});
			assert.deepStrictEqual(config.overrides?.generated?.kinds, ["concept"]);
			assert.deepStrictEqual(yield* Schema.encodeEffect(OkfitConfig)(config), RAW);
		}),
	);

	it.effect("merge by id and by key; an array is replaced whole", () =>
		Effect.gen(function* () {
			const local = yield* decode({ overrides: { generated: { lint: { stale: "off" } }, b: { files: ["x/**"] } } });
			const merged = OkfitConfig.merge(yield* decode(RAW), local);
			assert.deepStrictEqual(merged.overrides?.generated?.files, RAW.overrides.generated.files);
			assert.strictEqual(merged.overrides?.generated?.lint?.stale, "off");
			assert.strictEqual(merged.overrides?.generated?.lint?.broken_links, "off");
			const replaced = OkfitConfig.merge(merged, yield* decode({ overrides: { generated: { files: ["y/**"] } } }));
			assert.deepStrictEqual(replaced.overrides?.generated?.files, ["y/**"]);
		}),
	);

	it.effect("drop and name every key they do not know, whatever its value", () =>
		Effect.gen(function* () {
			const config = yield* decode({
				lint: { markdown: "warn" },
				markdown: { rule: {}, include: ["a"] },
				overrides: {
					"gen-a": {
						file: ["x"],
						files: ["x/**"],
						lint: { brokn_links: "nonsense", "a.b": 1 },
						markdown: { default: "off" },
					},
				},
			});
			assert.deepStrictEqual(Object.keys(config.unknownPaths ?? {}).sort(), [
				"lint.markdown",
				"markdown.include",
				"markdown.rule",
				"overrides.gen-a.file",
				'overrides.gen-a.lint."a.b"',
				"overrides.gen-a.lint.brokn_links",
				"overrides.gen-a.markdown.default",
			]);
			assert.deepStrictEqual({ ...config.overrides?.["gen-a"]?.lint }, {});
		}),
	);

	it.effect("refuse what can only be a mistake", () =>
		Effect.gen(function* () {
			const refused: ReadonlyArray<readonly [unknown, string]> = [
				[{ overrides: { Gen_A: { files: ["x"] } } }, "Gen_A"],
				[{ overrides: { a: { files: [] } } }, "files"],
				[{ overrides: { a: { files: ["!x/**"] } } }, "files"],
				[{ overrides: { a: { files: ["x/[ab"] } } }, "x/[ab"],
				[{ overrides: { a: { files: ["x/**", ""] } } }, 'got ""'],
				[{ overrides: { a: { files: ["x/**", "!"] } } }, 'after "!"'],
				[{ overrides: { a: { files: ["x\u202e"] } } }, "U+202E"],
				[{ overrides: { a: { kinds: [] } } }, "kinds"],
				[{ overrides: { a: { kinds: ["files"] } } }, "kinds"],
				[{ overrides: { a: { files: ["x"], lint: { markdown: { default: "loud" } } } } }, "default"],
				[{ markdown: { rules: { line_length: {} } } }, "line_length"],
				[{ lint: { markdown: { "a\u200b": "off" } } }, "U+200B"],
			];
			for (const [raw, named] of refused) {
				const error = yield* Effect.flip(decode(raw));
				assert.include(String(error), named, JSON.stringify(raw));
			}
		}),
	);
});
