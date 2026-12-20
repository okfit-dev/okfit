import { resolve } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import type { Diagnostic } from "@okfit/core";
import { Bundle, Validate } from "@okfit/core";
import { Effect, Layer } from "effect";
import { softwareProject } from "./utils/softwareProject.js";

const FIXTURES = resolve(import.meta.dirname, "fixtures");
/** Real disk, read-only static fixtures (P-49). Module-scoped so the layer is built once. */
const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);
const profile = softwareProject;

const load = (relative: string) => Bundle.load({ root: resolve(FIXTURES, relative) }).pipe(Effect.provide(platform));
const codes = (diagnostics: ReadonlyArray<Diagnostic>): ReadonlyArray<[string, string]> =>
	diagnostics.map((d): [string, string] => [d.code, d.file]); // (checked) tuple annotation: an unannotated callback infers string[]

interface BadCase {
	readonly name: string;
	readonly check: ReadonlyArray<[string, string]>;
}

/** P-37's eight cases, the P-23 positive control, and the both-defects case (decision 8): what the check says (the lints are in `@okfit/engine`). */
const BAD_CASES: ReadonlyArray<BadCase> = [
	{ name: "module-no-kind", check: [] },
	{ name: "module-kind-unknown", check: [] },
	{ name: "decision-unverified", check: [] },
	{ name: "reference-no-sources", check: [] },
	{ name: "interface-no-kind", check: [] },
	{ name: "reference-empty-sources", check: [] },
	{
		name: "two-projects",
		check: [
			["software-project/project-multiple", "platform.md"],
			["software-project/project-multiple", "project.md"],
		],
	},
	{ name: "project-in-subdir", check: [["software-project/project-not-at-root", "modules/project.md"]] },
	// Positive control for the breaking rename: the pre-x-okfit spellings are unknown extras, which the lints report.
	{ name: "publication-legacy-keys", check: [] },
	{ name: "no-project", check: [["software-project/project-missing", ""]] },
	{
		name: "project-multiple-nested",
		check: [
			["software-project/project-multiple", "modules/project.md"],
			["software-project/project-not-at-root", "modules/project.md"],
			["software-project/project-multiple", "project.md"],
		],
	},
];

describe("software-project clean fixture", () => {
	it.effect(
		"loads with the expected shape and zero conformance and check diagnostics (P-37; its lints are asserted in @okfit/engine)",
		() =>
			Effect.gen(function* () {
				const bundle = yield* load("software-project/okf");
				assert.strictEqual(bundle.files.length, 41);
				assert.strictEqual(bundle.concepts.size, 20);
				assert.strictEqual(bundle.indexes.size, 20);
				assert.strictEqual(bundle.logs.size, 1);
				assert.deepStrictEqual(bundle.directories, [
					"",
					"consumers",
					"conventions",
					"decisions",
					"fixtures",
					"flows",
					"glossary",
					"gotchas",
					"incidents",
					"interfaces",
					"invariants",
					"limitations",
					"measurements",
					"models",
					"modules",
					"publications",
					"references",
					"roadmaps",
					"runbooks",
					"surfaces",
				]);
				assert.strictEqual(bundle.indexes.get("")?.okfVersion, "0.2");
				assert.deepStrictEqual(Validate.conformance(bundle), []);
				assert.deepStrictEqual(yield* profile.check(bundle), []);
			}),
	);

	it.effect("holds one concept of every layout type, under its layout directory", () =>
		Effect.gen(function* () {
			const bundle = yield* load("software-project/okf");
			const byType = new Map([...bundle.concepts.values()].map((c): [string, string] => [c.frontmatter.type, c.path])); // (checked) tuple annotation for the Map constructor
			assert.strictEqual(byType.get("Project"), "project.md");
			for (const { directory, type } of profile.layout.directories) {
				const path = byType.get(type);
				assert.isDefined(path, type);
				assert.isTrue(path?.startsWith(`${directory}/`), `${type} under ${directory}/`);
				assert.isTrue(bundle.indexes.has(directory), `index for ${directory}`);
			}
		}),
	);
});

describe("software-project bad fixtures", () => {
	for (const bad of BAD_CASES) {
		it.effect(`bad/${bad.name}: conformance clean; check ${JSON.stringify(bad.check)}`, () =>
			Effect.gen(function* () {
				const bundle = yield* load(`bad/${bad.name}`);
				assert.deepStrictEqual(Validate.conformance(bundle), []);
				const found = yield* profile.check(bundle);
				assert.deepStrictEqual(codes(found), bad.check);
				for (const d of found) {
					assert.strictEqual(d.severity, "error");
					// decision 2: project-multiple and project-not-at-root range at the misplaced
					// concept's `type` value; project-missing is bundle-level and stays range-less.
					if (d.code === "software-project/project-missing") {
						assert.isFalse("range" in d);
					} else {
						assert.isDefined(d.range);
					}
				}
			}),
		);
	}

	it.effect("project-multiple names the other Projects; project-missing is bundle-level", () =>
		Effect.gen(function* () {
			const two = yield* profile.check(yield* load("bad/two-projects"));
			assert.match(two[0]?.message ?? "", /"platform\.md" is one of 2; .*others: project\.md\)$/); // (checked) matches decision 5's `; ` and the closing paren
			assert.match(two[1]?.message ?? "", /"project\.md" is one of 2; .*others: platform\.md\)$/); // (checked)
			const none = yield* profile.check(yield* load("bad/no-project"));
			assert.strictEqual(none[0]?.file, "");
			assert.match(none[0]?.message ?? "", /No Project concept .*project\.md/);
			const nested = yield* profile.check(yield* load("bad/project-in-subdir"));
			assert.match(nested[0]?.message ?? "", /"modules\/project\.md" is below the bundle root/);
		}),
	);

	it.effect("project-multiple and project-not-at-root range at the misplaced concept's type value", () =>
		Effect.gen(function* () {
			const two = yield* profile.check(yield* load("bad/two-projects"));
			for (const d of two) {
				assert.isDefined(d.range);
				assert.strictEqual(d.range!.length, "Project".length);
			}
			const nested = yield* profile.check(yield* load("bad/project-in-subdir"));
			const notAtRoot = nested.find((d) => d.code === "software-project/project-not-at-root");
			assert.isDefined(notAtRoot?.range);
			assert.strictEqual(notAtRoot!.range!.length, "Project".length);
		}),
	);

	it.effect("check is independent of the lints: a bundle failing a lint still passes check and vice versa", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* profile.check(yield* load("bad/module-no-kind")), []);
			assert.strictEqual((yield* profile.check(yield* load("bad/no-project"))).length, 1);
		}),
	);
});
