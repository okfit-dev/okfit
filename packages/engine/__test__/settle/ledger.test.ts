import { assert, layer } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { makeLedger } from "../../src/settle/ledger.js";
import type { InFlightFile } from "../../src/submit/inflight.js";
import { InFlightRecord } from "../../src/submit/inflight.js";

const [A, B, C] = ["a".repeat(40), "b".repeat(40), "c".repeat(40)] as const;
const START: InFlightFile = {
	entries: [],
	conflicted: [{ path: "old.md", baseline: 1 }],
	retired: [
		{ topic: "fix-a", commit: A },
		{ topic: "fix-a", commit: B },
		{ topic: "fix-b", commit: A },
	],
	built: [B, C],
};

const NoRecord = Layer.succeed(InFlightRecord)({ read: () => Effect.succeed(START), write: () => Effect.void });

/** A ledger over {@link START} and every file it wrote. */
const recording = Effect.gen(function* () {
	const writes: Array<InFlightFile> = [];
	const ledger = yield* makeLedger("/git", START, true).pipe(
		Effect.updateService(InFlightRecord, (real) => ({
			...real,
			write: (_gitDir, file) => Effect.sync(() => void writes.push(file)),
		})),
	);
	return { ledger, writes };
});

layer(NoRecord)("Ledger", (it) => {
	it.effect("listConflicts adds the paths; the next addConflicted narrows to the earlier list plus the real ones", () =>
		Effect.gen(function* () {
			const { ledger, writes } = yield* recording;
			yield* ledger.listConflicts([
				{ path: "a.md", baseline: 2 },
				{ path: "b.md", baseline: 0 },
				{ path: "old.md", baseline: 0 },
			]);
			assert.deepStrictEqual(writes[0]?.conflicted, [
				{ path: "a.md", baseline: 2 },
				{ path: "b.md", baseline: 0 },
				{ path: "old.md", baseline: 0 },
			]);
			yield* ledger.addConflicted([{ path: "b.md", baseline: 0 }]);
			assert.deepStrictEqual(writes[1]?.conflicted, [
				{ path: "b.md", baseline: 0 },
				{ path: "old.md", baseline: 1 },
			]);
			assert.strictEqual(writes.length, 2);
		}),
	);

	it.effect("a listing kept after a failed move is not taken back by a later one", () =>
		Effect.gen(function* () {
			const { ledger } = yield* recording;
			yield* ledger.listConflicts([{ path: "a.md", baseline: 0 }]);
			yield* ledger.addConflicted(ledger.file().conflicted);
			yield* ledger.listConflicts([{ path: "b.md", baseline: 0 }]);
			yield* ledger.addConflicted([]);
			assert.deepStrictEqual(
				ledger.file().conflicted.map((item) => item.path),
				["a.md", "old.md"],
			);
		}),
	);

	it.effect("prune matches a retired item by topic and commit, in one write, and only on a change", () =>
		Effect.gen(function* () {
			const { ledger, writes } = yield* recording;
			yield* ledger.prune({ retired: [{ topic: "fix-b", commit: B }], built: [A] });
			assert.strictEqual(writes.length, 0);
			yield* ledger.prune({ retired: [{ topic: "fix-a", commit: A }], built: [C] });
			assert.strictEqual(writes.length, 1);
			assert.deepStrictEqual(writes[0]?.retired, [
				{ topic: "fix-a", commit: B },
				{ topic: "fix-b", commit: A },
			]);
			assert.deepStrictEqual(writes[0]?.built, [B]);
		}),
	);

	it.effect("setCarried names the edits set aside until they are back, writing only on a change", () =>
		Effect.gen(function* () {
			const { ledger, writes } = yield* recording;
			assert.notProperty(ledger.file(), "carried");
			yield* ledger.setCarried(undefined);
			assert.lengthOf(writes, 0);
			yield* ledger.setCarried({ commit: A, switched: true });
			yield* ledger.setCarried({ commit: A, switched: true });
			yield* ledger.setCarried({ commit: A, switched: false });
			assert.deepStrictEqual(
				writes.map(({ carried }) => carried),
				[
					{ commit: A, switched: true },
					{ commit: A, switched: false },
				],
			);
			yield* ledger.setCarried(undefined);
			assert.notProperty(writes.at(-1), "carried");
			assert.lengthOf(writes, 3);
		}),
	);

	it.effect("dropConflicted takes the named paths off the list, writing only on a change", () =>
		Effect.gen(function* () {
			const { ledger, writes } = yield* recording;
			yield* ledger.dropConflicted(new Set(["other.md"]));
			assert.lengthOf(writes, 0);
			yield* ledger.dropConflicted(new Set(["old.md"]));
			assert.deepStrictEqual(writes[0]?.conflicted, []);
		}),
	);
});
