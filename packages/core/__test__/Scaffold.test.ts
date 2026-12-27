import { assert, describe, it } from "@effect/vitest";
import { MarkdownOutline } from "@effected/markdown";
import { Toml } from "@effected/toml";
import { DateTime, Effect, Option, Result, Schema } from "effect";
import { Actor } from "../src/Actor.js";
import { Bundle } from "../src/Bundle.js";
import type { OkfitConfig } from "../src/OkfitConfig.js";
import { OkfitConfig as OkfitConfigCodec } from "../src/OkfitConfig.js";
import { Scaffold } from "../src/Scaffold.js";
import type { ShapeDeclaration } from "../src/Shape.js";
import { Shape } from "../src/Shape.js";
import { definitionOf } from "./utils/scaffold.js";

const now = DateTime.makeUnsafe("2026-12-18T10:00:00Z");
const actor = Schema.decodeSync(Actor)("okfit/claude-code");
const decodeConfig = Schema.decodeUnknownEffect(OkfitConfigCodec);

/** The part of the software-project config the derived scaffolds read: concepts.required and per-type keys. */
const softwareProject: OkfitConfig = {
	concepts: { required: ["title", "description"], tags: { required: [] } },
	types: {
		Decision: {
			description: "A choice made, the alternatives rejected, and why.",
			require_verified: true,
			fields: { supersedes: { description: "The Decision this one replaces.", kind: "path" } },
		},
		Module: {
			required: ["resource", "x-okfit-kind"],
			fields: {
				"x-okfit-kind": {
					description: "What sort of unit this is.",
					values: { package: "A publishable npm package.", website: "A docs site." },
				},
				resource: { description: "A path relative to this concept file.", kind: "path" },
			},
		},
		Reference: { required: ["sources"] },
	},
	extensions: {},
};

const render = (
	typeName: string,
	options: Readonly<Record<string, string>>,
	config: OkfitConfig = softwareProject,
	withActor = true,
) =>
	Scaffold.render(
		definitionOf(typeName, config, { directory: `${typeName.toLowerCase()}s` }),
		options,
		withActor ? { now, actor } : { now },
	);

const rendered = (result: ReturnType<typeof render>) => {
	if (Result.isFailure(result)) throw new Error(`render failed: ${result.failure.message}`);
	return result.success;
};

describe("Scaffold.render, a derived scaffold", () => {
	it("writes Decision's file path and text", () => {
		const out = rendered(render("Decision", { title: "Use Effect v4", description: "Why we moved." }));
		assert.strictEqual(out.file, "decisions/use-effect-v4.md");
		assert.strictEqual(
			out.text,
			[
				"---",
				"type: Decision",
				"title: Use Effect v4",
				"description: Why we moved.",
				"status: draft",
				"generated:",
				"  by: okfit/claude-code",
				"  at: 2026-12-18T10:00:00Z",
				"---",
				"",
				"# Use Effect v4",
				"",
			].join("\n"),
		);
	});

	it("parses back as a concept carrying those values with no findings", () => {
		const out = rendered(render("Decision", { title: "Use Effect v4", description: "Why we moved." }));
		const parsed = Bundle.parseFile(out.file, out.text);
		assert.deepStrictEqual(parsed.diagnostics, []);
		const frontmatter = parsed.concept?.frontmatter;
		assert.strictEqual(frontmatter?.type, "Decision");
		assert.strictEqual(frontmatter?.title, "Use Effect v4");
		assert.strictEqual(frontmatter?.description, "Why we moved.");
		assert.strictEqual(frontmatter?.status, "draft");
		assert.strictEqual(frontmatter?.generated?.by, "okfit/claude-code");
		assert.strictEqual(DateTime.formatIso(frontmatter?.generated?.at as DateTime.Utc), "2026-12-18T10:00:00.000Z");
	});

	it("writes no generated block when no actor is configured", () => {
		const out = rendered(render("Decision", { title: "T", description: "D" }, softwareProject, false));
		assert.notInclude(out.text, "generated");
		assert.strictEqual(out.text, "---\ntype: Decision\ntitle: T\ndescription: D\nstatus: draft\n---\n\n# T\n");
	});

	it("takes an option for every key concepts.required and the type's required name", () => {
		const definition = definitionOf("Module", softwareProject, { directory: "modules" });
		assert.deepStrictEqual(Object.keys(definition.options), ["title", "description", "resource", "x-okfit-kind"]);
		assert.deepStrictEqual(
			definition.options["x-okfit-kind"]?.values,
			softwareProject.types?.Module?.fields?.["x-okfit-kind"]?.values,
		);
		assert.strictEqual(definition.options.resource?.kind, "path");
		assert.strictEqual(definition.options.title?.required, true);
		const out = rendered(
			render("Module", {
				title: "Core",
				description: "The base.",
				resource: "../../packages/core",
				"x-okfit-kind": "package",
			}),
		);
		assert.include(out.text, "resource: ../../packages/core\nx-okfit-kind: package\n");
		assert.strictEqual(out.file, "modules/core.md");
	});

	it("leaves a structured required key (sources) to the author rather than writing a wrong shape", () => {
		const definition = definitionOf("Reference", softwareProject, { directory: "references" });
		assert.deepStrictEqual(Object.keys(definition.options), ["title", "description"]);
	});

	it("writes the bundle's required tags", () => {
		const config: OkfitConfig = {
			...softwareProject,
			concepts: { required: ["title", "description"], tags: { required: ["team"] } },
		};
		const out = rendered(render("Decision", { title: "T", description: "D" }, config, false));
		assert.include(out.text, "status: draft\ntags:\n- team\n---");
	});

	it("defaults the file to {slug}.md at the bundle root when no directory is given", () => {
		const definition = definitionOf("Decision", softwareProject);
		assert.strictEqual(definition.file, "{slug}.md");
	});

	it("quotes a title that YAML would misread", () => {
		const out = rendered(render("Decision", { title: "A: b # c", description: "D" }, softwareProject, false));
		const parsed = Bundle.parseFile(out.file, out.text);
		assert.strictEqual(parsed.concept?.frontmatter.title, "A: b # c");
	});
});

describe("the derived body of a type with a shape", () => {
	const DECISION_SHAPE: ShapeDeclaration = {
		order: ["context", "decision", "alternatives-rejected", "consequences"],
		sections: {
			// Declared out of order: the body follows `order`.
			consequences: { heading: "Consequences" },
			context: { heading: "Context" },
			"alternatives-rejected": { heading: "Alternatives rejected", aliases: ["Rejected"] },
			decision: { heading: "Decision" },
		},
	};
	const configWith = (shape: ShapeDeclaration, scaffold?: { readonly body: string }): OkfitConfig => ({
		types: { Decision: { shape, ...(scaffold === undefined ? {} : { scaffold }) } },
		extensions: {},
	});
	/** The text of a made concept after its frontmatter. */
	const bodyOf = (config: OkfitConfig, title = "T"): string => {
		const { text } = rendered(render("Decision", { title, description: "D" }, config, false));
		return text.slice(text.indexOf("\n---\n\n") + "\n---\n\n".length);
	};
	/** The heading outline of a made concept. */
	const outlineOf = (config: OkfitConfig): MarkdownOutline => {
		const { file, text } = rendered(render("Decision", { title: "T", description: "D" }, config, false));
		const document = Bundle.parseFile(file, text).concept?.document;
		if (document === undefined) throw new Error("expected a concept");
		return MarkdownOutline.of(document);
	};

	it("is the title and the four headings of a Decision, in the shape's order", () => {
		assert.strictEqual(
			bodyOf(configWith(DECISION_SHAPE), "Use Effect v4"),
			"# Use Effect v4\n\n## Context\n\n## Decision\n\n## Alternatives rejected\n\n## Consequences\n",
		);
	});

	it("leaves out an optional section, which would be reported empty until it is written or deleted", () => {
		const shape: ShapeDeclaration = {
			order: ["rule", "why"],
			sections: { rule: { heading: "Rule" }, why: { heading: "Why", required: false } },
		};
		assert.strictEqual(bodyOf(configWith(shape)), "# T\n\n## Rule\n");
	});

	it("is the title alone with no shape, `false`, or a shape that requires no section", () => {
		assert.strictEqual(definitionOf("Decision", { types: { Decision: {} }, extensions: {} }).body, "# {title}\n");
		for (const shape of [false, {}, { lead: "required" }] as const) {
			assert.strictEqual(definitionOf("Decision", configWith(shape)).body, "# {title}\n");
		}
	});

	it("gives way to a declared body", () => {
		assert.strictEqual(bodyOf(configWith(DECISION_SHAPE, { body: "# {title}\n\nMine.\n" })), "# T\n\nMine.\n");
	});

	it("writes a heading as its text: no Markdown in it is markup, and no brace in it is a placeholder", () => {
		for (const heading of [
			"Use *of* `x` [a](b)",
			"The {title} and {{two}}",
			"{nope}",
			"C#",
			"Ends #",
			"<b>Bold</b>",
			"1. One",
		]) {
			const shape: ShapeDeclaration = { sections: { s: { heading } } };
			const outline = outlineOf(configWith(shape));
			assert.deepStrictEqual(
				[outline.sections[0]?.text, outline.sections[0]?.children.map((section) => section.text)],
				["T", [heading]],
			);
		}
	});

	it("departs from its own shape only by what is still to be written", () => {
		const shape = Option.getOrThrow(Shape.resolve("Decision", DECISION_SHAPE));
		assert.deepStrictEqual(
			Shape.compare(shape, outlineOf(configWith(DECISION_SHAPE))).map((finding) => finding.code),
			Array.from({ length: 4 }, () => "shape-section-content"),
		);
	});
});

describe("Scaffold.render, failures", () => {
	it("names a missing required option", () => {
		const result = render("Decision", { title: "T" });
		assert.isTrue(Result.isFailure(result));
		if (Result.isFailure(result)) {
			assert.strictEqual(result.failure._tag, "ScaffoldOptionMissing");
			if (result.failure._tag === "ScaffoldOptionMissing") {
				assert.strictEqual(result.failure.option, "description");
				assert.strictEqual(result.failure.type, "Decision");
			}
			assert.include(result.failure.message, "description");
		}
	});

	it("treats an empty value as missing", () => {
		const result = render("Decision", { title: "", description: "D" });
		assert.isTrue(Result.isFailure(result) && result.failure._tag === "ScaffoldOptionMissing");
	});

	it("refuses an enum option's value outside the enum and lists the allowed ones", () => {
		const result = render("Module", { title: "T", description: "D", resource: "r", "x-okfit-kind": "plugin" });
		assert.isTrue(Result.isFailure(result));
		if (Result.isFailure(result) && result.failure._tag === "ScaffoldOptionInvalid") {
			assert.strictEqual(result.failure.option, "x-okfit-kind");
			assert.strictEqual(result.failure.problem, "not-in-values");
			assert.deepStrictEqual(result.failure.allowed, ["package", "website"]);
			assert.include(result.failure.message, "package");
		} else {
			assert.fail("expected ScaffoldOptionInvalid");
		}
	});

	it("refuses an option the scaffold does not take", () => {
		const result = render("Decision", { title: "T", description: "D", titel: "typo" });
		assert.isTrue(Result.isFailure(result));
		if (Result.isFailure(result) && result.failure._tag === "ScaffoldOptionUnknown") {
			assert.strictEqual(result.failure.option, "titel");
		} else {
			assert.fail("expected ScaffoldOptionUnknown");
		}
	});

	it("refuses a control character in a value", () => {
		const result = render("Decision", { title: "one\ntwo", description: "D" });
		assert.isTrue(Result.isFailure(result) && result.failure._tag === "ScaffoldOptionInvalid");
	});

	it("refuses a title that has no slug", () => {
		const result = render("Decision", { title: "?!", description: "D" });
		assert.isTrue(Result.isFailure(result));
		if (Result.isFailure(result) && result.failure._tag === "ScaffoldOptionInvalid") {
			assert.strictEqual(result.failure.option, "title");
			assert.strictEqual(result.failure.problem, "empty-slug");
		} else {
			assert.fail("expected ScaffoldOptionInvalid");
		}
	});

	it("refuses a title whose slug is a reserved file name", () => {
		for (const title of ["Index", "Log"]) {
			const result = render("Decision", { title, description: "D" });
			assert.isTrue(Result.isFailure(result) && result.failure._tag === "ScaffoldFileInvalid", title);
		}
	});
});

describe("a declared scaffold", () => {
	const declared = (toml: string) =>
		Effect.gen(function* () {
			const config = yield* decodeConfig(yield* Toml.parse(toml));
			return definitionOf("Recipe", config);
		});

	const recipe = [
		"[concepts]",
		'required = ["title", "description"]',
		"[types.Recipe]",
		'description = "One dish."',
		"[types.Recipe.scaffold]",
		'file = "recipes/{course}/{slug}.md"',
		'body = "# {title}\\n\\n## Ingredients\\n\\n## Method\\n"',
		"[types.Recipe.scaffold.options.title]",
		'description = "The dish."',
		"required = true",
		"[types.Recipe.scaffold.options.course]",
		'description = "Where it sits in a meal."',
		"required = true",
		'values = { starter = "First.", main = "Second." }',
		"[types.Recipe.scaffold.options.serves]",
		'description = "How many it feeds."',
		"[types.Recipe.scaffold.frontmatter]",
		'x-okfit-serves = "{serves}"',
		'course = "{course}"',
		'status = "draft"',
		'tags = ["recipe", "{course}"]',
	].join("\n");

	it.effect("renders its options, frontmatter, body and file pattern", () =>
		Effect.gen(function* () {
			const definition = yield* declared(recipe);
			const out = rendered(Scaffold.render(definition, { title: "Soup", course: "starter", serves: "4" }, { now }));
			assert.strictEqual(out.file, "recipes/starter/soup.md");
			assert.strictEqual(
				out.text,
				[
					"---",
					"type: Recipe",
					"x-okfit-serves: '4'",
					"course: starter",
					"status: draft",
					"tags:",
					"- recipe",
					"- starter",
					"---",
					"",
					"# Soup",
					"",
					"## Ingredients",
					"",
					"## Method",
					"",
				].join("\n"),
			);
		}),
	);

	it.effect("omits a frontmatter key whose only value is an optional option left unset", () =>
		Effect.gen(function* () {
			const definition = yield* declared(recipe);
			const out = rendered(Scaffold.render(definition, { title: "Soup", course: "main" }, { now }));
			assert.notInclude(out.text, "x-okfit-serves");
		}),
	);

	it.effect("fails naming a missing required option", () =>
		Effect.gen(function* () {
			const definition = yield* declared(recipe);
			const result = Scaffold.render(definition, { title: "Soup" }, { now });
			assert.isTrue(Result.isFailure(result));
			if (Result.isFailure(result) && result.failure._tag === "ScaffoldOptionMissing") {
				assert.strictEqual(result.failure.option, "course");
			} else {
				assert.fail("expected ScaffoldOptionMissing");
			}
		}),
	);

	it.effect("refuses an option value that would escape the bundle through the file pattern", () =>
		Effect.gen(function* () {
			const definition = yield* declared(recipe);
			const result = Scaffold.render(definition, { title: "Soup", course: "main" }, { now });
			assert.isTrue(Result.isSuccess(result));
			const escaping = Scaffold.render(
				{ ...definition, options: { ...definition.options, course: { description: "free", required: true } } },
				{ title: "Soup", course: ".." },
				{ now },
			);
			assert.isTrue(Result.isFailure(escaping) && escaping.failure._tag === "ScaffoldFileInvalid");
		}),
	);

	it.effect("takes the derived options when the declaration names none", () =>
		Effect.gen(function* () {
			const definition = yield* declared(
				[
					"[concepts]",
					'required = ["title", "description"]',
					"[types.Recipe.scaffold]",
					'file = "recipes/{slug}.md"',
					'body = "# {title}\\n"',
				].join("\n"),
			);
			assert.deepStrictEqual(Object.keys(definition.options), ["title", "description"]);
			assert.strictEqual(definition.file, "recipes/{slug}.md");
			const out = rendered(Scaffold.render(definition, { title: "Soup", description: "Hot." }, { now }));
			assert.include(out.text, "status: draft");
		}),
	);

	it("escapes a literal brace with {{ and leaves other braces alone", () => {
		const out = rendered(
			Scaffold.render(
				{
					type: "Note",
					options: { title: { description: "t", required: true } },
					frontmatter: {},
					body: '# {title}\n\n{{title} and { "a": 1 }\n',
					file: "{slug}.md",
					required: [],
				},
				{ title: "Hi" },
				{ now },
			),
		);
		assert.include(out.text, '# Hi\n\n{title} and { "a": 1 }\n');
	});
});

describe("Scaffold.slug", () => {
	it("is the kit's anchor slugger, trimmed of hyphens at the ends", () => {
		assert.strictEqual(Scaffold.slug("Use Effect v4"), "use-effect-v4");
		assert.strictEqual(Scaffold.slug("  Hello, World!  "), "hello-world");
		assert.strictEqual(Scaffold.slug("../../etc/passwd"), "etcpasswd");
		assert.strictEqual(Scaffold.slug("?!"), "");
	});
});

describe("a required key whose value is a list or a structure", () => {
	const publication: OkfitConfig = {
		concepts: { required: ["title", "description"], tags: { required: [] } },
		types: {
			Publication: {
				required: ["resource", "x-okfit-renders"],
				fields: {
					resource: { description: "A path to the published page.", kind: "path" },
					"x-okfit-renders": {
						description: "The source concepts as a list of entries that each hold a path and a body digest.",
						list: true,
					},
				},
			},
		},
		extensions: {},
	};

	it("takes no option for a field declared list, and lists it as pending", () => {
		const definition = definitionOf("Publication", publication, { directory: "publications" });
		assert.deepStrictEqual(Object.keys(definition.options), ["title", "description", "resource"]);
		assert.deepStrictEqual(Object.keys(definition.frontmatter), ["title", "description", "status", "resource"]);
		const out = rendered(
			Scaffold.render(definition, { title: "Page", description: "D", resource: "../site/page.md" }, { now }),
		);
		assert.deepStrictEqual(out.pending, ["x-okfit-renders"]);
		assert.notInclude(out.text, "x-okfit-renders");
	});

	it("is the marker that does it: the same type without it asks for a string", () => {
		const unmarked: OkfitConfig = {
			...publication,
			types: {
				Publication: {
					...publication.types?.Publication,
					fields: {
						resource: { description: "A path.", kind: "path" },
						"x-okfit-renders": { description: "The source concepts." },
					},
				},
			},
		};
		const definition = definitionOf("Publication", unmarked, { directory: "publications" });
		assert.deepStrictEqual(Object.keys(definition.options), ["title", "description", "resource", "x-okfit-renders"]);
	});

	it("lists a structured spec key (sources) as pending, and nothing for a complete concept", () => {
		const reference = rendered(render("Reference", { title: "Spec", description: "D" }));
		assert.deepStrictEqual(reference.pending, ["sources"]);
		const decision = rendered(render("Decision", { title: "T", description: "D" }));
		assert.deepStrictEqual(decision.pending, []);
		const module = rendered(
			render("Module", { title: "Core", description: "D", resource: "r", "x-okfit-kind": "package" }),
		);
		assert.deepStrictEqual(module.pending, []);
	});

	it("lists a required key a declared scaffold leaves out, or leaves unset", () => {
		const config: OkfitConfig = {
			concepts: { required: ["title", "description"], tags: { required: [] } },
			types: {
				Note: {
					required: ["x-area"],
					scaffold: {
						options: { title: { description: "t", required: true }, area: { description: "a" } },
						frontmatter: { title: "{title}", "x-area": "{area}" },
						file: "{slug}.md",
						body: "# {title}\n",
					},
				},
			},
			extensions: {},
		};
		const definition = definitionOf("Note", config);
		assert.deepStrictEqual(definition.required, ["title", "description", "x-area"]);
		const out = rendered(Scaffold.render(definition, { title: "T" }, { now }));
		assert.deepStrictEqual(out.pending, ["description", "x-area"]);
		const filled = rendered(Scaffold.render(definition, { title: "T", area: "core" }, { now }));
		assert.deepStrictEqual(filled.pending, ["description"]);
	});

	describe("Scaffold.pending, the same list with no concept made", () => {
		/** What `render` leaves pending when it is given the required options (and a title for the file name) alone. */
		const renderedPending = (definition: ReturnType<typeof definitionOf>, withActor: boolean) => {
			const options = Object.fromEntries(
				Object.entries(definition.options)
					.filter(([name, option]) => option.required === true || name === "title")
					.map(([name, option]) => [name, Object.keys(option.values ?? {})[0] ?? "x"]),
			);
			return rendered(Scaffold.render(definition, options, withActor ? { now, actor } : { now })).pending;
		};

		it("answers what render does for a list field, a structured key, a complete type and an optional option", () => {
			const note: OkfitConfig = {
				concepts: { required: ["title", "generated"], tags: { required: [] } },
				types: {
					Note: {
						required: ["x-area", "x-literal", "x-empty", "tags"],
						scaffold: {
							options: { title: { description: "t" }, area: { description: "a" } },
							frontmatter: { title: "{title}", "x-area": "{area}", "x-literal": "v", "x-empty": [], tags: ["{area}"] },
							file: "{slug}.md",
							body: "# {title}\n",
						},
					},
				},
				extensions: {},
			};
			const cases: ReadonlyArray<readonly [string, OkfitConfig, ReadonlyArray<string>]> = [
				["Publication", publication, ["x-okfit-renders"]],
				["Reference", softwareProject, ["sources"]],
				["Module", softwareProject, []],
				["Decision", softwareProject, []],
				["Note", note, ["x-area", "x-empty", "tags"]],
			];
			for (const [type, config, expected] of cases) {
				const definition = definitionOf(type, config);
				assert.deepStrictEqual(Scaffold.pending(definition, { actor }), expected, type);
				assert.deepStrictEqual(Scaffold.pending(definition, { actor }), renderedPending(definition, true), type);
				assert.deepStrictEqual(Scaffold.pending(definition, {}), renderedPending(definition, false), type);
			}
			// `generated` is written only for a config that names an agent.
			assert.include(Scaffold.pending(definitionOf("Note", note), {}), "generated");
		});
	});
});

describe("a declared piece over derived pieces", () => {
	const config = (scaffold: NonNullable<NonNullable<OkfitConfig["types"]>[string]["scaffold"]>): OkfitConfig => ({
		concepts: { required: ["title", "description"], tags: { required: [] } },
		types: { Note: { scaffold } },
		extensions: {},
	});

	it("fails when the definition is built, naming the option the derived template needs", () => {
		const result = Scaffold.of("Note", config({ options: { title: { description: "t", required: true } } }));
		assert.isTrue(Result.isFailure(result));
		if (Result.isFailure(result) && result.failure._tag === "ScaffoldOptionUnknown") {
			assert.strictEqual(result.failure.option, "description");
			assert.strictEqual(result.failure.where, "template");
			assert.deepStrictEqual(result.failure.known, ["title"]);
			assert.include(result.failure.message, "{description}");
		} else {
			assert.fail("expected ScaffoldOptionUnknown");
		}
	});

	it("fails the other way round: a declared frontmatter naming an option the derived options do not take", () => {
		const result = Scaffold.of("Note", config({ frontmatter: { title: "{title}", area: "{area}" } }));
		assert.isTrue(Result.isFailure(result) && result.failure._tag === "ScaffoldOptionUnknown");
		if (Result.isFailure(result) && result.failure._tag === "ScaffoldOptionUnknown") {
			assert.strictEqual(result.failure.option, "area");
		}
	});

	it("fails when the derived {slug} file has no title option to take the slug of", () => {
		const result = Scaffold.of(
			"Note",
			config({
				options: { description: { description: "d", required: true } },
				frontmatter: { description: "{description}" },
				body: "{description}\n",
			}),
		);
		assert.isTrue(Result.isFailure(result));
		// Not `ScaffoldOptionMissing`: a front end would prompt for a `title` option the scaffold does not take.
		if (Result.isFailure(result) && result.failure._tag === "ScaffoldOptionUnknown") {
			assert.strictEqual(result.failure.option, "slug");
			assert.strictEqual(result.failure.where, "template");
			assert.include(result.failure.message, "title");
		} else {
			assert.fail("expected ScaffoldOptionUnknown");
		}
	});

	it("builds when the pieces fit: declared options with their own frontmatter, body and file", () => {
		const result = Scaffold.of(
			"Note",
			config({
				options: { title: { description: "t", required: true } },
				frontmatter: { title: "{title}" },
			}),
		);
		assert.isTrue(Result.isSuccess(result));
	});

	it.effect("decodes in the config even so: the fault is found by Scaffold.of, not by the decode", () =>
		Effect.gen(function* () {
			const decoded = yield* decodeConfig(
				yield* Toml.parse(["[types.Note.scaffold.options.title]", 'description = "t"', "required = true"].join("\n")),
			);
			assert.isTrue(Result.isFailure(Scaffold.of("Note", decoded)));
		}),
	);
});
