import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Exit, Option } from "effect";
import { makeEngineWith, makeGivenEngine } from "../../src/engine/Engine.js";
import { givenFolder } from "../../src/engine/given.js";
import { SET_TREE } from "../fixtures/folderValidate.js";
import { NO_GIT_CHECKS, enginePlatform, eventOf, givenBundle, inputsAt } from "../utils/engine.js";
import { added, changed, folderAt, foldersPlatform, recordingFolders } from "../utils/folders.js";
import { withDir } from "../utils/git.js";
import { setAt, writeTree } from "../utils/set.js";

const opens = (calls: ReadonlyArray<string>, dir: string) =>
	calls.filter((call) => call.startsWith("open ")).map((call) => call.slice(`open ${dir}/`.length));

/** The reads of an okfit config file; the walk of a bundle only looks at what is there (`lstat`). */
const configReads = (calls: ReadonlyArray<string>) =>
	calls.filter((call) => /\/okfit(\.local)?\.toml$/.test(call) && !call.startsWith("lstat "));

describe("a folder given with its set", () => {
	it.effect("is validated from that set, and no config file is read for it", () => {
		const calls: Array<string> = [];
		return withDir("okfit-given-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				const set = yield* setAt(dir);
				const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
				const aa = join(dir, "cc/aa");
				calls.length = 0;
				const outcome = yield* engine.dispatch(eventOf([added(givenFolder(dir, { set }))], { validate: [aa] }));
				assert.strictEqual(outcome.bundles.get(aa)?._tag, "Validated");
				assert.deepStrictEqual(configReads(calls), []);
				// `aa` declares a reference into `bb`, so the set it was given is what `bb` is loaded from.
				assert.include(opens(calls, dir), "cc/bb/index.md");
				// Control: a folder with no set is resolved from its config files, on an engine that finds them.
				const finding = yield* makeEngineWith({ disabledChecks: NO_GIT_CHECKS });
				yield* finding.dispatch(eventOf([added(folderAt(dir))], { validate: "none" }));
				assert.isAbove(configReads(calls).length, 0);
			}),
		).pipe(Effect.provide(recordingFolders(calls)));
	});

	it.effect("a context given for a bundle is the one it uses, and nothing is loaded for it", () => {
		const calls: Array<string> = [];
		return withDir("okfit-given-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				const set = yield* setAt(dir);
				const aa = join(dir, "cc/aa");
				const context = {
					references: new Map(),
					loaded: new Map(),
					localOnly: new Set<string>(),
					declaredIn: "project" as const,
				};
				for (const tier of ["edit", "full"] as const) {
					const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
					calls.length = 0;
					const folder = givenFolder(dir, { set, contexts: new Map([[aa, context]]) });
					const outcome = yield* engine.dispatch(eventOf([added(folder)], { validate: [aa], tier }));
					assert.strictEqual(outcome.bundles.get(aa)?._tag, "Validated");
					assert.deepStrictEqual(
						opens(calls, dir).filter((file) => file.endsWith(".md") && !file.startsWith("cc/aa/")),
						[],
						tier,
					);
				}
			}),
		).pipe(Effect.provide(recordingFolders(calls)));
	});

	it.effect("a config change does not concern it", () =>
		withDir("okfit-given-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				const set = yield* setAt(dir);
				const engine = yield* makeEngineWith({ disabledChecks: NO_GIT_CHECKS });
				const aa = join(dir, "cc/aa");
				yield* engine.dispatch(eventOf([added(givenFolder(dir, { set }))], { validate: [aa] }));
				const before = yield* engine.configRevision(aa);
				assert.isAbove(before, 0);
				yield* writeTree(dir, { "okfit.toml": "not toml" });
				const outcome = yield* engine.dispatch(eventOf([changed(join(dir, "okfit.toml"))]));
				assert.deepStrictEqual([outcome.bundles.size, outcome.folders.size, outcome.rejected.length], [0, 0, 0]);
				assert.strictEqual(yield* engine.configRevision(aa), before);
				// What it holds is the caller's own set: the queries that tell what a folder resolved to have nothing to add.
				assert.isTrue(Option.isNone(yield* engine.folder(dir)));
				assert.isTrue(Option.isSome(yield* engine.setRun(dir, set.bundles)));
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("an engine that takes only given folders dies on one it would have to resolve", () =>
		Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			const exit = yield* Effect.exit(engine.dispatch(eventOf([added(folderAt("/repo"))])));
			if (Exit.isSuccess(exit)) return assert.fail("the folder was taken");
			assert.include(Cause.pretty(exit.cause), "a folder with no given set needs an engine built by makeEngine");
			// Control: the same engine takes a given one, and goes on after the defect.
			const outcome = yield* engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: "none" }));
			assert.strictEqual(outcome.sequence, 1);
		}).pipe(Effect.provide(enginePlatform({}))),
	);
});
