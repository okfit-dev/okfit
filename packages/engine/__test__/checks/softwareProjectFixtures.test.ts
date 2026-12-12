import { resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { Diagnostic } from "@okfit/core";
import { OkfitConfig } from "@okfit/core";
import { Profiles } from "@okfit/profiles";
import { Effect } from "effect";
import { PROFILES_FIXTURES, runOnDisk } from "../utils/profileFixtures.js";

// The lints the software-project profile's own fixture bundles raise, asked of the engine: the profile package asserts
// what `Profiles.softwareProject.check` says about the same bundles and cannot run the engine's checks.

const profile = Profiles.softwareProject;
const merged = OkfitConfig.merge(OkfitConfig.DEFAULTS, profile.config);

const lintOf = (relative: string) =>
	Effect.map(runOnDisk(resolve(PROFILES_FIXTURES, relative), merged), (result) => ({
		conformance: result.report.conformance,
		lint: result.report.lint,
	}));
const codes = (diagnostics: ReadonlyArray<Diagnostic>): ReadonlyArray<[string, string]> =>
	diagnostics.map((d): [string, string] => [d.code, d.file]); // (checked) tuple annotation: an unannotated callback infers string[]

interface BadCase {
	readonly name: string;
	readonly lint: ReadonlyArray<[string, string]>;
	readonly message?: RegExp;
}

/** P-37's eight cases, the P-23 positive control, and the both-defects case: what the lints say (the profile's check is in `@okfit/profiles`). */
const BAD_CASES: ReadonlyArray<BadCase> = [
	{ name: "module-no-kind", lint: [["required-key-missing", "modules/core.md"]], message: /"x-okfit-kind"/ },
	{
		name: "module-kind-unknown",
		lint: [["field-value-unknown", "modules/core.md"]],
		message: /"library".*workspace, package, website, plugin, action/,
	},
	{ name: "decision-unverified", lint: [["require-verified-unmet", "decisions/effect-v4.md"]] },
	{ name: "reference-no-sources", lint: [["required-key-missing", "references/okf-spec.md"]], message: /"sources"/ },
	{ name: "interface-no-kind", lint: [["required-key-missing", "interfaces/cli.md"]], message: /"x-okfit-kind"/ },
	{
		name: "reference-empty-sources",
		lint: [["required-key-missing", "references/okf-spec.md"]],
		message: /"sources" is empty/,
	},
	{ name: "two-projects", lint: [] },
	{ name: "project-in-subdir", lint: [] },
	{
		// Positive control for the breaking rename: the pre-x-okfit spellings are unknown extras, so the required keys read as missing.
		name: "publication-legacy-keys",
		lint: [
			["required-key-missing", "publications/readme.md"],
			["required-key-missing", "publications/readme.md"],
		],
		message: /"x-okfit-(surface|renders)"/,
	},
	{ name: "no-project", lint: [] },
	{ name: "project-multiple-nested", lint: [] },
];

describe("software-project clean fixture", () => {
	it.effect("raises no conformance finding and no lint under the merged config (P-37)", () =>
		Effect.gen(function* () {
			const { conformance, lint } = yield* lintOf("software-project/okf");
			assert.deepStrictEqual(conformance, []);
			assert.deepStrictEqual(codes(lint), []);
		}),
	);
});

describe("software-project bad fixtures", () => {
	for (const bad of BAD_CASES) {
		it.effect(`bad/${bad.name}: lint ${JSON.stringify(bad.lint)}`, () =>
			Effect.gen(function* () {
				const { conformance, lint } = yield* lintOf(`bad/${bad.name}`);
				assert.deepStrictEqual(conformance, []);
				assert.deepStrictEqual(codes(lint), bad.lint);
				assert.isTrue(lint.every((d) => d.severity === "error"));
				if (bad.message !== undefined) assert.match(lint[0]?.message ?? "", bad.message);
			}),
		);
	}

	it.effect(
		"the lints are independent of the profile's check: a bundle failing one passes the other and vice versa",
		() =>
			Effect.gen(function* () {
				assert.strictEqual((yield* lintOf("bad/module-no-kind")).lint.length, 1);
				assert.deepStrictEqual((yield* lintOf("bad/no-project")).lint, []);
			}),
	);
});
