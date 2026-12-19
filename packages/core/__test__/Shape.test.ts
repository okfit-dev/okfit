import { assert, describe, it } from "@effect/vitest";
import { Toml } from "@effected/toml";
import { Effect, Schema } from "effect";
import type { LintCode } from "../src/Diagnostic.js";
import { LintCode as LintCodeSchema } from "../src/Diagnostic.js";
import { OkfitConfig, okfitConfigDocumentFields } from "../src/OkfitConfig.js";
import { Shape } from "../src/Shape.js";

const decodeConfig = Schema.decodeUnknownSync(OkfitConfig);

/** The two shapes of the design's full example, as `software-project` declares them. */
const FULL_EXAMPLE = `
[types.Decision.shape]
order = ["context", "decision", "alternatives-rejected", "consequences"]

[types.Decision.shape.sections.context]
heading = "Context"

[types.Decision.shape.sections.decision]
heading = "Decision"

[types.Decision.shape.sections.alternatives-rejected]
heading = "Alternatives rejected"
aliases = ["Rejected", "Alternatives considered"]

[types.Decision.shape.sections.consequences]
heading = "Consequences"

[types.Runbook.shape]
order = ["trigger", "steps", "observable-end-state"]

[types.Runbook.shape.sections.trigger]
heading = "Trigger"

[types.Runbook.shape.sections.steps]
heading = "Steps"
contains = ["ordered_list"]
role = "procedure"

[types.Runbook.shape.sections.observable-end-state]
heading = "Observable end state"
aliases = ["End state"]
`;

const DECISION_TABLE = {
	order: ["context", "decision"],
	sections: { context: { heading: "Context" }, decision: { heading: "Decision", aliases: ["Choice"] } },
} as const;

/** The seven codes of the shape check, each with its `[lint]` key and its default severity (S7). */
const SHAPE_CODES = [
	["shape-section-missing", "shape_section_missing", "warning"],
	["shape-section-order", "shape_section_order", "info"],
	["shape-section-content", "shape_section_content", "warning"],
	["shape-section-unexpected", "shape_section_unexpected", "info"],
	["shape-section-duplicate", "shape_section_duplicate", "warning"],
	["shape-lead-missing", "shape_lead_missing", "warning"],
	["shape-section-words", "shape_section_words", "warning"],
] as const;

describe("Shape.Declaration in a config", () => {
	it.effect("decodes the Decision and Runbook tables of the design", () =>
		Effect.gen(function* () {
			const config = decodeConfig(yield* Toml.parse(FULL_EXAMPLE));
			assert.deepStrictEqual<unknown>(config.types, {
				Decision: {
					shape: {
						order: ["context", "decision", "alternatives-rejected", "consequences"],
						sections: {
							context: { heading: "Context" },
							decision: { heading: "Decision" },
							"alternatives-rejected": {
								heading: "Alternatives rejected",
								aliases: ["Rejected", "Alternatives considered"],
							},
							consequences: { heading: "Consequences" },
						},
					},
				},
				Runbook: {
					shape: {
						order: ["trigger", "steps", "observable-end-state"],
						sections: {
							trigger: { heading: "Trigger" },
							steps: { heading: "Steps", contains: ["ordered_list"], role: "procedure" },
							"observable-end-state": { heading: "Observable end state", aliases: ["End state"] },
						},
					},
				},
			});
		}),
	);

	it.effect("decodes every key of a section and of the table", () =>
		Effect.gen(function* () {
			const config = decodeConfig(
				yield* Toml.parse(`
[types.Spec.shape]
lead = "required"
extra_sections = "forbid"

[types.Spec.shape.sections.description]
heading = "Description"
aliases = ["About"]
required = false
allow_empty = true
contains = ["ordered_list", "unordered_list", "list", "table", "code_fence"]
min_links = 2
min_words = 50
role = "explanation"
`),
			);
			assert.deepStrictEqual<unknown>(config.types?.Spec?.shape, {
				lead: "required",
				extra_sections: "forbid",
				sections: {
					description: {
						heading: "Description",
						aliases: ["About"],
						required: false,
						allow_empty: true,
						contains: ["ordered_list", "unordered_list", "list", "table", "code_fence"],
						min_links: 2,
						min_words: 50,
						role: "explanation",
					},
				},
			});
		}),
	);

	it.effect("decodes shape = false, which turns a type's shape off", () =>
		Effect.gen(function* () {
			const config = decodeConfig(yield* Toml.parse("[types.Decision]\nshape = false\n"));
			assert.deepStrictEqual<unknown>(config.types, { Decision: { shape: false } });
		}),
	);

	it.effect("a type with no shape key decodes as before, and encodes back without one", () =>
		Effect.gen(function* () {
			const config = decodeConfig(yield* Toml.parse('[types.Note]\ndescription = "A note."\n'));
			assert.deepStrictEqual<unknown>(config.types, { Note: { description: "A note." } });
			const encoded = Schema.encodeSync(OkfitConfig)(decodeConfig(yield* Toml.parse(FULL_EXAMPLE)));
			assert.deepStrictEqual(
				(encoded.types as Record<string, { shape: unknown }>).Runbook?.shape,
				decodeConfig(yield* Toml.parse(FULL_EXAMPLE)).types?.Runbook?.shape,
			);
		}),
	);

	it("drops an unknown key at decode, as every other nested table of the config does", () => {
		// A plain decode never fails on an unknown key: the load rule is "never a validation error". Shape.unknownKeys reports it.
		const decode = Schema.decodeUnknownSync(Shape.Declaration);
		assert.deepStrictEqual<unknown>(decode({ sections: { a: { heading: "A", requried: false } } }), {
			sections: { a: { heading: "A" } },
		});
		assert.deepStrictEqual<unknown>(decode({ section: { a: { heading: "A" } } }), {});
		// Control: with excess keys refused, the same input fails, which is what the published JSON Schema closes.
		const strict = Schema.decodeUnknownSync(Shape.Declaration, { onExcessProperty: "error" });
		assert.doesNotThrow(() => strict({ sections: { a: { heading: "A" } } }));
		assert.throws(() => strict({ sections: { a: { heading: "A", requried: false } } }));
	});
	it("rejects a value outside a key's vocabulary", () => {
		const decode = Schema.decodeUnknownSync(Shape.Declaration);
		for (const bad of [
			{ lead: "always" },
			{ extra_sections: "deny" },
			{ order: ["Not Kebab"] },
			{ sections: { "Not Kebab": { heading: "A" } } },
			{ sections: { a: { heading: "A", contains: ["paragraph"] } } },
			{ sections: { a: { heading: "A", min_links: -1 } } },
			{ sections: { a: { heading: "A", min_links: 1.5 } } },
			{ sections: { a: { heading: "A", min_words: 0 } } },
			{ sections: { a: { heading: "A", role: "tutorial" } } },
			{ sections: { a: { heading: "A", required: "yes" } } },
			true,
		]) {
			assert.throws(() => decode(bad), undefined, undefined, JSON.stringify(bad));
		}
		// Control: the vocabulary's own edge values decode.
		assert.doesNotThrow(() =>
			decode({ order: ["a-1", "b"], sections: { "a-1": { heading: "A", min_links: 0, min_words: 1 } } }),
		);
	});

	it("lets a layer relax a section without restating its heading", () => {
		const decode = Schema.decodeUnknownSync(Shape.Declaration);
		assert.deepStrictEqual<unknown>(decode({ sections: { consequences: { required: false } } }), {
			sections: { consequences: { required: false } },
		});
	});
});

describe("Shape.unknownKeys", () => {
	const typos = (types: unknown): ReadonlyArray<string> => Shape.unknownKeys({ types });

	it("names a misspelt key of a section, of the table and a misspelt table, as dotted paths", () => {
		assert.deepStrictEqual(
			typos({
				Decision: {
					shape: {
						ordr: ["context"],
						section: { context: { heading: "Context" } },
						sections: { context: { heading: "Context", requried: false, alises: ["x"] }, why: { heading: "Why" } },
					},
				},
			}),
			[
				"types.Decision.shape.ordr",
				"types.Decision.shape.section",
				"types.Decision.shape.sections.context.requried",
				"types.Decision.shape.sections.context.alises",
			],
		);
	});

	it("names nothing for a correct shape, `shape = false`, a type with no shape or input that is not a table", () => {
		assert.deepStrictEqual(typos({ Decision: { shape: DECISION_TABLE } }), []);
		assert.deepStrictEqual(typos({ Decision: { shape: false }, Note: {}, Odd: "text", Other: { shape: [1] } }), []);
		assert.deepStrictEqual(Shape.unknownKeys(undefined), []);
		assert.deepStrictEqual(Shape.unknownKeys({ types: [] }), []);
		assert.deepStrictEqual(Shape.unknownKeys({ types: { Decision: { shape: { sections: [] } } } }), []);
	});

	it("quotes a key that is not a plain word, and survives a key named like a prototype member", () => {
		assert.deepStrictEqual(typos({ "A.B": { shape: { x: 1 } } }), ['types."A.B".shape.x']);
		const hostile = JSON.parse('{"__proto__": {"shape": {"__proto__": 1}}, "constructor": {"shape": {"bad": 1}}}');
		assert.deepStrictEqual(typos(hostile), ["types.__proto__.shape.__proto__", "types.constructor.shape.bad"]);
	});

	it("rides the config decode in `unknownKeys`, which merges by path and is never encoded back", () => {
		const raw = { types: { Decision: { shape: { sections: { context: { heading: "Context", requried: false } } } } } };
		const config = decodeConfig(raw);
		assert.deepStrictEqual<unknown>(config.unknownKeys, { "types.Decision.shape.sections.context.requried": true });
		// The typo is not in the decoded shape, and no key of the config is a typo's.
		assert.deepStrictEqual<unknown>(config.types?.Decision?.shape, { sections: { context: { heading: "Context" } } });
		assert.deepStrictEqual(config.extensions, {});
		// Encoding writes the declared tables only: the typo does not come back and no `unknownKeys` key appears.
		const encoded = Schema.encodeSync(OkfitConfig)(config);
		assert.isFalse("unknownKeys" in encoded);
		assert.deepStrictEqual<unknown>(encoded.types, {
			Decision: { shape: { sections: { context: { heading: "Context" } } } },
		});
		// Layers union: a typo of a lower layer is still reported when a higher layer has its own.
		const higher = decodeConfig({ types: { Decision: { shape: { lead: "required", ledd: 1 } } } });
		assert.deepStrictEqual(Object.keys(OkfitConfig.merge(config, higher).unknownKeys ?? {}).sort(), [
			"types.Decision.shape.ledd",
			"types.Decision.shape.sections.context.requried",
		]);
		// A config with no typo carries no key at all, so every existing config decodes as before.
		assert.isFalse("unknownKeys" in decodeConfig({ types: { Decision: { shape: DECISION_TABLE } } }));
		// A user's own top-level `unknownKeys` is an unknown top-level key like any other.
		assert.deepStrictEqual(Object.keys(decodeConfig({ unknownKeys: { a: true } }).extensions), ["unknownKeys"]);
	});
});

describe("the shape codes", () => {
	it("are lint codes with the defaults of S7", () => {
		for (const [code, key, severity] of SHAPE_CODES) {
			assert.isTrue(LintCodeSchema.literals.includes(code as LintCode), code);
			assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, code), severity, code);
			assert.strictEqual(
				OkfitConfig.severityFor({ lint: { [key]: "off" }, extensions: {} }, code),
				"off",
				`${code} off`,
			);
			assert.strictEqual(
				OkfitConfig.severityFor({ lint: { [key]: "error" }, extensions: {} }, code),
				"error",
				`${code} error`,
			);
		}
	});

	it("each has its [lint] key in the config", () => {
		const decoded = decodeConfig({ lint: Object.fromEntries(SHAPE_CODES.map(([, key]) => [key, "info"])) });
		assert.deepStrictEqual(
			Object.keys(decoded.lint ?? {}),
			SHAPE_CODES.map(([, key]) => key),
		);
		assert.throws(() => decodeConfig({ lint: { shape_section_missing: "loud" } }));
	});

	it("shape-section-words is declared and planned: nothing in this slice raises it", () => {
		// The words check waits for the kit's prose view (S19); this names the code for the coverage list in the engine's parity test.
		assert.isTrue(LintCodeSchema.literals.includes("shape-section-words"));
	});
});

describe("merging shapes by layer", () => {
	const profile = decodeConfig({
		types: {
			Decision: {
				description: "A decision.",
				shape: {
					order: ["context", "decision", "alternatives-rejected", "consequences"],
					sections: {
						context: { heading: "Context" },
						decision: { heading: "Decision" },
						"alternatives-rejected": { heading: "Alternatives rejected", aliases: ["Rejected"] },
						consequences: { heading: "Consequences", contains: ["list"] },
					},
				},
			},
		},
	});

	it("merges the sections key by key and replaces `order` whole", () => {
		const file = decodeConfig({
			types: {
				Decision: {
					shape: {
						order: ["context", "decision", "limits", "consequences"],
						sections: {
							consequences: { required: false },
							limits: { heading: "Limits" },
						},
					},
				},
			},
		});
		const merged = OkfitConfig.merge(OkfitConfig.merge(OkfitConfig.DEFAULTS, profile), file);
		assert.deepStrictEqual<unknown>(merged.types?.Decision, {
			description: "A decision.",
			shape: {
				// A list replaces a list: `alternatives-rejected` is dropped from the order.
				order: ["context", "decision", "limits", "consequences"],
				sections: {
					context: { heading: "Context" },
					decision: { heading: "Decision" },
					// A key of a section merges into the profile's: the heading and `contains` stay, `required` is added.
					"alternatives-rejected": { heading: "Alternatives rejected", aliases: ["Rejected"] },
					consequences: { heading: "Consequences", contains: ["list"], required: false },
					limits: { heading: "Limits" },
				},
			},
		});
	});

	it("an added section is unordered while the layer does not restate `order`", () => {
		const file = decodeConfig({ types: { Decision: { shape: { sections: { limits: { heading: "Limits" } } } } } });
		const shape = OkfitConfig.merge(profile, file).types?.Decision?.shape;
		assert.deepStrictEqual(shape === false ? [] : shape?.order, [
			"context",
			"decision",
			"alternatives-rejected",
			"consequences",
		]);
		assert.deepStrictEqual(Object.keys(shape === false ? {} : (shape?.sections ?? {})).sort(), [
			"alternatives-rejected",
			"consequences",
			"context",
			"decision",
			"limits",
		]);
	});

	it("shape = false in a later layer wins, and a later table starts from nothing", () => {
		const off = decodeConfig({ types: { Decision: { shape: false } } });
		assert.strictEqual(OkfitConfig.merge(profile, off).types?.Decision?.shape, false);
		const fresh = decodeConfig({ types: { Decision: { shape: { sections: { why: { heading: "Why" } } } } } });
		assert.deepStrictEqual<unknown>(OkfitConfig.merge(OkfitConfig.merge(profile, off), fresh).types?.Decision?.shape, {
			sections: { why: { heading: "Why" } },
		});
		// A layer that leaves `shape` alone keeps the profile's.
		const other = decodeConfig({ types: { Decision: { description: "Changed." } } });
		assert.deepStrictEqual(OkfitConfig.merge(profile, other).types?.Decision?.shape, profile.types?.Decision?.shape);
	});
});

describe("merging shapes: shape = false and a later table, whatever the grouping", () => {
	const table = (heading: string, extra: Record<string, unknown> = {}) => ({
		sections: { [heading.toLowerCase()]: { heading, ...extra } },
	});
	const layer = (shape: unknown): OkfitConfig =>
		shape === undefined ? { extensions: {} } : decodeConfig({ types: { Decision: { shape } } });
	const shapeOf = (config: OkfitConfig) => config.types?.Decision?.shape;
	const merge = OkfitConfig.merge;

	it("a table over false starts from nothing when the file and the local file merge before the profile", () => {
		// The resolver's grouping: merge(merge(DEFAULTS, profile), merge(file, local)).
		const profile = layer(table("Context", { required: true }));
		const file = layer(false);
		const local = layer(table("Why"));
		const real = merge(merge(OkfitConfig.DEFAULTS, profile), merge(file, local));
		assert.deepStrictEqual<unknown>(shapeOf(real), table("Why"));
		// The left fold, which is the rule as documented, gives the same.
		assert.deepStrictEqual<unknown>(
			shapeOf(merge(merge(merge(OkfitConfig.DEFAULTS, profile), file), local)),
			table("Why"),
		);
		// Control: without the `false`, the profile's section stays.
		const kept = merge(merge(OkfitConfig.DEFAULTS, profile), merge(layer(undefined), local));
		assert.deepStrictEqual<unknown>(Object.keys((shapeOf(kept) as { sections: object }).sections).sort(), [
			"context",
			"why",
		]);
	});

	it("keeps no trace of the rule in the decoded value or the encoded file", () => {
		const merged = merge(layer(false), layer(table("Why")));
		const value = shapeOf(merged);
		assert.deepStrictEqual<unknown>(value, table("Why"));
		assert.deepStrictEqual(Object.keys(value as object), ["sections"]);
		// The mark is not enumerable: no spread, `Object.assign` or structural comparison sees it.
		assert.deepStrictEqual(
			Reflect.ownKeys(value as object).filter((key) => Object.prototype.propertyIsEnumerable.call(value, key)),
			["sections"],
		);
		assert.strictEqual(JSON.stringify(value), JSON.stringify(table("Why")));
		const encoded = Schema.encodeSync(OkfitConfig)(merged);
		assert.strictEqual(JSON.stringify(encoded.types), JSON.stringify({ Decision: { shape: table("Why") } }));
	});

	it("is associative: four layers, each absent, false or a table, in every grouping, equal the left fold", () => {
		const options: ReadonlyArray<unknown> = [
			undefined,
			false,
			table("Context", { required: true }),
			{ order: ["why"], sections: { why: { heading: "Why", required: false } } },
		];
		const spec = (layers: ReadonlyArray<unknown>): unknown => {
			let state: unknown;
			for (const next of layers) {
				if (next === undefined) continue;
				if (next === false || state === undefined || state === false) state = next;
				else state = shapeOf(merge(layer(state), layer(next)));
			}
			return state;
		};
		const groupings: ReadonlyArray<(l: ReadonlyArray<OkfitConfig>) => OkfitConfig> = [
			([a, b, c, d]) => merge(merge(merge(a as OkfitConfig, b as OkfitConfig), c as OkfitConfig), d as OkfitConfig),
			([a, b, c, d]) => merge(merge(a as OkfitConfig, merge(b as OkfitConfig, c as OkfitConfig)), d as OkfitConfig),
			([a, b, c, d]) => merge(merge(a as OkfitConfig, b as OkfitConfig), merge(c as OkfitConfig, d as OkfitConfig)),
			([a, b, c, d]) => merge(a as OkfitConfig, merge(merge(b as OkfitConfig, c as OkfitConfig), d as OkfitConfig)),
			([a, b, c, d]) => merge(a as OkfitConfig, merge(b as OkfitConfig, merge(c as OkfitConfig, d as OkfitConfig))),
		];
		let cases = 0;
		for (const a of options)
			for (const b of options)
				for (const c of options)
					for (const d of options) {
						const layers = [a, b, c, d];
						const expected = JSON.stringify(spec(layers) ?? null);
						for (const [index, group] of groupings.entries()) {
							assert.strictEqual(
								JSON.stringify(shapeOf(group(layers.map(layer))) ?? null),
								expected,
								`${JSON.stringify(layers)} grouping ${index}`,
							);
							cases++;
						}
					}
		assert.strictEqual(cases, 256 * 5);
	});
});

describe("the config JSON Schema", () => {
	const document = () =>
		Schema.toJsonSchemaDocument(okfitConfigDocumentFields, { onExcessProperty: "error" }).schema as Record<
			string,
			unknown
		>;

	it("describes [types.<Name>.shape] with closed tables, and every shape key", () => {
		const types = (document().properties as Record<string, Record<string, unknown>>).types as Record<string, unknown>;
		const type = types.additionalProperties as Record<string, unknown>;
		const shape = (type.properties as Record<string, Record<string, unknown>>).shape as Record<string, unknown>;
		const text = JSON.stringify(shape);
		assert.isTrue(text.includes('"const":false') || text.includes('"enum":[false]'), "shape = false is allowed");
		const table = (shape.anyOf as ReadonlyArray<Record<string, unknown>>).find((member) => member.type === "object");
		assert.isDefined(table);
		assert.strictEqual(table?.additionalProperties, false);
		const props = table?.properties as Record<string, Record<string, unknown>>;
		assert.deepStrictEqual(Object.keys(props).sort(), ["extra_sections", "lead", "order", "sections"]);
		const sections = props.sections?.additionalProperties as Record<string, unknown>;
		assert.strictEqual(sections.additionalProperties, false);
		assert.deepStrictEqual(Object.keys(sections.properties as object).sort(), [
			"aliases",
			"allow_empty",
			"contains",
			"heading",
			"min_links",
			"min_words",
			"required",
			"role",
		]);
		const names = props.sections?.propertyNames as Record<string, unknown> | undefined;
		assert.isString(names?.pattern);
	});
});
