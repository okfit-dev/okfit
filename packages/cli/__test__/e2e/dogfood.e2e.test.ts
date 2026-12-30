/**
 * @module-tag e2e
 */

// Smoke tests of okfit over its own pages, the mounted bundle `tooling` of okfit-dev/okf: okfit reports it whole, by its
// name. What the report says of a page is not judged here, because okfit-dev/okf checks its own pages (lib/okf-check.mjs
// prints it). Only the okf tier runs this file (lib/scripts/test-tiers.ts). Repo root is resolved from THIS FILE's own
// location, never process.cwd(). Hermetic-sandbox exception: see packages/cli/__test__/CLAUDE.md.

import { resolve } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { runOkfit } from "./utils/okfit.js";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..", "..");

/** A floor, not an exact total: adding or deleting a concept must not break this suite. */
const MIN_CONCEPTS = 40;

describe("okfit's own pages declare OKF 0.3", () => {
	it.effect("reports no migrate finding and leaves core.lint equal to the plain run", () =>
		Effect.gen(function* () {
			const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", NO_COLOR: "1" };
			interface Body {
				diagnostics: Array<{ source: string; code: string; file: string }>;
				okf_version: string | null;
				summary: { migration_findings: number };
			}
			const targeted = yield* runOkfit(
				["validate", "--root", REPO_ROOT, "--bundle", "tooling", "--target", "0.3", "--format", "json"],
				{
					cwd: REPO_ROOT,
					env,
				},
			);
			const plain = yield* runOkfit(["validate", "--root", REPO_ROOT, "--bundle", "tooling", "--format", "json"], {
				cwd: REPO_ROOT,
				env,
			});
			const withTarget = JSON.parse(targeted.stdout) as Body;
			const without = JSON.parse(plain.stdout) as Body;
			const migrate = withTarget.diagnostics.filter((d) => d.source === "migrate");
			assert.deepStrictEqual(
				migrate.map((d) => `${d.file}:${d.code}`),
				[],
			);
			// positive control: the bundle's declared version is what the envelope reports
			assert.strictEqual(withTarget.okf_version, "0.3");
			assert.strictEqual(without.okf_version, "0.3");
			assert.strictEqual(withTarget.summary.migration_findings, 0);
			const lints = (body: Body) => body.diagnostics.filter((d) => d.source === "core.lint");
			assert.deepStrictEqual(lints(withTarget), lints(without));
			// control: the plain run carries no migrate diagnostic at all
			assert.strictEqual(without.diagnostics.filter((d) => d.source === "migrate").length, 0);
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});

describe("okfit validate over okfit's own pages", () => {
	it.effect("reports every page, with nothing on stderr", () =>
		Effect.gen(function* () {
			const result = yield* runOkfit(["validate", "--root", REPO_ROOT, "--bundle", "tooling", "--format", "json"], {
				cwd: REPO_ROOT,
				env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", NO_COLOR: "1" },
			});
			assert.strictEqual(result.stderr, "");
			const envelope = JSON.parse(result.stdout) as { readonly summary: { readonly concepts: number } };
			assert.isAtLeast(envelope.summary.concepts, MIN_CONCEPTS);
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});
