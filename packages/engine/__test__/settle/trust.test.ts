import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import { splitRetired } from "../../src/settle/trust.js";
import type { InFlightEntry, InFlightFile } from "../../src/submit/inflight.js";
import { entryOf } from "../utils/settleWorld.js";

const R = "a".repeat(40);
const P = "b".repeat(40);
const L = "c".repeat(40);
const fileOf = (entries: ReadonlyArray<InFlightEntry>): InFlightFile => ({
	entries,
	conflicted: [],
	retired: [{ topic: "fix-a", commit: R }],
	built: [],
});
const item = { topic: "fix-a", commit: R };
const waiting: InFlightEntry = { ...entryOf("fix-a", "", [], 1), pushedCommit: Option.some(P) };

describe("splitRetired", () => {
	it("keeps a retired commit whose entry has no local commit and a pushed one, held or not", () => {
		for (const held of [new Set<string>(), new Set([R])]) {
			assert.deepStrictEqual(splitRetired(fileOf([waiting]), held), { unfinished: [item], orphans: [], gone: [] });
		}
	});

	it("without such an entry it is gone when not held, an orphan when held", () => {
		const others = [
			[],
			[entryOf("fix-a", L, [], 1)],
			[{ ...waiting, pushedCommit: Option.none() }],
			[{ ...waiting, topic: "fix-b" }],
		];
		for (const entries of others) {
			assert.deepStrictEqual(splitRetired(fileOf(entries), new Set()), { unfinished: [], orphans: [], gone: [item] });
			assert.deepStrictEqual(splitRetired(fileOf(entries), new Set([R])), {
				unfinished: [],
				orphans: [item],
				gone: [],
			});
		}
	});
});
