import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Exit, Option } from "effect";
import { CHAINED_TREE, REFERENCING_TREE } from "../fixtures/folders.js";
import { SET_TREE } from "../fixtures/folderValidate.js";
import { recordingPlatform, unopenable } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import { failureOf, referenceRun } from "../utils/parity.js";
import { writeTree } from "../utils/set.js";

const NOW = "2026-10-01T00:00:00Z";
/** `runSet` over the project at `dir`, as `okfit lint --skip-provenance [--bundle <name>]` calls it. */
const lintRun = (dir: string, bundle?: string) =>
	referenceRun(dir, { now: NOW, skipProvenance: true, ...(bundle === undefined ? {} : { bundle }) });

describe("what runSet reads", () => {
	it.effect("each document of a needed bundle is opened once, and no other bundle is read", () => {
		const calls: Array<string> = [];
		const documents = (dir: string) =>
			calls
				.filter((call) => call.startsWith("open ") && call.endsWith(".md"))
				.map((call) => call.slice(`open ${dir}/`.length))
				.sort();
		return withDir("okfit-runset-reads-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				calls.length = 0;
				yield* lintRun(dir);
				const aaAndBb = ["cc/aa/idea.md", "cc/aa/index.md", "cc/bb/ideas/x.md", "cc/bb/index.md"];
				assert.deepStrictEqual(documents(dir), [...aaAndBb, "okf/idea.md", "okf/index.md"]);
				// `aa` references `bb`: both once, `okf` never.
				calls.length = 0;
				yield* lintRun(dir, "aa");
				assert.deepStrictEqual(documents(dir), aaAndBb);
			}),
		).pipe(Effect.provide(recordingPlatform(calls)));
	});

	it.effect("only a selected or referenced bundle that cannot be read fails the run", () => {
		const blocked = new Set<string>();
		return withDir("okfit-runset-reads-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, REFERENCING_TREE);
				blocked.add(join(dir, "cc/cl/index.md"));
				for (const name of ["aa", "bb"]) {
					const { result } = yield* lintRun(dir, name);
					assert.deepStrictEqual(
						result.runs.map((run) => [run.entry.name, Option.isSome(run.result)]),
						[[name, true]],
					);
				}
				// Control: selected with the rest, `cl` fails it.
				assert.isTrue(Exit.isFailure(yield* Effect.exit(lintRun(dir))));

				blocked.clear();
				blocked.add(join(dir, "cc/aa/index.md"));
				const referencing = yield* Effect.exit(lintRun(dir, "bb"));
				if (Exit.isSuccess(referencing)) return assert.fail("the run did not fail with the bundle it references");
				const failure = failureOf(Option.getOrThrow(Cause.findErrorOption(referencing.cause)));
				assert.strictEqual(failure.tag, "BundleReadError");
				assert.include(String(failure.message), 'cc/aa" could not be read');
			}),
		).pipe(Effect.provide(unopenable(blocked)));
	});

	it.effect("a reference of a referenced bundle is not followed", () => {
		const blocked = new Set<string>();
		return withDir("okfit-runset-reads-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, CHAINED_TREE);
				blocked.add(join(dir, "cc/cl/index.md"));
				assert.isTrue(Exit.isSuccess(yield* Effect.exit(lintRun(dir, "aa"))));
				assert.isTrue(Exit.isFailure(yield* Effect.exit(lintRun(dir, "bb"))));
			}),
		).pipe(Effect.provide(unopenable(blocked)));
	});
});
