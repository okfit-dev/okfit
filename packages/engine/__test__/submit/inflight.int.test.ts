/**
 * @module-tag int
 */

import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { InFlightRecord } from "../../src/submit/index.js";
import { withDir } from "../utils/git.js";

const entry = {
	topic: "fix-a",
	branch: "okf/fix-a",
	pr: Option.some(7),
	localCommit: "a".repeat(40),
	paths: ["kb/a.md"],
	submittedAt: "2026-12-01T00:00:00Z",
	pushedCommit: Option.none<string>(),
	state: "open" as const,
	reason: Option.none<string>(),
	conflictPaths: [] as ReadonlyArray<string>,
	repairs: 0,
	requeues: 0,
	rejections: 0,
	attemptedCommit: Option.none<string>(),
};

const v1 = {
	topic: "fix-a",
	branch: "okf/fix-a",
	pr: 7,
	localCommit: "a".repeat(40),
	paths: ["kb/a.md"],
	submittedAt: "2026-12-01T00:00:00Z",
};

const full = {
	...entry,
	pushedCommit: Option.some("def456"),
	attemptedCommit: Option.some("fed987"),
	state: "needs-resolution" as const,
	reason: Option.some("a person pushed a fix"),
	conflictPaths: ["kb/a.md"],
	repairs: 2,
	requeues: 1,
};

const run = <A, E>(body: (record: typeof InFlightRecord.Service) => Effect.Effect<A, E, never>) =>
	Effect.gen(function* () {
		const record = yield* InFlightRecord;
		return yield* body(record);
	}).pipe(Effect.provide(InFlightRecord.layer), Effect.provide(NodeServices.layer));

describe("InFlightRecord", () => {
	it.effect("reads a missing file as empty", () =>
		withDir("okfit-inflight-", (dir) =>
			run((r) => r.read(dir)).pipe(
				Effect.map((es) => assert.deepStrictEqual(es, { entries: [], conflicted: [], retired: [], built: [] })),
			),
		),
	);

	it.effect("round-trips every version 2 field and writes the versioned file", () =>
		withDir("okfit-inflight-", (dir) =>
			run((r) =>
				Effect.gen(function* () {
					const file = {
						entries: [full, { ...entry, topic: "b", pr: Option.none<number>() }],
						conflicted: [{ path: "kb/c.md", baseline: 2 }],
						retired: [{ topic: "fix-a", commit: "c".repeat(40) }],
						built: ["d".repeat(40)],
					};
					yield* r.write(dir, file);
					assert.deepStrictEqual(yield* r.read(dir), file);
					const raw = yield* Effect.promise(() => readFile(join(dir, "okfit-submit.json"), "utf8"));
					assert.strictEqual((JSON.parse(raw) as { version: number }).version, 2);
				}),
			),
		),
	);

	it.effect("reads a version 1 file with the settle fields at their defaults, and writes it back as version 2", () =>
		withDir("okfit-inflight-", (dir) =>
			Effect.gen(function* () {
				yield* Effect.promise(() =>
					writeFile(join(dir, "okfit-submit.json"), JSON.stringify({ version: 1, entries: [v1] })),
				);
				yield* run((r) =>
					Effect.gen(function* () {
						const back = yield* r.read(dir);
						assert.deepStrictEqual(back, { entries: [entry], conflicted: [], retired: [], built: [] });
						yield* r.write(dir, back);
					}),
				);
				const raw = yield* Effect.promise(() => readFile(join(dir, "okfit-submit.json"), "utf8"));
				assert.strictEqual((JSON.parse(raw) as { version: number }).version, 2);
			}),
		),
	);

	it.effect("a file of another version fails naming the version", () =>
		withDir("okfit-inflight-", (dir) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => writeFile(join(dir, "okfit-submit.json"), '{"version":3,"entries":[]}'));
				const error = yield* run((r) => r.read(dir)).pipe(Effect.flip);
				assert.strictEqual(error._tag, "InFlightRecordError");
				assert.include(error.message, "this okfit reads version 2");
			}),
		),
	);

	it.effect("a malformed file fails typed and never decodes partially", () =>
		withDir("okfit-inflight-", (dir) =>
			Effect.gen(function* () {
				for (const text of [
					"not json",
					'{"version":1,"entries":[{"topic":"x"}]}',
					'{"version":2,"entries":[{"topic":"x"}]}',
					'{"version":1}',
					"[]",
				]) {
					yield* Effect.promise(() => writeFile(join(dir, "okfit-submit.json"), text));
					const error = yield* run((r) => r.read(dir)).pipe(Effect.flip);
					assert.strictEqual(error._tag, "InFlightRecordError");
				}
			}),
		),
	);

	it.effect("a local commit that is neither empty nor an object id fails the decode, as malformed", () =>
		withDir("okfit-inflight-", (dir) =>
			Effect.gen(function* () {
				for (const localCommit of ["--output=/tmp/x", "refs/heads/main", "HEAD~1", "abc123", "A".repeat(40)]) {
					for (const version of [1, 2]) {
						const raw =
							version === 1
								? { ...v1, localCommit }
								: {
										...v1,
										localCommit,
										pushedCommit: null,
										state: "open",
										reason: null,
										conflictPaths: [],
										repairs: 0,
										requeues: 0,
										rejections: 0,
									};
						yield* Effect.promise(() =>
							writeFile(join(dir, "okfit-submit.json"), JSON.stringify({ version, entries: [raw], conflicted: [] })),
						);
						const error = yield* run((r) => r.read(dir)).pipe(Effect.flip);
						assert.strictEqual(error._tag, "InFlightRecordError", `${version} ${localCommit}`);
						assert.include(error.message, "malformed");
						// What to do, in okfit's own words, with no absolute path.
						assert.include(error.message, "okfit-submit.json in the checkout's git directory");
						assert.notInclude(error.message, dir);
					}
				}
				// Control: the same record with an object id, and with an empty one, decodes.
				for (const localCommit of ["", "b".repeat(40), "c".repeat(64)]) {
					yield* Effect.promise(() =>
						writeFile(
							join(dir, "okfit-submit.json"),
							JSON.stringify({ version: 1, entries: [{ ...v1, localCommit }] }),
						),
					);
					const back = yield* run((r) => r.read(dir));
					assert.strictEqual(back.entries[0]?.localCommit, localCommit);
				}
			}),
		),
	);

	it.effect("two entries with the same topic fail the decode, as malformed", () =>
		withDir("okfit-inflight-", (dir) =>
			Effect.gen(function* () {
				const twice = { version: 1, entries: [v1, { ...v1, branch: "okf/fix-a-2", pr: 8 }] };
				yield* Effect.promise(() => writeFile(join(dir, "okfit-submit.json"), JSON.stringify(twice)));
				const error = yield* run((r) => r.read(dir)).pipe(Effect.flip);
				assert.strictEqual(error._tag, "InFlightRecordError");
				assert.include(error.message, "malformed");
				// Control: distinct topics decode.
				const distinct = { version: 1, entries: [v1, { ...v1, topic: "fix-b", branch: "okf/fix-b", pr: 8 }] };
				yield* Effect.promise(() => writeFile(join(dir, "okfit-submit.json"), JSON.stringify(distinct)));
				assert.strictEqual((yield* run((r) => r.read(dir))).entries.length, 2);
			}),
		),
	);

	it.effect("never follows a link at the file, to read or to write", () =>
		withDir("okfit-inflight-", (dir) =>
			Effect.gen(function* () {
				const outside = join(dir, "outside");
				yield* Effect.promise(async () => {
					await mkdir(join(dir, "git"));
					await writeFile(outside, '{"version":1,"entries":[]}');
					await symlink(outside, join(dir, "git", "okfit-submit.json"));
				});
				const gitDir = join(dir, "git");
				const readError = yield* run((r) => r.read(gitDir)).pipe(Effect.flip);
				assert.strictEqual(readError._tag, "InFlightRecordError");
				const writeError = yield* run((r) =>
					r.write(gitDir, { entries: [entry], conflicted: [], retired: [], built: [] }),
				).pipe(Effect.flip);
				assert.strictEqual(writeError._tag, "InFlightRecordError");
				const after = yield* Effect.promise(() => readFile(outside, "utf8"));
				assert.strictEqual(after, '{"version":1,"entries":[]}');
			}),
		),
	);

	it.effect("a hostile record's counts are refused: negative, fractional, huge, or a string", () =>
		withDir("okfit-inflight-", (dir) =>
			Effect.gen(function* () {
				const encoded = {
					...v1,
					pushedCommit: null,
					state: "open",
					reason: null,
					conflictPaths: [],
					repairs: 0,
					requeues: 0,
					rejections: 0,
				};
				for (const hostile of [-1, 1.5, 1e308, "9".repeat(400), "3"]) {
					for (const key of ["repairs", "requeues", "rejections"]) {
						yield* Effect.promise(() =>
							writeFile(
								join(dir, "okfit-submit.json"),
								JSON.stringify({ version: 2, entries: [{ ...encoded, [key]: hostile }], conflicted: [] }),
							),
						);
						const error = yield* run((r) => r.read(dir)).pipe(Effect.flip);
						assert.strictEqual(error._tag, "InFlightRecordError");
					}
				}
			}),
		),
	);
	it.effect("a conflicted list written before baselines (plain paths) reads each path with baseline 0", () =>
		withDir("okfit-inflight-", (dir) =>
			Effect.gen(function* () {
				const encoded = {
					...v1,
					pushedCommit: null,
					state: "open",
					reason: null,
					conflictPaths: [],
					repairs: 0,
					requeues: 0,
				};
				yield* Effect.promise(() =>
					writeFile(
						join(dir, "okfit-submit.json"),
						JSON.stringify({ version: 2, entries: [encoded], conflicted: ["kb/a.md", "kb/b.md"] }),
					),
				);
				const back = yield* run((r) => r.read(dir));
				assert.deepStrictEqual(back.conflicted, [
					{ path: "kb/a.md", baseline: 0 },
					{ path: "kb/b.md", baseline: 0 },
				]);
			}),
		),
	);

	it.effect("a hostile conflicted entry is refused: a negative, fractional or string baseline, a non-string path", () =>
		withDir("okfit-inflight-", (dir) =>
			Effect.gen(function* () {
				for (const hostile of [
					{ path: "kb/a.md", baseline: -1 },
					{ path: "kb/a.md", baseline: 1.5 },
					{ path: "kb/a.md", baseline: "2" },
					{ path: 7, baseline: 0 },
					{ baseline: 0 },
					7,
				]) {
					yield* Effect.promise(() =>
						writeFile(
							join(dir, "okfit-submit.json"),
							JSON.stringify({ version: 2, entries: [], conflicted: [hostile] }),
						),
					);
					const error = yield* run((r) => r.read(dir)).pipe(Effect.flip);
					assert.strictEqual(error._tag, "InFlightRecordError", JSON.stringify(hostile));
				}
			}),
		),
	);
	it.effect("a hostile retired item is refused: a commit that is not a full object id, a missing topic", () =>
		withDir("okfit-inflight-", (dir) =>
			Effect.gen(function* () {
				for (const hostile of [
					{ topic: "fix-a", commit: "HEAD~1" },
					{ topic: "fix-a", commit: "--output=/tmp/x" },
					{ topic: "fix-a", commit: "a".repeat(39) },
					{ commit: "a".repeat(40) },
					"a".repeat(40),
				]) {
					yield* Effect.promise(() =>
						writeFile(
							join(dir, "okfit-submit.json"),
							JSON.stringify({ version: 2, entries: [], conflicted: [], retired: [hostile] }),
						),
					);
					const error = yield* run((r) => r.read(dir)).pipe(Effect.flip);
					assert.strictEqual(error._tag, "InFlightRecordError", JSON.stringify(hostile));
				}
			}),
		),
	);
	it.effect("the edits a move set aside read back; a hostile one is refused", () =>
		withDir("okfit-inflight-", (dir) =>
			Effect.gen(function* () {
				const commit = "b".repeat(40);
				const file = { entries: [], conflicted: [], retired: [], built: [], carried: { commit, switched: true } };
				yield* run((r) => r.write(dir, file));
				assert.deepStrictEqual(yield* run((r) => r.read(dir)), file);
				for (const carried of [null, "x", { commit }, { commit: "HEAD", switched: true }, { commit, switched: 1 }]) {
					yield* Effect.promise(() =>
						writeFile(join(dir, "okfit-submit.json"), JSON.stringify({ version: 2, entries: [], carried })),
					);
					const error = yield* Effect.flip(run((r) => r.read(dir)));
					assert.strictEqual(error._tag, "InFlightRecordError", JSON.stringify(carried));
				}
			}),
		),
	);

	it.effect("a hostile built item is refused: anything but a full object id; a list of them reads back", () =>
		withDir("okfit-inflight-", (dir) =>
			Effect.gen(function* () {
				const write = (built: unknown) =>
					Effect.promise(() =>
						writeFile(join(dir, "okfit-submit.json"), JSON.stringify({ version: 2, entries: [], built })),
					);
				// Control first: a full object id reads.
				yield* write(["b".repeat(40)]);
				assert.deepStrictEqual((yield* run((r) => r.read(dir))).built, ["b".repeat(40)]);
				for (const hostile of [
					["HEAD~1"],
					["--output=/tmp/x"],
					["a".repeat(39)],
					[{ commit: "a".repeat(40) }],
					"a".repeat(40),
				]) {
					yield* write(hostile);
					const error = yield* run((r) => r.read(dir)).pipe(Effect.flip);
					assert.strictEqual(error._tag, "InFlightRecordError", JSON.stringify(hostile));
				}
			}),
		),
	);
});
