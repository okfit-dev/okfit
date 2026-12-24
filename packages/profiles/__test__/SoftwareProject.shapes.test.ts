import { assert, describe, it } from "@effect/vitest";
import { CoreChecks, Scaffold } from "@okfit/core";
import { Result } from "effect";
import { REAL_HEADINGS } from "./fixtures/realHeadings.js";
import { bodyOf, departures, shapeOf, shapedTypes } from "./utils/shapes.js";
import { softwareProject } from "./utils/softwareProject.js";

// The ten document shapes `software-project` ships: what each requires, that each resolves cleanly, and what they say of
// this repository's own concepts. The severities (the profile sets the codes `off`) are asserted in `@okfit/engine`.

/** What a body with nothing under its title lacks, by type: the required sections and the required lead. */
const REQUIRED: Readonly<Record<string, ReadonlyArray<string>>> = {
	Project: ["Purpose", "Boundaries", "Non-goals"],
	Module: ["Purpose"],
	Decision: ["Context", "Decision", "Alternatives rejected", "Consequences"],
	Convention: ["Rule"],
	Runbook: ["Trigger", "Steps", "Observable end state"],
	Glossary: ["lead"],
	Limitation: ["Condition", "Symptom", "Why it is acceptable, and what would fix it"],
	Roadmap: ["Gate"],
	Surface: ["Who reads this", "Required structure", "Prose rules"],
	Publication: ["Rendering notes"],
};

describe("the software-project document shapes", () => {
	it("are declared for exactly the ten types with evidence, not for Interface, Reference or a type with no concept", () => {
		assert.deepStrictEqual([...shapedTypes].sort(), Object.keys(REQUIRED).sort());
	});

	it("are set off by exactly the codes the shape check emits: shape-section-words, which no shape here can raise, is not among them", () => {
		const lint = softwareProject.config.lint ?? {};
		assert.deepStrictEqual(
			Object.fromEntries(Object.entries(lint).filter(([key]) => key.startsWith("shape_"))),
			Object.fromEntries(CoreChecks.shape.codes.map((code) => [code.replaceAll("-", "_"), "off"])),
		);
		assert.strictEqual(CoreChecks.shape.codes.length, 6);
	});

	for (const [type, required] of Object.entries(REQUIRED)) {
		it(`${type}: resolves with no notes and asks a bare title for ${required.join(", ")}`, () => {
			assert.deepStrictEqual(shapeOf(type).notes, []);
			assert.deepStrictEqual(
				departures(type, "# Title\n"),
				required.map((heading) => (heading === "lead" ? "shape-lead-missing" : `shape-section-missing ${heading}`)),
			);
		});
	}

	it("a Runbook's steps are a numbered list", () => {
		const runbook = (steps: string) => `# T\n\n## Trigger\n\nx\n\n## Steps\n\n${steps}\n\n## End state\n\ny\n`;
		assert.deepStrictEqual(departures("Runbook", runbook("1. Do it.")), []);
		assert.deepStrictEqual(departures("Runbook", runbook("- Do it.")), ["shape-section-content Steps"]);
	});

	it("an order holds between the sections that are present, extra sections aside", () => {
		assert.deepStrictEqual(
			departures("Decision", bodyOf("Context | Limits | Consequences | Decision | Alternatives considered")),
			["shape-section-order Consequences"],
		);
	});
});

describe("what the profile itself writes is in shape", () => {
	/** The body `okfit new` makes a concept of `type` with. */
	const scaffoldBody = (type: string): string => {
		const definition = Result.getOrThrow(Scaffold.of(type, softwareProject.config));
		// The title is all a body here is filled in with, so the template is the text once it is.
		return definition.body.replaceAll("{title}", "Title");
	};

	it("every scaffold body the profile writes out passes its own type's shape", () => {
		const explicit = Object.entries(softwareProject.config.types ?? {}).flatMap(([type, declaration]) =>
			declaration.scaffold?.body === undefined ? [] : [type],
		);
		// Control: a type that gains a body is held to its shape from then on, and Project is the one that has both today.
		assert.deepStrictEqual(explicit, ["Project"]);
		for (const type of explicit) assert.deepStrictEqual(departures(type, scaffoldBody(type)), [], type);
	});

	it("every derived scaffold body has what its type's shape requires, in order, and lacks only its text", () => {
		for (const type of shapedTypes.filter((name) => name !== "Project")) {
			assert.deepStrictEqual(
				departures(type, scaffoldBody(type)),
				(REQUIRED[type] ?? []).map((heading) =>
					heading === "lead" ? "shape-lead-missing" : `shape-section-content ${heading}`,
				),
				type,
			);
		}
		assert.strictEqual(
			scaffoldBody("Decision"),
			"# Title\n\n## Context\n\n## Decision\n\n## Alternatives rejected\n\n## Consequences\n",
		);
	});

	it("every Surface of the docs presets", () => {
		const surfaces = softwareProject.docsPresets.flatMap((preset) => preset.surfaces);
		assert.isAbove(surfaces.length, 0);
		for (const surface of surfaces) assert.deepStrictEqual(departures("Surface", surface.body), [], surface.file);
	});
});

describe("the shapes over this repository's real headings", () => {
	it("report exactly the five Decisions that lack a section", () => {
		const found = Object.entries(REAL_HEADINGS).flatMap(([type, concepts]) =>
			Object.entries(concepts).flatMap(([file, line]) =>
				departures(type, bodyOf(line)).map((departure) => `${file}: ${departure}`),
			),
		);
		assert.deepStrictEqual(found.sort(), [
			// Its measured costs stand in a section of their own, "Cost", which another Decision has beside its Consequences.
			"decisions/lsp-one-bundle-per-document.md: shape-section-missing Consequences",
			// These three argue the alternatives inside Decision, or not at all.
			"decisions/profile-code-trust.md: shape-section-missing Alternatives rejected",
			"decisions/profile-contract.md: shape-section-missing Alternatives rejected",
			"decisions/profile-resolution.md: shape-section-missing Alternatives rejected",
			"decisions/topical-concept-names.md: shape-section-missing Consequences",
		]);
	});

	it("control: the fixture holds every concept of the ten types, 124 of them", () => {
		assert.deepStrictEqual(
			Object.fromEntries(Object.entries(REAL_HEADINGS).map(([type, concepts]) => [type, Object.keys(concepts).length])),
			{
				Project: 1,
				Module: 12,
				Decision: 82,
				Convention: 7,
				Runbook: 2,
				Glossary: 5,
				Limitation: 8,
				Roadmap: 3,
				Surface: 3,
				Publication: 1,
			},
		);
	});
});
