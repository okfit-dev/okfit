import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect } from "effect";
import type { CitedState } from "../../src/cited/signal.js";
import { citedFor, citedSignals } from "../../src/cited/signal.js";
import { Trust } from "../../src/provenance/Trust.js";
import { ConceptQuery } from "../../src/query/ConceptQuery.js";
import { runContextTrust } from "../../src/trust/run.js";
import { loadPickerCandidates, loadStaleCandidates } from "../../src/verify/run.js";
import {
	CitedPlatform,
	VERIFIED_AT,
	citedTree,
	citing,
	ownOf,
	readAt,
	verifyLimit,
	writeAt,
	writeTree,
} from "../utils/cited.js";
import { withDir } from "../utils/git.js";

const CHANGED = "export const LIMIT = 10;\n";
const NOW = DateTime.makeUnsafe("2026-10-11T18:00:00Z");

/** A project whose verified concept cites `values`, and the signals of its bundle now. */
const withVerified = <A, E, R>(
	values: ReadonlyArray<string>,
	body: (dir: string) => Effect.Effect<A, E, R>,
	extra?: string,
) =>
	withDir("okfit-cited-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, citedTree(citing(values, extra)));
			yield* verifyLimit(dir);
			return yield* body(dir);
		}),
	).pipe(Effect.provide(CitedPlatform));

const signalAt = (dir: string) =>
	Effect.gen(function* () {
		const { entry, bundle } = yield* ownOf(dir);
		const signals = yield* Trust.signals(bundle, entry.config, NOW);
		const cited = yield* citedSignals(entry, bundle, signals);
		return { entry, bundle, signals, cited, one: citedFor(cited, "limit") };
	});

const rowsAt = (dir: string, stale = false) =>
	Effect.gen(function* () {
		const { entry } = yield* ownOf(dir);
		const options = {
			bundleRoot: entry.root,
			projectRoot: entry.projectRoot,
			config: entry.config,
			entry,
			now: NOW,
		};
		const { candidates } = yield* stale ? loadStaleCandidates(options) : loadPickerCandidates(options);
		return candidates.map(({ id, integrity, cited }) => [id, integrity, cited]);
	});

describe("the cited signal", () => {
	it.effect("a changed file wins, then one not checked, then one not recorded", () =>
		Effect.gen(function* () {
			const cases: ReadonlyArray<readonly [ReadonlyArray<string>, CitedState, CitedState]> = [
				// The values, the state as verified, and the state once `src/limit.ts` changed.
				[["../src/limit.ts", "../src/other.ts"], "unchanged", "changed"],
				[["../src/limit.ts", "gone:a.ts"], "not-checked", "changed"],
				[["gone:a.ts"], "not-checked", "not-checked"],
				[["https://example.com/a.ts", "../src"], "none", "none"],
			];
			for (const [values, before, after] of cases) {
				yield* withVerified(values, (dir) =>
					Effect.gen(function* () {
						assert.strictEqual((yield* signalAt(dir)).one.state, before, values.join());
						yield* writeAt(dir, "src/limit.ts", CHANGED);
						assert.strictEqual((yield* signalAt(dir)).one.state, after, values.join());
					}),
				);
			}
		}),
	);

	it.effect(
		"a file that could be read and has no entry is not recorded; one that is not a file any more is not checked",
		() =>
			withVerified(["../src/limit.ts", "../src/other.ts"], (dir) =>
				Effect.gen(function* () {
					const text = yield* readAt(dir, "okf/limit.md");
					yield* writeAt(dir, "okf/limit.md", text.replace(/ {6}'\.\.\/src\/other\.ts': .*\n/u, ""));
					assert.strictEqual((yield* signalAt(dir)).one.state, "not-recorded");
					yield* writeAt(dir, "okf/limit.md", text);
					const { rm, mkdir } = yield* Effect.promise(() => import("node:fs/promises"));
					yield* Effect.promise(async () => {
						await rm(`${dir}/src/other.ts`);
						await mkdir(`${dir}/src/other.ts`);
					});
					assert.strictEqual((yield* signalAt(dir)).one.state, "not-checked");
				}),
			),
	);

	it.effect("filters a list and counts in the trust summary, and leaves integrity current", () =>
		withVerified(["../src/limit.ts"], (dir) =>
			Effect.gen(function* () {
				yield* writeAt(dir, "src/limit.ts", CHANGED);
				const { entry, bundle, signals, cited } = yield* signalAt(dir);
				const ids = (filter: { readonly codeChanged?: boolean; readonly drifted?: boolean }) =>
					Effect.map(ConceptQuery.list(bundle, entry.config, filter, signals, cited), (all) => all.map(({ id }) => id));
				assert.deepStrictEqual(yield* ids({ codeChanged: true }), ["limit"]);
				assert.deepStrictEqual(yield* ids({ codeChanged: false }), []);
				assert.deepStrictEqual(yield* ids({ drifted: true }), []);
				assert.strictEqual(signals.get("limit")?.integrity, "current");
				const summary = yield* runContextTrust({ bundleRoot: entry.root, config: entry.config, now: NOW, entry });
				assert.deepStrictEqual([summary.drifted, summary.code_changed, summary.code_not_recorded], [0, 1, 0]);
			}),
		),
	);

	it.effect("the picker offers a concept its actor verified once the code it cites changed, and not before", () =>
		withVerified(["../src/limit.ts"], (dir) =>
			Effect.gen(function* () {
				assert.deepStrictEqual(yield* rowsAt(dir), []);
				yield* writeAt(dir, "src/limit.ts", CHANGED);
				assert.deepStrictEqual(yield* rowsAt(dir), [["limit", "current", "changed"]]);
				yield* verifyLimit(dir, { at: DateTime.addDuration(VERIFIED_AT, "1 hour") });
				assert.deepStrictEqual(yield* rowsAt(dir), []);
			}),
		),
	);

	it.effect("a stale row says whether its code changed", () =>
		withVerified(
			["../src/limit.ts"],
			(dir) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(yield* rowsAt(dir, true), [["limit", "current", "unchanged"]]);
					yield* writeAt(dir, "src/limit.ts", CHANGED);
					assert.deepStrictEqual(yield* rowsAt(dir, true), [["limit", "current", "changed"]]);
				}),
			"stale_after: 2026-10-11T00:00:00Z\n",
		),
	);
});
