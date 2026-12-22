import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import type { MemoryFileSystemFaults, MemoryFileSystemSeed } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import { OkfitConfig } from "@okfit/core";
import { DateTime, Effect, FileSystem, Layer, Result } from "effect";
import { MoveError } from "../../src/errors.js";
import { runMove } from "../../src/move/run.js";
import { ROOT, mountProject, seedPlatform } from "../utils/bundle.js";
import { entryOf } from "../utils/entry.js";
import { faultEveryCall } from "../utils/everyCall.js";

const AT = DateTime.makeUnsafe("2026-09-16T12:00:00Z");
const PROJECT = {
	"okf/index.md": "# Index\n",
	"okf/a.md": "---\ntype: Note\n---\n\nSee [b](b.md).\n",
	"okf/b.md": "---\ntype: Note\n---\n\nSee [c](c.md).\n",
	"okf/c.md": "---\ntype: Note\n---\n\nNothing.\n",
};
const SEED = mountProject(PROJECT);
const MARK = "Typed by a person.\n";
const options = {
	from: "b",
	to: "topics/b2",
	cwd: ROOT,
	bundleRoot: ROOT,
	config: OkfitConfig.DEFAULTS,
	now: AT,
	entry: entryOf(ROOT, "read-write"),
};
const platform = (faults?: MemoryFileSystemFaults, seed: MemoryFileSystemSeed = SEED) =>
	Layer.mergeAll(seedPlatform(seed, faults), NodeCrypto.layerDigest);

type Change = (fs: FileSystem.FileSystem) => Effect.Effect<unknown, unknown>;

/** Makes `change` just before file system call number `nth` of the run. */
const changingAt = (nth: number, change: Change) => {
	let seen = 0;
	return MemoryFileSystem.interleave(change, { when: () => ++seen === nth });
};

/** Appends `MARK` to `file`, as an editor's save would. */
const typing =
	(file: string): Change =>
	(fs) =>
		Effect.flatMap(fs.readFileString(file), (text) => fs.writeFileString(file, text + MARK));

/** How many file system calls a dry run makes: the plan's own. */
const planned = Effect.gen(function* () {
	let calls = 0;
	const counting = MemoryFileSystem.interleave(() => Effect.void, {
		when: () => {
			calls++;
			return false;
		},
	});
	yield* runMove({ ...options, dryRun: true }).pipe(Effect.provide(platform(faultEveryCall(counting))));
	return calls;
});

/** The text of each file of the bundle, `undefined` for one that is absent. */
const texts = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const read = (file: string) => fs.readFileString(`${ROOT}/${file}`).pipe(Effect.orElseSucceed(() => undefined));
	return { a: yield* read("a.md"), b: yield* read("b.md"), c: yield* read("c.md"), moved: yield* read("topics/b2.md") };
});
const SEEDED = { a: PROJECT["okf/a.md"], b: PROJECT["okf/b.md"], c: PROJECT["okf/c.md"], moved: undefined };

/** Runs the move with `change` made at the first call after the plan's last, and answers its outcome and the files. */
const changedAfterPlan = (change: Change) =>
	Effect.gen(function* () {
		const swap = changingAt((yield* planned) + 1, change);
		const outcome = yield* Effect.gen(function* () {
			const result = yield* Effect.result(runMove({ ...options, dryRun: false }));
			return { result, files: yield* texts };
		}).pipe(Effect.provide(platform(faultEveryCall(swap))));
		assert.strictEqual(swap.ran, 1, "the change must have been made");
		return outcome;
	});

const refusedWith = (result: Result.Result<unknown, unknown>, reason: MoveError["reason"], detail: string) => {
	assert.isTrue(Result.isFailure(result), "the move must be refused");
	if (!Result.isFailure(result)) return;
	assert.instanceOf(result.failure, MoveError);
	assert.strictEqual((result.failure as MoveError).reason, reason);
	assert.strictEqual((result.failure as MoveError).detail, detail);
};

describe("an edit made while okfit mv works is never lost", () => {
	for (const name of ["a.md", "b.md"]) {
		it.effect(`${name}, edited before each call the plan makes`, () =>
			Effect.gen(function* () {
				const last = yield* planned;
				assert.isAbove(last, 10);
				let refusals = 0;
				for (let nth = 1; nth <= last; nth++) {
					const edit = changingAt(nth, typing(`${ROOT}/${name}`));
					yield* Effect.gen(function* () {
						const fs = yield* FileSystem.FileSystem;
						const result = yield* Effect.result(runMove({ ...options, dryRun: false }));
						assert.strictEqual(edit.ran, 1, `call ${nth}`);
						const moved = Result.isSuccess(result);
						if (!moved) {
							refusals++;
							refusedWith(result, "changed-during-read", name);
							// Nothing else was written, and nothing was moved.
							assert.isFalse(yield* fs.exists(`${ROOT}/topics/b2.md`));
							assert.include(yield* fs.readFileString(`${ROOT}/a.md`), "(b.md)");
						}
						const at = name === "b.md" && moved ? "topics/b2.md" : name;
						assert.include(yield* fs.readFileString(`${ROOT}/${at}`), MARK, `call ${nth}`);
					}).pipe(Effect.provide(platform(faultEveryCall(edit))));
				}
				// Controls: some edits land before the load, and are moved with it; some land after, and refuse.
				assert.isAbove(refusals, 0);
				assert.isBelow(refusals, last);
			}),
		);
	}

	it.effect("a file the move does not write, changed after the plan, refuses too", () =>
		Effect.gen(function* () {
			const { result, files } = yield* changedAfterPlan(typing(`${ROOT}/c.md`));
			refusedWith(result, "changed-during-read", "c.md");
			assert.deepStrictEqual(files, { ...SEEDED, c: SEEDED.c + MARK });
		}),
	);

	it.effect("a file deleted after the plan refuses", () =>
		Effect.gen(function* () {
			const { result, files } = yield* changedAfterPlan((fs) => fs.remove(`${ROOT}/a.md`));
			refusedWith(result, "changed-during-read", "a.md");
			assert.deepStrictEqual(files, { ...SEEDED, a: undefined });
		}),
	);

	it.effect("a file that appears at the destination after the plan is not replaced", () =>
		Effect.gen(function* () {
			const { result, files } = yield* changedAfterPlan((fs) =>
				Effect.andThen(
					fs.makeDirectory(`${ROOT}/topics`, { recursive: true }),
					fs.writeFileString(`${ROOT}/topics/b2.md`, "# Mine\n"),
				),
			);
			refusedWith(result, "destination-exists", "topics/b2.md");
			assert.deepStrictEqual(files, { ...SEEDED, moved: "# Mine\n" });
		}),
	);

	/** Runs the move with `change` made just before the last time it opens `file`. */
	const changedAtLastOpen = (file: string, dryRun: boolean, change: Change) =>
		Effect.gen(function* () {
			let opens = 0;
			const counting = MemoryFileSystem.interleave(() => Effect.void, {
				path: `${ROOT}/${file}`,
				when: () => {
					opens++;
					return false;
				},
			});
			yield* runMove({ ...options, dryRun }).pipe(Effect.provide(platform({ open: counting })));
			const swap = MemoryFileSystem.interleave(change, { path: `${ROOT}/${file}`, nth: opens });
			const outcome = yield* Effect.gen(function* () {
				const result = yield* Effect.result(runMove({ ...options, dryRun }));
				return { result, files: yield* texts };
			}).pipe(Effect.provide(platform({ open: swap })));
			assert.strictEqual(swap.ran, 1, "the change must have been made");
			return outcome;
		});

	for (const [file, key] of [
		["a.md", "a"],
		["b.md", "b"],
	] as const) {
		it.effect(`a dry run plans nothing for ${file} edited since the load`, () =>
			Effect.gen(function* () {
				const { result, files } = yield* changedAtLastOpen(file, true, typing(`${ROOT}/${file}`));
				refusedWith(result, "changed-during-read", file);
				assert.deepStrictEqual(files, { ...SEEDED, [key]: SEEDED[key] + MARK });
			}),
		);

		// The last open is the read made just before the file's own write: every earlier check has passed.
		it.effect(`${file}, edited once the writes have begun, is not written over`, () =>
			Effect.gen(function* () {
				const { result, files } = yield* changedAtLastOpen(file, false, typing(`${ROOT}/${file}`));
				refusedWith(result, "changed-during-read", file);
				assert.strictEqual(files[key], SEEDED[key] + MARK);
				assert.isUndefined(files.moved);
			}),
		);

		it.effect(`${file}, deleted once the writes have begun, is not written again`, () =>
			Effect.gen(function* () {
				const { result, files } = yield* changedAtLastOpen(file, false, (fs) => fs.remove(`${ROOT}/${file}`));
				refusedWith(result, "changed-during-read", file);
				assert.isUndefined(files[key]);
				assert.isUndefined(files.moved);
			}),
		);
	}

	it.effect("a file that appears at the destination during the writes is not replaced", () =>
		Effect.gen(function* () {
			// Before the second rename, the moved file's own atomic write: only the check before the final rename is left.
			const appear = MemoryFileSystem.interleave((fs) => fs.writeFileString(`${ROOT}/topics/b2.md`, "# Mine\n"), {
				nth: 2,
			});
			yield* Effect.gen(function* () {
				const result = yield* Effect.result(runMove({ ...options, dryRun: false }));
				assert.strictEqual(appear.ran, 1);
				refusedWith(result, "destination-exists", "topics/b2.md");
				assert.strictEqual((yield* texts).moved, "# Mine\n");
			}).pipe(Effect.provide(platform({ rename: appear })));
		}),
	);

	it.effect("a dangling link at the destination is not replaced, a dry run included", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			for (const dryRun of [true, false]) {
				refusedWith(yield* Effect.result(runMove({ ...options, dryRun })), "destination-exists", "topics/b2.md");
				assert.strictEqual(yield* fs.readLink(`${ROOT}/topics/b2.md`), "/nowhere");
				assert.deepStrictEqual(yield* texts, SEEDED);
			}
		}).pipe(
			Effect.provide(platform(undefined, { ...SEED, [`${ROOT}/topics/b2.md`]: MemoryFileSystem.symlink("/nowhere") })),
		),
	);

	it.effect("a byte-order mark is not a change", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const { plan } = yield* runMove({ ...options, dryRun: false });
			const edit = plan.edits.find(({ path }) => path === "a.md");
			assert.strictEqual(edit?.before, `\uFEFF${SEEDED.a}`);
			const bytes = yield* fs.readFile(`${ROOT}/a.md`);
			assert.deepStrictEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
			assert.include(new TextDecoder().decode(bytes), "(topics/b2.md)");
		}).pipe(Effect.provide(platform(undefined, { ...SEED, [`${ROOT}/a.md`]: `\uFEFF${SEEDED.a}` }))),
	);

	it.effect("control: with nothing changed the same move is made", () =>
		Effect.gen(function* () {
			const { result, files } = yield* changedAfterPlan(() => Effect.void);
			assert.isTrue(Result.isSuccess(result));
			assert.isDefined(files.moved);
			assert.isUndefined(files.b);
			assert.include(files.a ?? "", "(topics/b2.md)");
		}),
	);
});
