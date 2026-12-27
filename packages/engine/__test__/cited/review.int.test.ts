import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { DateTime, Effect, Layer } from "effect";
import type { CitedReview } from "../../src/cited/review.js";
import { citedReview } from "../../src/cited/review.js";
import { repositoryTrustFor } from "../../src/config/repositoryTrust.js";
import { loadPickerCandidates, loadPreviews, runVerify, runVerifyIds } from "../../src/verify/run.js";
import { citedTree, citing, ownOf, readAt, writeAt, writeTree } from "../utils/cited.js";
import { commit, git, initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";

const layer = Git.layer.pipe(Layer.provideMerge(TestPlatform));

const AT = DateTime.makeUnsafe("2026-10-10T18:00:00Z");
const LATER = DateTime.makeUnsafe("2026-11-01T00:00:00Z");

/** A repository with the project of {@link citedTree}, whose concept cites `values`. */
const withRepo = <A, E, R>(
	values: ReadonlyArray<string>,
	body: (dir: string) => Effect.Effect<A, E, R>,
	config: (text: string) => string = (text) => text,
) =>
	withDir("okfit-review-", (dir) =>
		Effect.gen(function* () {
			const tree = citedTree(citing(values));
			yield* writeTree(dir, { ...tree, "okfit.toml": config(tree["okfit.toml"] as string) });
			initRepo(dir);
			return yield* body(dir);
		}),
	).pipe(Effect.provide(layer));

const verifyAt = (dir: string, at: DateTime.Utc, shownCited?: ReadonlyMap<string, string>) =>
	Effect.gen(function* () {
		const { entry } = yield* ownOf(dir);
		return yield* runVerify({
			id: "limit",
			bundleRoot: entry.root,
			projectRoot: entry.projectRoot,
			config: entry.config,
			entry,
			at,
			dryRun: false,
			...(shownCited === undefined ? {} : { shownCited }),
		});
	});

const reviewOf = (dir: string): Effect.Effect<CitedReview, unknown, Layer.Success<typeof layer>> =>
	Effect.gen(function* () {
		const { entry, bundle } = yield* ownOf(dir);
		const concept = [...bundle.concepts.values()].find(({ id }) => id === "limit");
		if (concept === undefined) return yield* Effect.die(new Error("no concept limit"));
		return yield* (yield* citedReview(entry, bundle))(concept).pipe(repositoryTrustFor(entry));
	});

describe("citedReview", () => {
	it.live("finds the version that was verified by its digest, in a commit dated after the verification", () =>
		withRepo(["../src/limit.ts", "../src/other.ts"], (dir) =>
			Effect.gen(function* () {
				commit(dir, "old", "2026-10-01T00:00:00Z");
				yield* writeAt(dir, "src/limit.ts", "export const LIMIT = 6;\n");
				yield* verifyAt(dir, AT);
				// A squash merge: what was verified is committed only later.
				commit(dir, "squashed", "2026-10-12T00:00:00Z");
				yield* writeAt(dir, "src/limit.ts", "export const LIMIT = 7;\n");
				commit(dir, "later", "2026-10-20T00:00:00Z");
				const { changes, digests } = yield* reviewOf(dir);
				assert.deepStrictEqual(
					changes.map(({ value }) => value),
					["../src/limit.ts"],
				);
				const change = changes[0]?.change;
				assert.strictEqual(change?._tag, "diff");
				if (change?._tag !== "diff") return;
				assert.isUndefined(change.approximate);
				assert.include(change.patch, "-export const LIMIT = 6;");
				assert.include(change.patch, "+export const LIMIT = 7;");
				assert.notInclude(change.patch, "LIMIT = 5");
				assert.deepStrictEqual([...digests.keys()], ["../src/limit.ts", "../src/other.ts"]);
			}),
		),
	);

	it.live("a version that was never committed is compared with the last commit before, and says so", () =>
		withRepo(["../src/limit.ts"], (dir) =>
			Effect.gen(function* () {
				commit(dir, "old", "2026-10-01T00:00:00Z");
				yield* writeAt(dir, "src/limit.ts", "export const LIMIT = 6;\n");
				yield* verifyAt(dir, AT);
				yield* writeAt(dir, "src/limit.ts", "export const LIMIT = 7;\n");
				commit(dir, "later", "2026-10-20T00:00:00Z");
				const change = (yield* reviewOf(dir)).changes[0]?.change;
				assert.strictEqual(change?._tag, "diff");
				if (change?._tag !== "diff") return;
				assert.isTrue(change.approximate);
				assert.include(change.patch, "-export const LIMIT = 5;");
				assert.include(change.patch, "+export const LIMIT = 7;");
			}),
		),
	);

	it.live("a file with no history says why there is no patch", () =>
		withRepo(["../src/limit.ts"], (dir) =>
			Effect.gen(function* () {
				yield* verifyAt(dir, AT);
				yield* writeAt(dir, "src/limit.ts", "export const LIMIT = 7;\n");
				assert.deepStrictEqual((yield* reviewOf(dir)).changes, [
					{ value: "../src/limit.ts", change: { _tag: "no-baseline", reason: "no-commit-before" } },
				]);
			}),
		),
	);

	it.live("nothing changed, or nothing recorded, gives no change", () =>
		withRepo(["../src/limit.ts"], (dir) =>
			Effect.gen(function* () {
				commit(dir, "old", "2026-10-01T00:00:00Z");
				assert.deepStrictEqual((yield* reviewOf(dir)).changes, []);
				yield* verifyAt(dir, AT);
				assert.deepStrictEqual((yield* reviewOf(dir)).changes, []);
			}),
		),
	);

	// An ordinary config key outside the kit's strict list: read in a repository the user keeps, refused in one okfit manages.
	for (const [kind, tag] of [
		["path", "diff"],
		["clone", "no-baseline"],
	] as const) {
		it.live(`a file in a checkout of kind ${kind} is read under that checkout's own trust`, () =>
			withRepo(
				["api:src/auth.ts"],
				(dir) =>
					Effect.gen(function* () {
						const api = join(dir, "code/api");
						initRepo(api);
						git(api, ["remote", "add", "origin", "https://github.com/o/api.git"]);
						git(api, ["config", "commit.template", ".gitmessage"]);
						commit(api, "old", "2026-10-01T00:00:00Z");
						yield* verifyAt(dir, AT);
						yield* writeAt(dir, "code/api/src/auth.ts", "export const AUTH = false;\n");
						const { changes } = yield* reviewOf(dir);
						assert.deepStrictEqual(
							changes.map(({ value, change }) => [value, change._tag]),
							[["api:src/auth.ts", tag]],
						);
					}),
				(text) => text.replace('path = "code/api"\n', `path = "code/api"\nkind = "${kind}"\n`),
			),
		);
	}
});

describe("a verification after a review", () => {
	const changedAfterReview = (dir: string) =>
		Effect.gen(function* () {
			commit(dir, "old", "2026-10-01T00:00:00Z");
			yield* verifyAt(dir, AT);
			yield* writeAt(dir, "src/limit.ts", "export const LIMIT = 7;\n");
			const { digests } = yield* reviewOf(dir);
			return digests;
		});

	it.live("is refused when a cited file changed since it was shown, and made when none did", () =>
		withRepo(["../src/limit.ts"], (dir) =>
			Effect.gen(function* () {
				const shown = yield* changedAfterReview(dir);
				const before = yield* readAt(dir, "okf/limit.md");
				yield* writeAt(dir, "src/limit.ts", "export const LIMIT = 8;\n");
				const error = yield* Effect.flip(verifyAt(dir, LATER, shown));
				assert.strictEqual((error as { readonly reason?: unknown }).reason, "changed-since-shown");
				assert.include(String((error as Error).message), "code it cites");
				assert.strictEqual(yield* readAt(dir, "okf/limit.md"), before);
				yield* writeAt(dir, "src/limit.ts", "export const LIMIT = 7;\n");
				yield* verifyAt(dir, LATER, shown);
				assert.deepStrictEqual((yield* reviewOf(dir)).changes, []);
			}),
		),
	);

	it.live("is skipped in a picked list, and the picker's previews carry what was shown", () =>
		withRepo(["../src/limit.ts"], (dir) =>
			Effect.gen(function* () {
				yield* changedAfterReview(dir);
				const { entry } = yield* ownOf(dir);
				const base = { entry, bundleRoot: entry.root, projectRoot: entry.projectRoot, config: entry.config };
				const { candidates } = yield* loadPickerCandidates({ ...base, now: LATER });
				const preview = (yield* loadPreviews(candidates, entry).pipe(repositoryTrustFor(entry))).get("limit");
				assert.isUndefined(preview?.own);
				assert.deepStrictEqual(
					preview?.cited.changes.map(({ change }) => change._tag),
					["diff"],
				);
				yield* writeAt(dir, "src/limit.ts", "export const LIMIT = 8;\n");
				const result = yield* runVerifyIds({
					...base,
					at: LATER,
					dryRun: false,
					ids: ["limit"],
					shownCited: new Map([["limit", preview?.cited.digests ?? new Map()]]),
				});
				assert.deepStrictEqual(result.skipped, [{ id: "limit", reason: "changed-since-shown" }]);
				assert.deepStrictEqual(result.verified, []);
			}),
		),
	);
});
