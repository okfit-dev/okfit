import { assert, describe, it } from "@effect/vitest";
import type { GitFactsShape } from "@okfit/core";
import { Effect, Path } from "effect";
import { untrackedFindings } from "../../src/validate/untracked.js";
import { conceptCiting } from "../utils/citing.js";

type Entries = Effect.Success<ReturnType<GitFactsShape["lsFiles"]>>;

/** An index of `paths` that counts how often it is walked from end to end. */
const countedIndex = (paths: ReadonlyArray<string>) => {
	let walks = 0;
	const entries = paths.map((path) => ({ path, stage: 0 })) as unknown as Entries;
	const counted = new Proxy(entries, {
		get: (target, key) => {
			if (key === Symbol.iterator) walks += 1;
			return Reflect.get(target, key, target);
		},
	});
	return { entries: counted, walks: () => walks };
};

const gitOver = (entries: () => Entries) => ({
	repoRoot: () => Effect.succeed("/repo"),
	submoduleStatus: () => Effect.succeed([]),
	lsFiles: () => Effect.sync(entries),
	checkIgnore: () => Effect.succeed([]),
});

const codesOf = (git: ReturnType<typeof gitOver>, cited: string) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const found = yield* untrackedFindings(
			conceptCiting([cited]),
			{ root: "/repo/okf", path },
			{
				git: git as never,
				realPath: (target) => Effect.succeed(target),
				locate: (value) => Effect.succeed({ _tag: "found", real: `/repo/${value}` } as never),
			},
			{ ignored: "error", untracked: "error" },
		);
		return found.map((d) => d.code);
	}).pipe(Effect.provide(Path.layer));

describe("the untracked check over a large index", () => {
	it.effect("walks one answer of git once, however many documents cite a file", () =>
		Effect.gen(function* () {
			const index = countedIndex(["src/a.ts", "src/deep/b.ts"]);
			const git = gitOver(() => index.entries);
			assert.deepStrictEqual(yield* codesOf(git, "src/a.ts"), []);
			assert.deepStrictEqual(yield* codesOf(git, "src/deep"), []);
			assert.deepStrictEqual(yield* codesOf(git, "src/new.ts"), ["resource-untracked"]);
			assert.strictEqual(index.walks(), 1);
		}),
	);

	it.effect("reads a new answer of git afresh", () =>
		Effect.gen(function* () {
			let current = countedIndex(["src/a.ts"]).entries;
			const git = gitOver(() => current);
			assert.deepStrictEqual(yield* codesOf(git, "src/new.ts"), ["resource-untracked"]);
			current = countedIndex(["src/a.ts", "src/new.ts"]).entries;
			assert.deepStrictEqual(yield* codesOf(git, "src/new.ts"), []);
		}),
	);
});
