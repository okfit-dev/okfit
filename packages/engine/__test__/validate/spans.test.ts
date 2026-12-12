import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import type { CapturedSpan } from "@effected/plugin/testing";
import { SpanCapture } from "@effected/plugin/testing";
import { GitHistory } from "@okfit/profiles";
import { DateTime, Effect, Exit, Layer, Option } from "effect";
import { selectBundles } from "../../src/config/set.js";
import { run } from "../../src/validate/run.js";
import { runSet } from "../../src/validate/runSet.js";
import { ROOT, SEED, moduleConcept, sessionConfig, sessionPlatform } from "../utils/bundle.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { setAt, writeTree } from "../utils/set.js";

const now = DateTime.makeUnsafe("2026-09-05T00:00:00Z");
const SKIP = { tier: "edit" } as const;
const MARKER = "ZZ-LEAK-MARKER";

const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));

const CONCEPT = "---\ntype: Note\ntitle: Idea\ndescription: An idea.\nstatus: stable\n---\n\n# Idea\n\nAn idea.\n";
/** A concept whose body (not its frontmatter) carries the marker. */
const LEAKY = `---\ntype: Note\ntitle: Idea\ndescription: An idea.\nstatus: stable\n---\n\n# Idea\n\n${MARKER} in the body.\n`;
const OWN = (extra: string): string => `[bundle]\npath = "."\n${extra}`;

/** The spans of `spans` that ended, named `name`. */
const endedNamed = (spans: ReadonlyArray<CapturedSpan>, name: string): ReadonlyArray<CapturedSpan> =>
	spans.filter((span) => span.name === name && span.outcome !== "unended");

/** Resolves and validates the whole set of the project at `dir`, returning every span the program started. */
const validateSetCapturing = (dir: string) =>
	Effect.gen(function* () {
		const { exit, spans } = yield* SpanCapture.run(
			Effect.gen(function* () {
				const set = yield* setAt(dir);
				const bundles = yield* selectBundles(set, Option.none());
				yield* runSet({ set, bundles, now, ...SKIP });
			}).pipe(Effect.provide(platform)),
		);
		// `SpanCapture.run` never fails: a program that failed would otherwise leave a short list that proves little.
		assert.isTrue(Exit.isSuccess(exit), "the validate run failed");
		return spans;
	});

/** Every leaf of an attribute value: the value itself, or each member of an array (at any depth). */
const leaves = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value.flatMap(leaves) : [value]);

describe("validate spans", () => {
	it.effect("a validate run ends Validate.run with its counts", () =>
		Effect.gen(function* () {
			// Three concepts; the third links to a file the bundle does not hold, so the run reports something.
			const seed = { ...SEED, [`${ROOT}/c.md`]: moduleConcept("C", "See [gone](gone.md).") };
			const { exit, spans } = yield* SpanCapture.run(
				run({
					root: ROOT,
					projectRoot: "/repo",
					config: sessionConfig(),
					profile: Option.none(),
					now,
					bundleName: "kit",
					...SKIP,
				}).pipe(Effect.provide(sessionPlatform(seed))),
			);
			if (!Exit.isSuccess(exit)) return assert.fail("the validate run failed");
			const result = exit.value;
			const diagnostics =
				result.report.conformance.length + result.report.lint.length + result.profileDiagnostics.length;
			// The control: a clean bundle would record a zero that any constant satisfies.
			assert.isAbove(diagnostics, 0);
			const runs = endedNamed(spans, "Validate.run");
			assert.strictEqual(runs.length, 1);
			const attributes = runs[0]?.attributes;
			assert.strictEqual(attributes?.get("okfit.bundle.name"), "kit");
			assert.strictEqual(attributes?.get("okfit.documents.count"), 3);
			// The span counts what the step itself reported: a check's findings (`broken-links`) are stored after it ends.
			const fromChecks = result.report.lint.filter(({ code }) => code === "broken-links").length;
			assert.isAbove(fromChecks, 0);
			assert.strictEqual(attributes?.get("okfit.diagnostics.count"), diagnostics - fromChecks);
		}),
	);

	it.effect("a set run ends Validate.runSet over each bundle's Validate.run", () =>
		withDir("okfit-spans-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.bb]\npath = "bb"\n',
					"aa/okfit.toml": OWN('profile = "none"\n'),
					"bb/okfit.toml": OWN('profile = "none"\n'),
					"aa/index.md": "# Index\n",
					"bb/index.md": "# Index\n",
					"aa/notes/idea.md": CONCEPT,
					"bb/notes/idea.md": CONCEPT,
				});
				const spans = yield* validateSetCapturing(dir);
				const sets = endedNamed(spans, "Validate.runSet");
				const runs = endedNamed(spans, "Validate.run");
				assert.strictEqual(sets.length, 1);
				assert.strictEqual(sets[0]?.attributes.get("okfit.bundles.count"), 2);
				assert.deepStrictEqual(runs.map((span) => span.attributes.get("okfit.bundle.name")).sort(), ["aa", "bb"]);
				// Each bundle's run is a child of its bundle step, under the one dispatch the set span covers.
				assert.deepStrictEqual(
					runs.map((span) => span.parent),
					[Option.some("Engine.bundleStep"), Option.some("Engine.bundleStep")],
				);
				for (const span of runs) {
					assert.deepStrictEqual(SpanCapture.ancestorNames(spans, span), [
						"Engine.bundleStep",
						"Engine.dispatch",
						"Validate.runSet",
					]);
				}
				// The two resolvers are spans of their own, with nothing recorded but the outcome.
				for (const name of ["ProjectConfig.resolve", "BundleSet.resolve"]) {
					const resolvers = endedNamed(spans, name);
					assert.strictEqual(resolvers.length, 1, name);
					assert.deepStrictEqual(
						resolvers.map((span) => span.attributes.size),
						[0],
						`${name} records no attribute`,
					);
				}
			}),
		),
	);

	it.effect("no span attribute holds a path or document text", () =>
		withDir("okfit-spans-", (dir) =>
			Effect.gen(function* () {
				// A mounted bundle whose directory name and whose one document both carry the marker.
				yield* writeTree(dir, {
					"okfit.toml": `[bundles.mm]\npath = "${MARKER}"\n`,
					[`${MARKER}/okfit.toml`]: OWN('profile = "none"\n'),
					[`${MARKER}/index.md`]: "# Index\n",
					[`${MARKER}/notes/idea.md`]: LEAKY,
				});
				const spans = yield* validateSetCapturing(dir);
				// The control: the spans of the validate path were captured, with attributes to check.
				const names = new Set(spans.map((span) => span.name));
				for (const name of ["ProjectConfig.resolve", "BundleSet.resolve", "Validate.runSet", "Validate.run"]) {
					assert.isTrue(names.has(name), `${name} was not captured: ${[...names].join(", ")}`);
				}
				// The rule holds for okfit's own spans. The kit's libraries (spans named `effected.*`) may carry file paths:
				// a known limit, recorded in the telemetry Interface and not fixed here. Pin that the exclusion below is not
				// vacuous: a kit that drops the prefix, or stops emitting these spans, fails this line.
				assert.isTrue(
					[...names].some((name) => name.startsWith("effected.")),
					`no kit span was captured: ${[...names].join(", ")}`,
				);
				const own = spans.filter((span) => !span.name.startsWith("effected."));
				const entries = own.flatMap((span) =>
					[...span.attributes].map(([key, value]) => ({ span: span.name, key, value })),
				);
				assert.isAbove(entries.length, 0);
				const offences = entries
					.filter(({ value }) =>
						leaves(value).some(
							(leaf) =>
								(typeof leaf === "string" && (leaf.startsWith("/") || leaf.includes(MARKER))) ||
								JSON.stringify(leaf)?.includes(MARKER),
						),
					)
					.map(({ span, key, value }) => `${span} ${key}: ${JSON.stringify(value)}`);
				// Joined, so a failure prints every offending attribute with its span.
				assert.strictEqual(offences.join("\n"), "");
			}),
		),
	);
});
