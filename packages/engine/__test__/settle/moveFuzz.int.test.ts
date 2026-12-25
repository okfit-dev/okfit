/**
 * @module-tag int
 */

// Random walks over a checkout with changes in flight: no line the user wrote may be lost, and no push may take a part
// of a change out. `OKFIT_FUZZ_SEEDS=4-9,12` runs others; `OKFIT_FUZZ_STEPS=0,2,5` keeps only those steps of each walk.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Effect } from "effect";
import { stepsOf, walk } from "../utils/moveFuzz.js";
import { submitPlatform } from "../utils/submitWorld.js";

const named = process.env.OKFIT_FUZZ_SEEDS ?? "1-3,401";
const seeds = named.split(",").flatMap((range) => {
	const [first = 1, last = first] = range.split("-").map(Number);
	return Array.from({ length: last - first + 1 }, (_, i) => first + i);
});
const only = process.env.OKFIT_FUZZ_STEPS?.split(",").map(Number);
const out = process.env.OKFIT_FUZZ_OUT;
const until = Date.now() + Number(process.env.OKFIT_FUZZ_MS ?? Number.POSITIVE_INFINITY);

layer(submitPlatform)("random walks over a checkout with changes in flight", (it) => {
	it.effect(
		`seeds ${named}`,
		() =>
			Effect.gen(function* () {
				const broken: Array<string> = [];
				yield* Effect.forEach(
					seeds,
					(seed) =>
						Effect.gen(function* () {
							if (Date.now() > until) return;
							const steps = stepsOf(seed).filter((_, at) => only === undefined || only.includes(at));
							const { violation, log, limits, kills, pushes, unexplained } = yield* walk(steps);
							if (out !== undefined) {
								writeFileSync(join(out, `seed-${seed}${only === undefined ? "" : "-part"}.log`), `${log.join("\n")}\n`);
								appendFileSync(
									join(out, "summary.txt"),
									`${seed}\t${violation === undefined ? "ok" : violation.rule}\t${kills} kills\t${pushes} pushes\t${limits} limits\t${unexplained} unexplained\t${steps.length} steps\t${violation?.detail.replace(/\n/g, " ").slice(0, 200) ?? ""}\n`,
								);
							}
							if (violation !== undefined) {
								broken.push(`seed ${seed}: ${violation.rule}: ${violation.detail}\n${log.join("\n")}`);
							}
						}),
					{ concurrency: 6, discard: true },
				);
				assert.deepStrictEqual(broken, []);
			}),
		600_000,
	);
});
