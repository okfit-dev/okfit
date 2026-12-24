import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { assert, layer } from "@effect/vitest";
import { AjvInstanceValidator, InstanceValidator } from "@effected/plugin/testing/schema";
import { Effect } from "effect";

// The published document, judged by the effected tool's own validator (the engine `effected schema validate` runs, ajv
// strict mode under it): the instance engine the editors' language servers stand in for. The Effect side (decoding)
// cannot say what the document admits, and the document is what a user's editor reads.
const documentPath = fileURLToPath(new URL("../../../schemas/1.0/config.json", import.meta.url));

const loadDocument = Effect.promise(
	async () => JSON.parse(await readFile(documentPath, "utf8")) as Record<string, unknown>,
);

/** The findings the committed document gives an instance: an empty list is a pass. */
const findingsOf = (instance: unknown) =>
	Effect.gen(function* () {
		const document = yield* loadDocument;
		const validator = yield* InstanceValidator;
		return yield* validator.validate(document, instance);
	});

layer(AjvInstanceValidator.layer)("the published config schema, over documents a user writes", (it) => {
	it.effect("flags a misspelt core key, whatever its value", () =>
		Effect.gen(function* () {
			const findings = yield* findingsOf({ lint: { brokn_links: "off" } });
			assert.isAbove(findings.length, 0);
			assert.deepStrictEqual(
				findings.map((finding) => finding.path),
				["/lint/brokn_links"],
			);
		}),
	);

	it.effect("flags a core key with a level outside off, info, warn and error", () =>
		Effect.gen(function* () {
			const findings = yield* findingsOf({ lint: { broken_links: "oof" } });
			assert.deepStrictEqual(
				findings.map((finding) => [finding.path, finding.keyword]),
				[["/lint/broken_links", "enum"]],
			);
		}),
	);

	it.effect("takes read, and nothing else, as [bundle] access", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* findingsOf({ bundle: { access: "read" } }), []);
			const findings = yield* findingsOf({ bundle: { access: "read-write" } });
			assert.deepStrictEqual(
				findings.map((finding) => finding.path),
				["/bundle/access"],
			);
		}),
	);

	it.effect("accepts a profile's severities in [lint.<namespace>], beside the core keys", () =>
		Effect.gen(function* () {
			const findings = yield* findingsOf({
				lint: { broken_links: "error", stale: "off", recipes: { missing_photo: "warn" } },
			});
			assert.deepStrictEqual(findings, []);
		}),
	);

	it.effect("flags a level outside the four in a namespace table", () =>
		Effect.gen(function* () {
			const findings = yield* findingsOf({ lint: { recipes: { missing_photo: "loud" } } });
			assert.deepStrictEqual(
				findings.map((finding) => [finding.path, finding.keyword]),
				[["/lint/recipes/missing_photo", "enum"]],
			);
		}),
	);

	it.effect("flags a core key that holds a table, which only a namespace may", () =>
		Effect.gen(function* () {
			assert.isAbove((yield* findingsOf({ lint: { broken_links: { x: "off" } } })).length, 0);
		}),
	);

	it.effect("flags a misspelt key of a shape section, and accepts the correct table and shape = false", () =>
		Effect.gen(function* () {
			const section = (extra: Record<string, unknown>) => ({
				types: { Decision: { shape: { sections: { context: { heading: "Context", ...extra } } } } },
			});
			assert.isAbove((yield* findingsOf(section({ requried: false }))).length, 0);
			assert.deepStrictEqual(yield* findingsOf(section({ required: false })), []);
			assert.deepStrictEqual(yield* findingsOf({ types: { Decision: { shape: false } } }), []);
		}),
	);

	it.effect("accepts the family tables and an override, and flags a misspelt key of one", () =>
		Effect.gen(function* () {
			const accepted = {
				lint: { markdown: { default: "warn", line_length: "off" } },
				markdown: { rules: { "line-length": { max: 100, tables: false } } },
				overrides: {
					generated: {
						files: ["okf/generated/**", "!okf/generated/keep.md"],
						kinds: ["concept"],
						lint: {
							broken_links: "off",
							markdown: { default: "off" },
							"software-project": { publication_drift: "off" },
						},
						markdown: { rules: { "line-length": { max: 400 } } },
					},
				},
			};
			assert.deepStrictEqual(yield* findingsOf(accepted), []);
			const paths = (instance: unknown) =>
				Effect.map(findingsOf(instance), (findings) => findings.map((finding) => finding.path));
			assert.deepStrictEqual(yield* paths({ overrides: { a: { lint: { brokn_links: "off" } } } }), [
				"/overrides/a/lint/brokn_links",
			]);
			assert.lengthOf(yield* paths({ overrides: { a: { file: [] } } }), 1);
			assert.lengthOf(yield* paths({ overrides: { a: { files: [] } } }), 1);
		}),
	);
});
