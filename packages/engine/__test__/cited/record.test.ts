import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect } from "effect";
import { MAX_CITED_FILES } from "../../src/cited/files.js";
import { notRecordedText } from "../../src/cited/record.js";
import { Derivation } from "../../src/provenance/Derivation.js";
import { runVerifyBatch, runVerifyIds } from "../../src/verify/run.js";
import type { Privacy } from "../utils/cited.js";
import {
	CitedPlatform,
	LIMIT,
	VERIFIED_AT,
	citedTree,
	citing,
	ownOf,
	readAt,
	recordedAt,
	verifyLimit,
	writeAt,
	writeTree,
} from "../utils/cited.js";
import { withDir } from "../utils/git.js";

/** A project whose concept cites `values`, at a directory gone when the test ends. */
const withCited = <A, E, R>(
	values: ReadonlyArray<string>,
	body: (dir: string) => Effect.Effect<A, E, R>,
	files: Readonly<Record<string, string>> = {},
	privacy: Privacy = {},
) =>
	withDir("okfit-cited-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, { ...citedTree(citing(values), privacy), ...files });
			return yield* body(dir);
		}),
	).pipe(Effect.provide(CitedPlatform));

const linesOf = (result: {
	readonly notRecorded: Parameters<typeof notRecordedText>[0][] | ReadonlyArray<Parameters<typeof notRecordedText>[0]>;
}) => result.notRecorded.map(notRecordedText);

describe("okfit verify records what each cited file holds", () => {
	it.effect("one digest for each file, by the value as written, a path and a named reference alike", () =>
		withCited(["../src/limit.ts", "api:src/auth.ts", "../src/limit.ts"], (dir) =>
			Effect.gen(function* () {
				const result = yield* verifyLimit(dir);
				assert.deepStrictEqual(result.notRecorded, []);
				assert.deepStrictEqual(yield* recordedAt(dir), {
					"../src/limit.ts": yield* Derivation.digest(LIMIT),
					"api:src/auth.ts": yield* Derivation.digest("export const AUTH = true;\n"),
				});
				const text = yield* readAt(dir, "okf/limit.md");
				assert.match(
					text,
					/\n {4}resources:\n {6}'\.\.\/src\/limit\.ts': '?[0-9a-f]{16}'?\n {6}'api:src\/auth\.ts': /u,
				);
			}),
		),
	);

	it.effect("the whole file under the value with its fragment, and nothing for what is no file", () =>
		withCited(
			[
				"../src/limit.ts#L3",
				"https://example.com/a.ts",
				"src/**/*.ts",
				"../src",
				"api:src",
				"index.md",
				"undeclared:a.ts",
			],
			(dir) =>
				Effect.gen(function* () {
					const result = yield* verifyLimit(dir);
					assert.deepStrictEqual(result.notRecorded, []);
					assert.deepStrictEqual(yield* recordedAt(dir), { "../src/limit.ts#L3": yield* Derivation.digest(LIMIT) });
				}),
		),
	);

	it.effect("a concept that cites no file gets no `resources` key", () =>
		withCited(["https://example.com/a.ts"], (dir) =>
			Effect.gen(function* () {
				yield* verifyLimit(dir);
				assert.notInclude(yield* readAt(dir, "okf/limit.md"), "resources:");
			}),
		),
	);

	it.effect("says which files it did not record and why, in a dry run too", () =>
		withCited(
			["gone:src/a.ts", "../src/none.ts", "api:src/none.ts", "../../elsewhere.ts", "../src/big.ts", "../src/lfs.bin"],
			(dir) =>
				Effect.gen(function* () {
					const expected = [
						"not recorded: gone:src/a.ts (not present here)",
						"not recorded: ../src/none.ts (no such file)",
						"not recorded: api:src/none.ts (no such file)",
						"not recorded: ../../elsewhere.ts (outside the project)",
						"not recorded: ../src/big.ts (larger than 1 MiB)",
						"not recorded: ../src/lfs.bin (a Git LFS pointer, not the file it stands for)",
					];
					assert.deepStrictEqual(linesOf(yield* verifyLimit(dir, { dryRun: true })), expected);
					assert.deepStrictEqual(linesOf(yield* verifyLimit(dir)), expected);
					assert.notInclude(yield* readAt(dir, "okf/limit.md"), "resources:");
				}),
			{
				"src/big.ts": "x".repeat(1024 * 1024 + 1),
				"src/lfs.bin": "version https://git-lfs.github.com/spec/v1\noid sha256:aa\nsize 1\n",
			},
		),
	);

	// `it.live`: under the test clock the limit never fires, and a regression here is a verify that waits for ever.
	it.live("a cited named pipe and a link out of the checkout are told and never read", () =>
		withCited(["../src/pipe", "api:src/hosts"], (dir) =>
			Effect.gen(function* () {
				execFileSync("mkfifo", [join(dir, "src/pipe")]);
				symlinkSync("/etc/hosts", join(dir, "code/api/src/hosts"));
				assert.deepStrictEqual(linesOf(yield* verifyLimit(dir).pipe(Effect.timeout("10 seconds"))), [
					"not recorded: ../src/pipe (not a regular file)",
					"not recorded: api:src/hosts (no such file)",
				]);
			}),
		),
	);

	it.effect("records the first files up to the limit and says so of each one past it", () => {
		const names = Array.from({ length: MAX_CITED_FILES + 2 }, (_, index) => `n${index}.ts`);
		return withCited(
			names.map((name) => `../src/${name}`),
			(dir) =>
				Effect.gen(function* () {
					const result = yield* verifyLimit(dir);
					assert.strictEqual(Object.keys((yield* recordedAt(dir)) ?? {}).length, MAX_CITED_FILES);
					assert.deepStrictEqual(linesOf(result), [
						"not recorded: ../src/n64.ts (past the first 64 files the concept cites)",
						"not recorded: ../src/n65.ts (past the first 64 files the concept cites)",
					]);
				}),
			Object.fromEntries(names.map((name) => [`src/${name}`, name])),
		);
	});

	it.effect("every value is one key a reader gets back, whatever is in it", () => {
		const values = ["../src/it's.ts", "../src/a:b.ts", "../src/tab\there.ts", "../src/é.ts"];
		return withCited(
			[...values.filter((value) => !/\s/u.test(value)), "api:tab\there.ts", "api:sp ace.ts"],
			(dir) =>
				Effect.gen(function* () {
					yield* verifyLimit(dir);
					assert.deepStrictEqual(
						Object.keys((yield* recordedAt(dir)) ?? {}).toSorted(),
						["../src/it's.ts", "../src/a:b.ts", "../src/é.ts", "api:tab\there.ts", "api:sp ace.ts"].toSorted(),
					);
				}),
			{
				"src/it's.ts": "1",
				"src/a:b.ts": "2",
				"src/é.ts": "3",
				"code/api/tab\there.ts": "4",
				"code/api/sp ace.ts": "5",
			},
		);
	});

	it.effect("a second verification writes its own map: an old digest is never carried over", () =>
		withCited(["../src/limit.ts", "api:src/auth.ts"], (dir) =>
			Effect.gen(function* () {
				yield* verifyLimit(dir);
				yield* writeAt(dir, "src/limit.ts", "export const LIMIT = 10;\n");
				yield* Effect.promise(() =>
					import("node:fs/promises").then(({ rm }) => rm(join(dir, "code"), { recursive: true })),
				);
				const again = yield* verifyLimit(dir, { at: DateTime.makeUnsafe("2026-10-11T18:00:00Z") });
				assert.deepStrictEqual(linesOf(again), ["not recorded: api:src/auth.ts (not present here)"]);
				assert.deepStrictEqual(yield* recordedAt(dir), {
					"../src/limit.ts": yield* Derivation.digest("export const LIMIT = 10;\n"),
				});
			}),
		),
	);

	it.effect("the id list and the batch record as the single id does", () =>
		withCited(["../src/limit.ts", "gone:a.ts"], (dir) =>
			Effect.gen(function* () {
				const { entry } = yield* ownOf(dir);
				const options = {
					bundleRoot: entry.root,
					projectRoot: entry.projectRoot,
					config: entry.config,
					entry,
					at: VERIFIED_AT,
					dryRun: false,
				};
				const digest = { "../src/limit.ts": yield* Derivation.digest(LIMIT) };
				const line = ["not recorded: gone:a.ts (not present here)"];
				const batch = yield* runVerifyBatch({ ...options, types: [] });
				assert.deepStrictEqual(batch.verified.flatMap(linesOf), line);
				assert.deepStrictEqual(yield* recordedAt(dir), digest);
				yield* writeAt(dir, "okf/limit.md", citing(["../src/limit.ts", "gone:a.ts"]));
				const ids = yield* runVerifyIds({ ...options, ids: ["limit"], refreshStaleAfter: true });
				assert.deepStrictEqual(ids.verified.flatMap(linesOf), line);
				assert.deepStrictEqual(yield* recordedAt(dir), digest);
			}),
		),
	);

	it.effect("`--all` leaves out a concept whose only change is in the code it cites", () =>
		withCited(["../src/limit.ts"], (dir) =>
			Effect.gen(function* () {
				yield* verifyLimit(dir);
				const before = yield* readAt(dir, "okf/limit.md");
				yield* writeAt(dir, "src/limit.ts", "export const LIMIT = 10;\n");
				const { entry } = yield* ownOf(dir);
				const batch = yield* runVerifyBatch({
					bundleRoot: entry.root,
					projectRoot: entry.projectRoot,
					config: entry.config,
					entry,
					at: DateTime.makeUnsafe("2026-10-11T18:00:00Z"),
					dryRun: false,
					types: [],
				});
				assert.deepStrictEqual(batch.verified, []);
				assert.deepStrictEqual(
					batch.skipped.map(({ id, reason }) => [id, reason]),
					[["limit", "already-verified"]],
				);
				assert.strictEqual(yield* readAt(dir, "okf/limit.md"), before);
			}),
		),
	);
});

describe("a private checkout", () => {
	const VALUES = ["api:src/auth.ts", "../code/api/src/auth.ts", "../src/linked.ts", "../src/limit.ts"];
	const link = (dir: string) =>
		Effect.sync(() => {
			mkdirSync(join(dir, "src"), { recursive: true });
			symlinkSync(join(dir, "code/api/src/auth.ts"), join(dir, "src/linked.ts"));
		});

	it.effect("gives no digest to a public bundle, by name, by path or through a link", () =>
		withCited(
			VALUES,
			(dir) =>
				Effect.gen(function* () {
					yield* link(dir);
					assert.deepStrictEqual(linesOf(yield* verifyLimit(dir)), [
						"not recorded: api:src/auth.ts (in a private checkout)",
						"not recorded: ../code/api/src/auth.ts (in a private checkout)",
						"not recorded: ../src/linked.ts (in a private checkout)",
					]);
					assert.deepStrictEqual(Object.keys((yield* recordedAt(dir)) ?? {}), ["../src/limit.ts"]);
				}),
			{},
			{ api: true },
		),
	);

	it.effect("gives one to a bundle that is private too, and to any bundle when it is not private", () =>
		Effect.gen(function* () {
			for (const privacy of [{}, { api: true, own: true }]) {
				yield* withCited(
					VALUES,
					(dir) =>
						Effect.gen(function* () {
							yield* link(dir);
							assert.deepStrictEqual(linesOf(yield* verifyLimit(dir)), []);
							assert.deepStrictEqual(Object.keys((yield* recordedAt(dir)) ?? {}).toSorted(), VALUES.toSorted());
						}),
					{},
					privacy,
				);
			}
		}),
	);
});
