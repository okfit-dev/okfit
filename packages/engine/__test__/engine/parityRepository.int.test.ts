/**
 * @module-tag int
 */

// Smoke tests over this repository's own pages, the mounted bundle `tooling` of okfit-dev/okf: the engine's validate
// report of it has at least one concept. They hold no stored report and no second path to compare with, because the bundle changes and
// the engine is the only path (`run` and `runSet` both go through it). Only the okf tier runs them
// (lib/scripts/test-tiers.ts); the comparisons with `runSet` are in parity.int.test.ts.

import { resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { realGitPlatform } from "../utils/folderValidate.js";
import { engineReport } from "../utils/parity.js";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..", "..");
const NOW = "2026-10-01T00:00:00Z";

/** The `summary` of `report`, as a record; throws when the report has none. */
const summaryOf = (report: unknown): Readonly<Record<string, unknown>> => {
	const found = typeof report === "object" && report !== null ? Reflect.get(report, "summary") : undefined;
	if (typeof found !== "object" || found === null) throw new Error("the report has no summary");
	return Object.fromEntries(Object.entries(found));
};

describe("the engine's validate report of this repository's own pages", () => {
	const repository = (name: string, options: Omit<Parameters<typeof engineReport>[1], "now">) =>
		it.effect(
			name,
			() =>
				Effect.gen(function* () {
					const report = yield* engineReport(REPO_ROOT, { now: NOW, ...options });
					// Non-vacuity: the report is of a real bundle.
					assert.isAbove(Number(summaryOf(report).concepts), 0);
				}).pipe(Effect.provide(realGitPlatform)),
			120_000,
		);

	repository("every mounted bundle", {});
	repository("one bundle named", { bundle: "tooling" });
	repository("with the git-backed lints skipped", { skipProvenance: true });
	repository("read against a target", { target: "0.3" });
});
