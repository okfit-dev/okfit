import { assert, describe, it } from "@effect/vitest";
import { Toml } from "@effected/toml";
import { DateTime, Effect, Result, Schema } from "effect";
import { Actor } from "../src/Actor.js";
import { Bundle } from "../src/Bundle.js";
import { Constructor } from "../src/Constructor.js";
import type { OkfitConfig } from "../src/OkfitConfig.js";
import { OkfitConfig as OkfitConfigCodec } from "../src/OkfitConfig.js";

const now = DateTime.makeUnsafe("2026-12-18T10:00:00Z");
const actor = Schema.decodeSync(Actor)("okfit/claude-code");
const decodeConfig = Schema.decodeUnknownEffect(OkfitConfigCodec);

/** The part of the software-project config the derived constructors read: concepts.required and per-type keys. */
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
	Constructor.render(
		Constructor.of(typeName, config, { directory: `${typeName.toLowerCase()}s` }),
		options,
		withActor ? { now, actor } : { now },
	);

const rendered = (result: ReturnType<typeof render>) => {
	if (Result.isFailure(result)) throw new Error(`render failed: ${result.failure.message}`);
	return result.success;
};

describe("Constructor.render, a derived constructor", () => {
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
		const definition = Constructor.of("Module", softwareProject, { directory: "modules" });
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
		const definition = Constructor.of("Reference", softwareProject, { directory: "references" });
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
		const definition = Constructor.of("Decision", softwareProject);
		assert.strictEqual(definition.file, "{slug}.md");
	});

	it("quotes a title that YAML would misread", () => {
		const out = rendered(render("Decision", { title: "A: b # c", description: "D" }, softwareProject, false));
		const parsed = Bundle.parseFile(out.file, out.text);
		assert.strictEqual(parsed.concept?.frontmatter.title, "A: b # c");
	});
});

describe("Constructor.render, failures", () => {
	it("names a missing required option", () => {
		const result = render("Decision", { title: "T" });
		assert.isTrue(Result.isFailure(result));
		if (Result.isFailure(result)) {
			assert.strictEqual(result.failure._tag, "ConstructorOptionMissing");
			if (result.failure._tag === "ConstructorOptionMissing") {
				assert.strictEqual(result.failure.option, "description");
				assert.strictEqual(result.failure.type, "Decision");
			}
			assert.include(result.failure.message, "description");
		}
	});

	it("treats an empty value as missing", () => {
		const result = render("Decision", { title: "", description: "D" });
		assert.isTrue(Result.isFailure(result) && result.failure._tag === "ConstructorOptionMissing");
	});

	it("refuses an enum option's value outside the enum and lists the allowed ones", () => {
		const result = render("Module", { title: "T", description: "D", resource: "r", "x-okfit-kind": "plugin" });
		assert.isTrue(Result.isFailure(result));
		if (Result.isFailure(result) && result.failure._tag === "ConstructorOptionInvalid") {
			assert.strictEqual(result.failure.option, "x-okfit-kind");
			assert.strictEqual(result.failure.problem, "not-in-values");
			assert.deepStrictEqual(result.failure.allowed, ["package", "website"]);
			assert.include(result.failure.message, "package");
		} else {
			assert.fail("expected ConstructorOptionInvalid");
		}
	});

	it("refuses an option the constructor does not take", () => {
		const result = render("Decision", { title: "T", description: "D", titel: "typo" });
		assert.isTrue(Result.isFailure(result));
		if (Result.isFailure(result) && result.failure._tag === "ConstructorOptionUnknown") {
			assert.strictEqual(result.failure.option, "titel");
		} else {
			assert.fail("expected ConstructorOptionUnknown");
		}
	});

	it("refuses a control character in a value", () => {
		const result = render("Decision", { title: "one\ntwo", description: "D" });
		assert.isTrue(Result.isFailure(result) && result.failure._tag === "ConstructorOptionInvalid");
	});

	it("refuses a title that has no slug", () => {
		const result = render("Decision", { title: "?!", description: "D" });
		assert.isTrue(Result.isFailure(result));
		if (Result.isFailure(result) && result.failure._tag === "ConstructorOptionInvalid") {
			assert.strictEqual(result.failure.option, "title");
			assert.strictEqual(result.failure.problem, "empty-slug");
		} else {
			assert.fail("expected ConstructorOptionInvalid");
		}
	});

	it("refuses a title whose slug is a reserved file name", () => {
		for (const title of ["Index", "Log"]) {
			const result = render("Decision", { title, description: "D" });
			assert.isTrue(Result.isFailure(result) && result.failure._tag === "ConstructorFileInvalid", title);
		}
	});
});

describe("a declared constructor", () => {
	const declared = (toml: string) =>
		Effect.gen(function* () {
			const config = yield* decodeConfig(yield* Toml.parse(toml));
			return Constructor.of("Recipe", config);
		});

	const recipe = [
		"[concepts]",
		'required = ["title", "description"]',
		"[types.Recipe]",
		'description = "One dish."',
		"[types.Recipe.constructor]",
		'file = "recipes/{course}/{slug}.md"',
		'body = "# {title}\\n\\n## Ingredients\\n\\n## Method\\n"',
		"[types.Recipe.constructor.options.title]",
		'description = "The dish."',
		"required = true",
		"[types.Recipe.constructor.options.course]",
		'description = "Where it sits in a meal."',
		"required = true",
		'values = { starter = "First.", main = "Second." }',
		"[types.Recipe.constructor.options.serves]",
		'description = "How many it feeds."',
		"[types.Recipe.constructor.frontmatter]",
		'x-okfit-serves = "{serves}"',
		'course = "{course}"',
		'status = "draft"',
		'tags = ["recipe", "{course}"]',
	].join("\n");

	it.effect("renders its options, frontmatter, body and file pattern", () =>
		Effect.gen(function* () {
			const definition = yield* declared(recipe);
			const out = rendered(Constructor.render(definition, { title: "Soup", course: "starter", serves: "4" }, { now }));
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
			const out = rendered(Constructor.render(definition, { title: "Soup", course: "main" }, { now }));
			assert.notInclude(out.text, "x-okfit-serves");
		}),
	);

	it.effect("fails naming a missing required option", () =>
		Effect.gen(function* () {
			const definition = yield* declared(recipe);
			const result = Constructor.render(definition, { title: "Soup" }, { now });
			assert.isTrue(Result.isFailure(result));
			if (Result.isFailure(result) && result.failure._tag === "ConstructorOptionMissing") {
				assert.strictEqual(result.failure.option, "course");
			} else {
				assert.fail("expected ConstructorOptionMissing");
			}
		}),
	);

	it.effect("refuses an option value that would escape the bundle through the file pattern", () =>
		Effect.gen(function* () {
			const definition = yield* declared(recipe);
			const result = Constructor.render(definition, { title: "Soup", course: "main" }, { now });
			assert.isTrue(Result.isSuccess(result));
			const escaping = Constructor.render(
				{ ...definition, options: { ...definition.options, course: { description: "free", required: true } } },
				{ title: "Soup", course: ".." },
				{ now },
			);
			assert.isTrue(Result.isFailure(escaping) && escaping.failure._tag === "ConstructorFileInvalid");
		}),
	);

	it.effect("takes the derived options when the declaration names none", () =>
		Effect.gen(function* () {
			const definition = yield* declared(
				[
					"[concepts]",
					'required = ["title", "description"]',
					"[types.Recipe.constructor]",
					'file = "recipes/{slug}.md"',
					'body = "# {title}\\n"',
				].join("\n"),
			);
			assert.deepStrictEqual(Object.keys(definition.options), ["title", "description"]);
			assert.strictEqual(definition.file, "recipes/{slug}.md");
			const out = rendered(Constructor.render(definition, { title: "Soup", description: "Hot." }, { now }));
			assert.include(out.text, "status: draft");
		}),
	);

	it("escapes a literal brace with {{ and leaves other braces alone", () => {
		const out = rendered(
			Constructor.render(
				{
					type: "Note",
					options: { title: { description: "t", required: true } },
					frontmatter: {},
					body: '# {title}\n\n{{title} and { "a": 1 }\n',
					file: "{slug}.md",
				},
				{ title: "Hi" },
				{ now },
			),
		);
		assert.include(out.text, '# Hi\n\n{title} and { "a": 1 }\n');
	});
});

describe("Constructor.slug", () => {
	it("is the kit's anchor slugger, trimmed of hyphens at the ends", () => {
		assert.strictEqual(Constructor.slug("Use Effect v4"), "use-effect-v4");
		assert.strictEqual(Constructor.slug("  Hello, World!  "), "hello-world");
		assert.strictEqual(Constructor.slug("../../etc/passwd"), "etcpasswd");
		assert.strictEqual(Constructor.slug("?!"), "");
	});
});
