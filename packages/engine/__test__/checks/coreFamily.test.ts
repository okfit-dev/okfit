import { assert, describe, it } from "@effect/vitest";
import type { OkfitConfig } from "@okfit/core";
import { Facts } from "@okfit/core";
import { Effect, Option } from "effect";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { LoadedProfile } from "../../src/profiles/load.js";
import { forDiagnostics } from "../../src/render/exit.js";
import { foldCheckFailures } from "../../src/render/failures.js";
import { json } from "../../src/render/json.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { finding, probe } from "../utils/checks.js";
import {
	NO_GIT_CHECKS,
	committing,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
	validatedOf,
} from "../utils/engine.js";

// A check of a core-owned family, driven from a run to the JSON report. No such check is registered yet, so a fixture is.

const CODE = "markdown/line-length";
/** The family is off until a key sets it. */
const ON = { markdown: { line_length: "error" } } as const;
const SEED = { [`${ROOT}/a.md`]: moduleConcept("A"), [`${ROOT}/b.md`]: moduleConcept("B") };

const lines = (failWith?: () => unknown) =>
	probe({
		id: CODE,
		code: CODE,
		source: "markdown",
		scope: "document",
		reads: { document: Facts.Document },
		give: ({ file }) => (file === "a.md" ? [finding("a.md", CODE, "line too long")] : []),
		...(failWith === undefined ? {} : { failWith }),
	});

/** A profile that owns a code with the family code's local name, off by default. */
const SHADOWING: LoadedProfile = {
	name: "recipes",
	origin: "builtin",
	manifest: {
		profile: { name: "recipes", contract: 1 },
		codes: { "line-length": { description: "A recipe line is long.", default: "off" } },
	},
	config: { extensions: {} },
	checks: [],
	code: "none",
};

const report = (
	check: ReturnType<typeof lines>,
	lint: OkfitConfig["lint"] = {},
	profile: Option.Option<LoadedProfile> = Option.none(),
) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [check.check] });
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig(lint), profile }))]);
		const outcome = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		const found = [...validatedOf(outcome.bundles.get(ROOT)).current.values()].flat();
		return { found, run: Option.getOrThrow(yield* engine.result(ROOT)) };
	});

describe("a core-owned family's check", () => {
	it.effect("reports under the family's source, as lint, and exits 1", () =>
		Effect.gen(function* () {
			const { found, run } = yield* report(lines(), ON);
			assert.deepStrictEqual(
				found.map(({ source, file, code, severity }) => [source, file, code, severity]),
				[["markdown", "a.md", CODE, "error"]],
			);
			assert.deepStrictEqual(
				run.report.lint.map((d) => d.code),
				[CODE],
			);
			assert.deepStrictEqual(run.profileDiagnostics, []);
			const envelope = json({
				okfitVersion: "0.0.0",
				producer: "okfit",
				okfVersion: null,
				root: ROOT,
				profile: null,
				exitCode: forDiagnostics(found),
				concepts: 2,
				diagnostics: found,
			});
			assert.strictEqual(envelope.exit_code, 1);
			assert.strictEqual(envelope.diagnostics[0]?.source, "markdown");
			assert.deepStrictEqual([envelope.summary.lint_errors, envelope.summary.profile_errors], [1, 0]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("takes its severity from [lint.markdown], and off means it does not run", () =>
		Effect.gen(function* () {
			const warned = yield* report(lines(), { markdown: { line_length: "warn" } });
			assert.deepStrictEqual(
				warned.found.map((d) => d.severity),
				["warning"],
			);
			const silent = lines();
			assert.deepStrictEqual((yield* report(silent, { markdown: { line_length: "off" } })).found, []);
			assert.deepStrictEqual(silent.runs, []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("does not run while nothing sets it, and takes the family's default", () =>
		Effect.gen(function* () {
			const unset = lines();
			assert.deepStrictEqual((yield* report(unset)).found, []);
			assert.deepStrictEqual(unset.runs, []);
			const { found } = yield* report(lines(), { markdown: { default: "warn" } });
			assert.deepStrictEqual(
				found.map((d) => [d.code, d.severity]),
				[[CODE, "warning"]],
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("is not silenced by a profile's code of the same local name", () =>
		Effect.gen(function* () {
			const { found } = yield* report(lines(), ON, Option.some(SHADOWING));
			assert.deepStrictEqual(
				found.map((d) => [d.code, d.severity]),
				[[CODE, "error"]],
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("that fails on every document leaves one folded lint error", () =>
		Effect.gen(function* () {
			const { found } = yield* report(
				lines(() => "the parser is gone"),
				ON,
			);
			assert.strictEqual(found.length, 2);
			const folded = foldCheckFailures(found);
			assert.deepStrictEqual(
				folded.map((d) => [d.source, d.file]),
				[["markdown", "a.md"]],
			);
			assert.include(folded[0]?.message ?? "", "(and 1 more document)");
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
