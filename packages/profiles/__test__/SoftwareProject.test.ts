import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Toml } from "@effected/toml";
import { OkfitConfig, Style, StyleBook } from "@okfit/core";
import { Effect, Schema } from "effect";
import { okfitPlugin } from "../src/okfit/plugin.js";
import { ProfileKeys } from "../src/ProfileKeys.js";
import { softwareProject } from "./utils/softwareProject.js";

const { config, layout } = softwareProject;
const decode = Schema.decodeUnknownSync(OkfitConfig);
const encode = Schema.encodeSync(OkfitConfig);
const README = resolve(import.meta.dirname, "../README.md");
const TOML_FENCE = /```toml\r?\n([\s\S]*?)```/;

/** Sentence count: terminator followed by whitespace or end of text. */
const sentences = (text: string): number => text.split(/(?<=[.!?])\s+/).length;
const MARKDOWN = /[*`[#]|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/; // an underscore is plain text only inside an identifier (snake_case)

const guidanceStrings = (): { descriptions: ReadonlyArray<string>; guidances: ReadonlyArray<string> } => {
	const descriptions: Array<string> = [];
	const guidances: Array<string> = [];
	for (const [name, type] of Object.entries(config.types ?? {})) {
		assert.isDefined(type.description, `${name}.description`);
		assert.isDefined(type.guidance, `${name}.guidance`);
		descriptions.push(type.description);
		guidances.push(type.guidance);
		for (const field of Object.values(type.fields ?? {})) {
			descriptions.push(field.description, ...Object.values(field.values ?? {}));
		}
	}
	for (const [name, tag] of Object.entries(config.tags ?? {})) {
		assert.isDefined(tag.description, `tags.${name}.description`);
		descriptions.push(tag.description);
	}
	return { descriptions, guidances };
};

describe("softwareProject.config", () => {
	it.effect("lists the four non-concept names OKF 0.3 section 3.2 names, each matching at any depth", () =>
		Effect.sync(() => {
			assert.deepStrictEqual(config.bundle?.non_concepts, [
				"**/README.md",
				"**/AGENTS.md",
				"**/CONTRIBUTING.md",
				"**/SKILL.md",
			]);
		}),
	);

	it.effect("sets only bundle, concepts, lint, types, tags and extensions; actors stays unset (P-25, P-17)", () =>
		Effect.sync(() => {
			assert.strictEqual(softwareProject.name, "software-project");
			assert.deepStrictEqual(Object.keys(config).sort(), ["bundle", "concepts", "extensions", "lint", "tags", "types"]);
			assert.deepStrictEqual(config.lint, {
				status_missing: "warn",
				shape_section_missing: "off",
				shape_section_order: "off",
				shape_section_content: "off",
				shape_section_unexpected: "off",
				shape_section_duplicate: "off",
				shape_lead_missing: "off",
			});
			assert.isUndefined(config.actors);
			assert.deepStrictEqual(config.extensions, {});
			assert.deepStrictEqual(config.concepts, { required: ["title", "description"], tags: { required: [] } });
		}),
	);

	it("declares the style plain and selects none, so its rules read nothing until a bundle asks", () => {
		const book = StyleBook.of([{ ...okfitPlugin, builtin: true }]);
		assert.deepStrictEqual(book.problems, []);
		assert.deepStrictEqual(book.styles, ["okfit/plain"]);
		assert.isUndefined(config.bundle?.style);
		assert.isUndefined(Style.resolve(book, config.bundle));
		const plain = Style.resolve(book, { style: "plain" });
		assert.strictEqual(plain?.name, "okfit/plain");
		assert.deepStrictEqual(plain === undefined ? [] : Style.guidance(plain), [
			"Keep a sentence to at most 40 words.",
			'Avoid "at this point in time": write "now".',
			'Avoid "due to the fact that": write "because".',
			'Avoid "in order to": write "to".',
			'Avoid "simply": leave it out.',
		]);
		assert.deepStrictEqual(Style.levels(plain), { style_sentence_length: "info", style_avoid: "warn" });
	});

	it.effect("guard 1: round-trips through the OkfitConfig codec unchanged (P-25)", () =>
		Effect.sync(() => {
			assert.deepStrictEqual(decode(encode(config)), config);
		}),
	);

	it.effect("guard 2: the README's first toml fence decodes to the same value (P-25)", () =>
		Effect.gen(function* () {
			const match = TOML_FENCE.exec(readFileSync(README, "utf8"));
			assert.isNotNull(match, "README.md has no ```toml fence");
			const parsed = yield* Toml.parse(match?.[1] ?? "");
			// A `[styles]` table is read by nobody and said so elsewhere; every table that is read is the profile's.
			const { replaced: _, ...read } = decode(parsed);
			assert.deepStrictEqual(read, config);
		}),
	);

	it.effect("carries the P-20 type table exactly", () =>
		Effect.sync(() => {
			const types = config.types ?? {};
			assert.deepStrictEqual(Object.keys(types).sort(), [
				"Consumer",
				"Convention",
				"DataModel",
				"Decision",
				"Fixture",
				"Flow",
				"Glossary",
				"Gotcha",
				"Incident",
				"Interface",
				"Invariant",
				"Limitation",
				"Measurement",
				"Module",
				"Project",
				"Publication",
				"Reference",
				"Roadmap",
				"Runbook",
				"Surface",
			]);
			assert.isFalse("required" in (types.Project ?? {}));
			assert.deepStrictEqual(types.Module?.required, ["resource", ProfileKeys.kind]);
			assert.deepStrictEqual(types.Interface?.required, [ProfileKeys.kind]);
			assert.deepStrictEqual(types.Reference?.required, ["sources"]);
			assert.deepStrictEqual(types.DataModel?.required, ["resource"]);
			assert.deepStrictEqual(types.Consumer?.required, [ProfileKeys.repository]);
			assert.deepStrictEqual(types.Fixture?.required, ["resource"]);
			assert.strictEqual(types.Fixture?.fields?.resource?.kind, "path");
			assert.strictEqual(types.Fixture?.fields?.[ProfileKeys.runbooks]?.kind, "path");
			assert.deepStrictEqual(Object.keys(types.Flow?.fields ?? {}), [
				ProfileKeys.entry,
				ProfileKeys.crosses,
				"resource",
			]);
			for (const name of [ProfileKeys.entry, ProfileKeys.crosses, "resource"]) {
				assert.strictEqual(types.Flow?.fields?.[name]?.kind, "path");
			}
			assert.deepStrictEqual(types.Incident?.required, [ProfileKeys.occurred]);
			for (const name of [
				"Runbook",
				"Glossary",
				"Limitation",
				"Gotcha",
				"Flow",
				"Roadmap",
				"Measurement",
				"Invariant",
			]) {
				assert.isFalse("required" in (types[name] ?? {}), `${name} must not require anything beyond concepts.required`);
			}
			assert.strictEqual(types.Decision?.require_verified, true);
			assert.strictEqual(types.Decision?.fields?.[ProfileKeys.supersedes]?.kind, "path");
			// superseded_by is a spec key core types (R12): the Decision guidance names it, no type declares it
			const guidance = types.Decision?.guidance ?? "";
			assert.include(guidance, "superseded_by");
			assert.include(guidance, "supersedes");
			assert.deepStrictEqual(
				Object.entries(types).filter(([, type]) => type.fields !== undefined && "superseded_by" in type.fields),
				[],
			);
			// control: the filter does see a declared field
			assert.isTrue(
				Object.values(types).some((type) => type.fields !== undefined && ProfileKeys.supersedes in type.fields),
			);
			assert.strictEqual(types.Module?.fields?.resource?.kind, "path");
			assert.strictEqual(types.Module?.fields?.[ProfileKeys.pins]?.kind, "path");
			assert.isFalse(
				"kind" in (types.Module?.fields?.[ProfileKeys.layer] ?? {}),
				"layer is free text, not an enum or a path",
			);
			assert.isFalse(
				"values" in (types.Module?.fields?.[ProfileKeys.layer] ?? {}),
				"layer is free text, not an enum or a path",
			);
			assert.strictEqual(types.Interface?.fields?.resource?.kind, "path");
			assert.strictEqual(types.Runbook?.fields?.resource?.kind, "path");
			assert.strictEqual(types.Limitation?.fields?.[ProfileKeys.bounds]?.kind, "path");
			assert.strictEqual(types.DataModel?.fields?.resource?.kind, "path");
			assert.strictEqual(types.Gotcha?.fields?.resource?.kind, "path");
			assert.strictEqual(types.Measurement?.fields?.[ProfileKeys.justifies]?.kind, "path");
			assert.strictEqual(types.Invariant?.fields?.resource?.kind, "path");
			assert.strictEqual(types.Incident?.fields?.[ProfileKeys.guard]?.kind, "path");
			assert.isFalse(
				"kind" in (types.Incident?.fields?.[ProfileKeys.occurred] ?? {}),
				"occurred is free text, not a path",
			);
			for (const name of [ProfileKeys.repository]) {
				assert.isFalse("kind" in (types.Consumer?.fields?.[name] ?? {}), `${name} is free text, not a path`);
			}
			assert.isFalse(
				"kind" in (types.Roadmap?.fields?.[ProfileKeys.gate] ?? {}),
				"gate is free text, not an enum or a path",
			);
			assert.isFalse(
				"values" in (types.Roadmap?.fields?.[ProfileKeys.gate] ?? {}),
				"gate is free text, not an enum or a path",
			);
			for (const [name, type] of Object.entries(types)) {
				assert.notDeepEqual(type.required, [], `${name} must not declare an explicit empty required`);
			}
			assert.deepStrictEqual(Object.keys(types.Module?.fields?.[ProfileKeys.kind]?.values ?? {}), [
				"workspace",
				"package",
				"website",
				"plugin",
				"action",
				"worker",
				"harness",
				"config-dependency",
			]);
			assert.deepStrictEqual(Object.keys(types.Interface?.fields?.[ProfileKeys.kind]?.values ?? {}), [
				"api",
				"cli",
				"config",
				"wire",
				"mcp",
				"runtime",
			]);
			assert.deepStrictEqual(Object.keys(config.tags ?? {}), [
				"architecture",
				"testing",
				"release",
				"security",
				"performance",
				"dx",
				"ci",
				"compat",
				"bundle",
				"observability",
				"deps",
				"github",
				"docs",
				"config",
			]);
			assert.match(
				config.tags?.compat?.description ?? "",
				/portability across agent hosts, runtimes, and operating systems/,
			);
		}),
	);

	it.effect("every description is one sentence and every guidance at most two, plain text (P-42)", () =>
		Effect.sync(() => {
			const { descriptions, guidances } = guidanceStrings();
			assert.isAbove(descriptions.length, 20);
			assert.strictEqual(guidances.length, 20);
			for (const text of [...descriptions, ...guidances]) {
				assert.strictEqual(text, text.trim(), `trailing whitespace in ${JSON.stringify(text)}`);
				assert.isFalse(text.includes("\n"), `newline in ${JSON.stringify(text)}`);
				assert.isFalse(text.includes("  "), `double space in ${JSON.stringify(text)}`);
				assert.isFalse(MARKDOWN.test(text), `markdown in ${JSON.stringify(text)}`);
				assert.match(text, /[.!?]$/, `no terminator in ${JSON.stringify(text)}`);
			}
			for (const text of descriptions) assert.strictEqual(sentences(text), 1, JSON.stringify(text));
			for (const text of guidances) assert.isAtMost(sentences(text), 2, JSON.stringify(text));
		}),
	);
});

describe("softwareProject.layout", () => {
	it.effect("is the Project scaffold file plus one directory per non-Project type, and vice versa (P-37)", () =>
		Effect.sync(() => {
			// The root triple is no longer layout data: `index.md` and `log.md` are okfit init's, and the project file is the
			// Project type's scaffold file.
			assert.strictEqual(config.types?.Project?.scaffold?.file, "project.md");
			assert.deepStrictEqual(layout.directories, [
				{ directory: "modules", type: "Module" },
				{ directory: "decisions", type: "Decision" },
				{ directory: "conventions", type: "Convention" },
				{ directory: "interfaces", type: "Interface" },
				{ directory: "references", type: "Reference" },
				{ directory: "runbooks", type: "Runbook" },
				{ directory: "glossary", type: "Glossary" },
				{ directory: "limitations", type: "Limitation" },
				{ directory: "models", type: "DataModel" },
				{ directory: "gotchas", type: "Gotcha" },
				{ directory: "consumers", type: "Consumer" },
				{ directory: "roadmaps", type: "Roadmap" },
				{ directory: "measurements", type: "Measurement" },
				{ directory: "invariants", type: "Invariant" },
				{ directory: "incidents", type: "Incident" },
				{ directory: "surfaces", type: "Surface" },
				{ directory: "publications", type: "Publication" },
				{ directory: "flows", type: "Flow" },
				{ directory: "fixtures", type: "Fixture" },
			]);
			const layoutTypes = layout.directories.map((d) => d.type).sort();
			const configTypes = Object.keys(config.types ?? {})
				.filter((name) => name !== "Project")
				.sort();
			assert.deepStrictEqual(layoutTypes, configTypes);
			assert.strictEqual(new Set(layout.directories.map((d) => d.directory)).size, layout.directories.length);
		}),
	);
});

describe("OkfitConfig.merge(DEFAULTS, softwareProject.config)", () => {
	it.effect("keeps DEFAULTS' lint, lifecycle and bundle while adopting the profile's vocabulary", () =>
		Effect.sync(() => {
			const merged = OkfitConfig.merge(OkfitConfig.DEFAULTS, config);
			assert.deepStrictEqual(merged.bundle, {
				path: "okf",
				profile: "software-project",
				non_concepts: ["**/README.md", "**/AGENTS.md", "**/CONTRIBUTING.md", "**/SKILL.md"],
			});
			assert.deepStrictEqual(merged.concepts, { required: ["title", "description"], tags: { required: [] } });
			assert.strictEqual(Object.keys(merged.types ?? {}).length, 20); // (checked) strictEqual for a number
			assert.strictEqual(OkfitConfig.severityFor(merged, "unknown-type"), "error");
			assert.strictEqual(OkfitConfig.severityFor(merged, "required-key-missing"), "error");
			assert.strictEqual(OkfitConfig.severityFor(merged, "status-missing"), "warning");
			assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, "status-missing"), "off");
			assert.deepStrictEqual(merged.actors, { humans: [] });
		}),
	);
});
