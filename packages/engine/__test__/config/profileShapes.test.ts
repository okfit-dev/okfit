import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { DateTime, Effect, Layer } from "effect";
import { describeChecks } from "../../src/checks/status.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { run } from "../../src/validate/run.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { resolvedAt, writeTree } from "../utils/set.js";

// The shapes `software-project` ships, through the layered config a project really has (defaults, the built-in profile,
// `okfit.toml`, `okfit.local.toml`): silent until a layer turns a key on, and then only that key.

const platform = Layer.mergeAll(Git.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));
const now = DateTime.makeUnsafe("2026-12-22T00:00:00Z");

const concept = (type: string, body: string): string =>
	`---\ntype: ${type}\ntitle: T\ndescription: D.\nstatus: draft\n---\n\n# T\n\n${body}`;

/** Off its shape three ways: no Consequences, Decision before Context, an empty Alternatives rejected. */
const DECISION = concept("Decision", "## Decision\n\nx\n\n## Context\n\nx\n\n## Alternatives rejected\n");
const BUNDLE = {
	"okf/index.md": "# Index\n\n* [T](project.md) - D.\n",
	"okf/project.md": concept("Project", "## Purpose\n\nx\n"),
	"okf/decisions/index.md": "# Decisions\n\n* [T](a.md) - D.\n",
	"okf/decisions/a.md": DECISION,
};
const PROJECT = '[bundle]\npath = "okf"\n';

/** The lint findings of the bundle and the status of the `shape` check, under a project file and a local file. */
const under = (project: string, local?: string) =>
	withDir("okfit-profile-shapes-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, {
				...BUNDLE,
				"okfit.toml": `${PROJECT}${project}`,
				...(local === undefined ? {} : { "okfit.local.toml": local }),
			});
			const { bundleRoot, projectRoot, config, profile, configPath } = yield* resolvedAt(dir);
			const result = yield* run({ root: bundleRoot, projectRoot, config, profile, configPath, now, tier: "edit" });
			return {
				found: result.report.lint.map(({ file, code, severity, message }) => `${file} ${severity} ${code}: ${message}`),
				status: describeChecks({ config, profile }).find((entry) => entry.id === "shape")?.status,
			};
		}).pipe(Effect.provide(platform)),
	);

const MISSING = [
	'decisions/a.md warning shape-section-missing: Type "Decision" requires a section "Consequences"',
	'project.md warning shape-section-missing: Type "Project" requires a section "Boundaries"',
	'project.md warning shape-section-missing: Type "Project" requires a section "Non-goals"',
];

describe("the software-project shapes under a project's own config", () => {
	it.effect("report nothing by default: the check does not run and the report is the one without shapes", () =>
		Effect.gen(function* () {
			const { found, status } = yield* under("");
			assert.deepStrictEqual(found, []);
			assert.strictEqual(status, "disabled-by-config");
		}),
	);

	it.effect("one key turned on in okfit.toml gives that check and no other", () =>
		Effect.gen(function* () {
			const { found, status } = yield* under('\n[lint]\nshape_section_missing = "warn"\n');
			assert.deepStrictEqual([...found].sort(), MISSING);
			assert.strictEqual(status, "implemented");
		}),
	);

	it.effect("the local file turns on another key beside it, and can turn the project's off", () =>
		Effect.gen(function* () {
			const project = '\n[lint]\nshape_section_missing = "warn"\n';
			assert.deepStrictEqual((yield* under(project, '[lint]\nshape_section_order = "info"\n')).found.toSorted(), [
				'decisions/a.md info shape-section-order: Section "Context" should come before "Decision"',
				...MISSING,
			]);
			assert.deepStrictEqual((yield* under(project, '[lint]\nshape_section_missing = "off"\n')).found, []);
		}),
	);

	it.effect("a project relaxes one section, or drops one type's shape, and keeps the rest", () =>
		Effect.gen(function* () {
			const lint = '\n[lint]\nshape_section_missing = "warn"\n';
			const relaxed = yield* under(`${lint}\n[types.Project.shape.sections.non-goals]\nrequired = false\n`);
			assert.deepStrictEqual([...relaxed.found].sort(), MISSING.slice(0, 2));
			const dropped = yield* under(`${lint}\n[types.Project]\nshape = false\n`);
			assert.deepStrictEqual(dropped.found, MISSING.slice(0, 1));
		}),
	);

	it.effect("an override turns a key on for the files it names", () =>
		Effect.gen(function* () {
			const { found } = yield* under(
				'\n[overrides.decisions]\nfiles = ["okf/decisions/**"]\nlint = { shape_section_missing = "warn" }\n',
			);
			assert.deepStrictEqual(found, MISSING.slice(0, 1));
		}),
	);
});
