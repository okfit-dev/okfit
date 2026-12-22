import { mkdir, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import type { MemoryFileSystemFaults, MemoryFileSystemSeed } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import { OkfitConfig } from "@okfit/core";
import { DateTime, Deferred, Effect, Fiber, FileSystem, Layer, PlatformError, Result, Runtime } from "effect";
import { MoveError, MoveWriteError } from "../../src/errors.js";
import { runMove } from "../../src/move/run.js";
import { ROOT, mountProject, seedPlatform } from "../utils/bundle.js";
import { entryOf, setOf } from "../utils/entry.js";
import { faultEveryCall } from "../utils/everyCall.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { treeOf } from "../utils/tree.js";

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
	set: setOf([entryOf(ROOT, "read-write")]),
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

const failedWith = (
	result: Result.Result<unknown, unknown>,
	expected: Pick<MoveWriteError, "file" | "written" | "finish"> & { readonly reason?: string },
): MoveWriteError => {
	assert.isTrue(Result.isFailure(result), "the move must fail");
	const error = Result.isFailure(result) ? result.failure : undefined;
	assert.instanceOf(error, MoveWriteError);
	const failure = error as MoveWriteError;
	const { file, written, finish, reason } = failure;
	assert.deepStrictEqual(
		{ file, written, finish },
		{ file: expected.file, written: expected.written, finish: expected.finish },
	);
	if (expected.reason !== undefined) assert.strictEqual(reason, expected.reason);
	assert.deepStrictEqual([failure.from, failure.to], ["b.md", "topics/b2.md"]);
	assert.strictEqual(failure[Runtime.errorExitCode], 3);
	return failure;
};

/** The reason given for a file that changed after the first write. */
const CHANGED = "it changed since okfit mv read it";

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

	// `a.md` is the first file written; `b.md` is reached with `a.md` already written, so the failure names it.
	const refusedAtItsWrite = (result: Result.Result<unknown, unknown>, file: "a.md" | "b.md") =>
		file === "a.md"
			? refusedWith(result, "changed-during-read", file)
			: failedWith(result, { file, reason: CHANGED, written: ["a.md"], finish: "run-again" });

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
				refusedAtItsWrite(result, file);
				assert.strictEqual(files[key], SEEDED[key] + MARK);
				assert.isUndefined(files.moved);
			}),
		);

		it.effect(`${file}, deleted once the writes have begun, is not written again`, () =>
			Effect.gen(function* () {
				const { result, files } = yield* changedAtLastOpen(file, false, (fs) => fs.remove(`${ROOT}/${file}`));
				refusedAtItsWrite(result, file);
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
				failedWith(result, {
					file: "topics/b2.md",
					reason: "a file appeared there after the move was planned",
					written: ["a.md", "b.md"],
					finish: "rename",
				});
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

describe("a move that fails part way names what was written", () => {
	const note = (body: string) => `---\ntype: Note\n---\n\n${body}\n`;
	const SEEDS = {
		"index.md": "# Index\n",
		"a.md": note("See [b](b.md)."),
		"b.md": note("See [c](c.md)."),
		"c.md": note("See [b](b.md)."),
	};
	const seeded = (dir: string, files: Record<string, string> = SEEDS) =>
		Effect.promise(async () => {
			for (const [name, text] of Object.entries(files)) {
				await mkdir(join(dir, name, ".."), { recursive: true });
				await writeFile(join(dir, name), text);
			}
		});
	const move = (dir: string, to = "topics/b2") =>
		runMove({
			...options,
			to,
			cwd: dir,
			bundleRoot: dir,
			entry: entryOf(dir, "read-write"),
			set: setOf([entryOf(dir, "read-write")]),
			dryRun: false,
		});
	const tree = (dir: string) => Effect.promise(() => treeOf(dir));
	/** The tree the same move leaves when nothing disturbs it. */
	const undisturbed = withDir("okfit-mv-", (dir) =>
		Effect.gen(function* () {
			yield* seeded(dir);
			yield* move(dir);
			return yield* tree(dir);
		}),
	);

	const denied = (method: string, at: string) =>
		PlatformError.systemError({ _tag: "PermissionDenied", module: "FileSystem", method, pathOrDescriptor: at });
	/** Fails the `nth` rename: each atomic write makes one, and the last is the move itself. */
	const failRename = (nth: number) => {
		let renames = 0;
		return MemoryFileSystem.layerFaulty({
			rename: (_from, to) => (++renames === nth ? Effect.fail(denied("rename", String(to))) : undefined),
		});
	};

	for (const row of [
		{ nth: 1, file: "a.md", written: [], finish: "run-again" },
		{ nth: 2, file: "c.md", written: ["a.md"], finish: "run-again" },
		{ nth: 3, file: "b.md", written: ["a.md", "c.md"], finish: "run-again" },
		{ nth: 4, file: "topics/b2.md", written: ["a.md", "c.md", "b.md"], finish: "rename" },
	] as const) {
		it.effect(`rename ${row.nth} fails: ${row.file} is named, and the advice (${row.finish}) finishes the move`, () =>
			withDir("okfit-mv-", (dir) =>
				Effect.gen(function* () {
					yield* seeded(dir);
					const result = yield* Effect.result(move(dir).pipe(Effect.provide(failRename(row.nth))));
					const { message } = failedWith(result, row);
					assert.notInclude(message, "\n");
					assert.include(message, `could not write ${row.file}: `);
					assert.include(
						message,
						row.written.length === 0
							? "; no file was written before it; "
							: `; already written: ${row.written.join(", ")}; `,
					);
					assert.isTrue(
						message.endsWith(
							row.finish === "run-again"
								? "; run okfit mv again to finish the move"
								: "; once nothing is at topics/b2.md, rename b.md to topics/b2.md by hand to finish the move",
						),
						message,
					);
					const after = yield* tree(dir);
					assert.isDefined(after["b.md"]);
					assert.isUndefined(after["topics/b2.md"]);
					// No temporary file is left either.
					assert.deepStrictEqual(Object.keys(after).sort(), [...Object.keys(SEEDS), "topics/"].sort());
					if (row.finish === "run-again") yield* move(dir);
					else yield* Effect.promise(() => rename(join(dir, "b.md"), join(dir, "topics/b2.md")));
					assert.deepStrictEqual(yield* tree(dir), yield* undisturbed);
				}),
			).pipe(Effect.provide(TestPlatform)),
		);
	}

	it.effect("the last rename fails with the moved file's text unchanged: running again is the advice, and safe", () =>
		withDir("okfit-mv-", (dir) =>
			Effect.gen(function* () {
				yield* seeded(dir, { ...SEEDS, "b.md": note("No links.") });
				const result = yield* Effect.result(move(dir).pipe(Effect.provide(failRename(4))));
				failedWith(result, { file: "topics/b2.md", written: ["a.md", "c.md", "b.md"], finish: "run-again" });
				yield* move(dir);
				const after = yield* tree(dir);
				assert.strictEqual(after["topics/b2.md"], note("No links."));
				assert.isUndefined(after["b.md"]);
				assert.strictEqual(after["a.md"], note("See [b](topics/b2.md)."));
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("the destination's directory, gone and not makeable again after the writes, is named with them", () =>
		withDir("okfit-mv-", (dir) =>
			Effect.gen(function* () {
				yield* seeded(dir);
				const gone = MemoryFileSystem.interleave((fs) => fs.remove(join(dir, "topics"), { recursive: true }), {
					nth: 3,
				});
				let made = 0;
				const faulty = MemoryFileSystem.layerFaulty({
					rename: gone,
					makeDirectory: (at) => (++made === 2 ? Effect.fail(denied("makeDirectory", at)) : undefined),
				});
				const result = yield* Effect.result(move(dir).pipe(Effect.provide(faulty)));
				assert.strictEqual(gone.ran, 1);
				failedWith(result, { file: "topics/b2.md", written: ["a.md", "c.md", "b.md"], finish: "rename" });
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a link that appears at the destination's directory during the writes: the advice finishes the move", () =>
		withDir("okfit-mv-", (dir) =>
			withDir("okfit-mv-outside-", (outside) =>
				Effect.gen(function* () {
					yield* seeded(dir);
					const topics = join(dir, "topics");
					// Before the third rename, the moved file's own atomic write: only the check before the final rename is left.
					const swap = MemoryFileSystem.interleave(
						() =>
							Effect.promise(async () => {
								await rm(topics, { recursive: true });
								await symlink(outside, topics);
							}),
						{ nth: 3 },
					);
					const result = yield* Effect.result(
						move(dir).pipe(Effect.provide(MemoryFileSystem.layerFaulty({ rename: swap }))),
					);
					assert.strictEqual(swap.ran, 1);
					const { message } = failedWith(result, {
						file: "topics/b2.md",
						reason: "a link appeared at its directory after the move was planned; remove the link first",
						written: ["a.md", "c.md", "b.md"],
						finish: "rename",
					});
					assert.include(message, "rename b.md to topics/b2.md by hand to finish the move");
					assert.deepStrictEqual(yield* Effect.promise(() => readdir(outside)), []);
					yield* Effect.promise(async () => {
						await rm(topics);
						await mkdir(topics);
						await rename(join(dir, "b.md"), join(topics, "b2.md"));
					});
					assert.deepStrictEqual(yield* tree(dir), yield* undisturbed);
				}),
			),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a file that cannot be read back is named with the reason, before the first write too", () =>
		withDir("okfit-mv-", (dir) =>
			Effect.gen(function* () {
				yield* seeded(dir);
				const a = join(dir, "a.md");
				let opens = 0;
				const counting = MemoryFileSystem.layerFaulty({
					open: (path) => {
						if (path === a) opens++;
						return undefined;
					},
				});
				yield* move(dir).pipe(Effect.provide(counting));
				yield* Effect.promise(() => rename(join(dir, "topics/b2.md"), join(dir, "b.md")));
				yield* seeded(dir);
				let seen = 0;
				const failing = MemoryFileSystem.layerFaulty({
					open: (path) => (path === a && ++seen === opens ? Effect.fail(denied("open", a)) : undefined),
				});
				const before = yield* tree(dir);
				const result = yield* Effect.result(move(dir).pipe(Effect.provide(failing)));
				const { reason } = failedWith(result, { file: "a.md", written: [], finish: "run-again" });
				assert.include(reason, "PermissionDenied");
				assert.deepStrictEqual(yield* tree(dir), before);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a file changed after the first write stops there", () =>
		withDir("okfit-mv-", (dir) =>
			Effect.gen(function* () {
				yield* seeded(dir);
				const edit = MemoryFileSystem.interleave(typing(join(dir, "c.md")), { nth: 1 });
				const result = yield* Effect.result(
					move(dir).pipe(Effect.provide(MemoryFileSystem.layerFaulty({ rename: edit }))),
				);
				assert.strictEqual(edit.ran, 1);
				failedWith(result, { file: "c.md", reason: CHANGED, written: ["a.md"], finish: "run-again" });
				const after = yield* tree(dir);
				assert.strictEqual(after["c.md"], SEEDS["c.md"] + MARK);
				assert.strictEqual(after["b.md"], SEEDS["b.md"]);
				assert.isUndefined(after["topics/b2.md"]);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a file that appears at the destination during the writes is not replaced", () =>
		withDir("okfit-mv-", (dir) =>
			Effect.gen(function* () {
				yield* seeded(dir);
				const appear = MemoryFileSystem.interleave((fs) => fs.writeFileString(join(dir, "topics/b2.md"), "# Mine\n"), {
					nth: 3,
				});
				const result = yield* Effect.result(
					move(dir).pipe(Effect.provide(MemoryFileSystem.layerFaulty({ rename: appear }))),
				);
				assert.strictEqual(appear.ran, 1);
				const { message } = failedWith(result, {
					file: "topics/b2.md",
					reason: "a file appeared there after the move was planned",
					written: ["a.md", "c.md", "b.md"],
					finish: "rename",
				});
				assert.include(message, "once nothing is at topics/b2.md, rename");
				assert.strictEqual((yield* tree(dir))["topics/b2.md"], "# Mine\n");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("an interrupt during the writes does not stop them half way", () =>
		withDir("okfit-mv-", (dir) =>
			Effect.gen(function* () {
				yield* seeded(dir);
				const gate = MemoryFileSystem.gate({ times: 1 });
				const running = yield* Effect.forkChild(
					move(dir).pipe(Effect.provide(MemoryFileSystem.layerFaulty({ rename: gate }))),
				);
				yield* Deferred.await(gate.arrived);
				// Started at once, so the interrupt has reached the move while its first rename is still held.
				const interrupting = yield* Effect.forkChild(Fiber.interrupt(running), { startImmediately: true });
				yield* Deferred.succeed(gate.release, undefined);
				yield* Fiber.join(interrupting);
				assert.deepStrictEqual(yield* tree(dir), yield* undisturbed);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);
});
