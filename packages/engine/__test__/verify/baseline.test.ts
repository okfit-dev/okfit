import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { MemoryFileSystem } from "@effected/memfs";
import type { ActorPattern } from "@okfit/core";
import { Bundle, OkfitConfig } from "@okfit/core";
import { Derivation } from "@okfit/profiles";
import { DateTime, Effect, FileSystem, Layer } from "effect";
import { runRevoke, runRevokeIds, runVerify, runVerifyBatch, runVerifyIds } from "../../src/verify/run.js";
import { ROOT, seedPlatform } from "../utils/bundle.js";
import { entryOf } from "../utils/entry.js";
import { identityConfigGet } from "../utils/gitIdentity.js";

/**
 * #605: no verify writer overwrites an edit made since the load. The load opens the file first, the read for the edit is
 * the second `open`, and the look just before the write is the third.
 */

const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, {
	types: { Decision: { require_verified: true } },
	actors: { humans: ["human:ada" as ActorPattern] },
	extensions: {},
});
const A = `${ROOT}/a.md`;
const B = `${ROOT}/b.md`;
const VERIFIED = "verified:\n  - by: human:ada\n    at: 2026-09-01T00:00:00Z\n";
const text = (title: string, extra = "") => `---\ntype: Decision\ntitle: ${title}\n${extra}---\n\n# ${title}\n`;
const EDITED = text("B", "tags: [x]\n");

const base = { bundleRoot: ROOT, entry: entryOf(ROOT, "read-write"), projectRoot: ROOT, config, dryRun: false };
const verify = { ...base, at: DateTime.makeUnsafe("2026-09-16T12:00:00Z") };

const edit = (fs: FileSystem.FileSystem) => fs.writeFileString(B, EDITED);
const remove = (fs: FileSystem.FileSystem) => fs.remove(B);
type Change = typeof edit;

/** Runs `use` over `a` and `b`, with `change` run just before the `nth` open of `b`. */
const racing = <X, E, R>(nth: number, change: Change, use: Effect.Effect<X, E, R>, extra = "") => {
	const swap = MemoryFileSystem.interleave(change, { path: B, nth });
	return Effect.gen(function* () {
		const result = yield* use;
		assert.strictEqual(swap.ran, 1, "the change must have run");
		const fs = yield* FileSystem.FileSystem;
		const b = (yield* fs.exists(B)) ? yield* fs.readFileString(B) : undefined;
		return { result, a: yield* fs.readFileString(A), b };
	}).pipe(Effect.provide(platform(swap, extra)));
};
const platform = (swap: ReturnType<typeof MemoryFileSystem.interleave>, extra: string) =>
	Layer.mergeAll(
		seedPlatform({ [A]: text("A", extra), [B]: text("B", extra) }, { open: swap }),
		Git.layerTest({ configGet: identityConfigGet }),
		NodeCrypto.layerDigest,
	);

const assertChanged = (error: { readonly _tag: string; readonly reason?: unknown }) => {
	assert.strictEqual(error._tag, "VerifyConceptNotFoundError");
	assert.strictEqual(error.reason, "changed-during-read");
};

const moments = [
	["between the load and the read", 2],
	["between the read and the write", 3],
] as const;
const changes = [
	["edited", edit, EDITED],
	["deleted", remove, undefined],
] as const;

for (const [when, nth] of moments) {
	for (const [what, change, left] of changes) {
		describe(`b ${what} ${when}`, () => {
			for (const [name, run] of [
				["a batch", runVerifyBatch({ ...verify, types: [] })],
				["an id list", runVerifyIds({ ...verify, ids: ["a", "b"] })],
			] as const) {
				it.effect(`${name} skips it and verifies the other`, () =>
					Effect.gen(function* () {
						const { result, a, b } = yield* racing(nth, change, run);
						assert.deepStrictEqual(result.skipped, [{ id: "b", reason: "changed-during-read" }]);
						assert.deepStrictEqual(
							result.verified.map((entry) => entry.id),
							["a"],
						);
						assert.include(a, "by: human:ada");
						assert.strictEqual(b, left);
					}),
				);
			}

			it.effect("a single verify is refused", () =>
				Effect.gen(function* () {
					const { result, b } = yield* racing(nth, change, Effect.flip(runVerify({ ...verify, id: "b" })), VERIFIED);
					assertChanged(result);
					assert.strictEqual(b, left);
				}),
			);

			it.effect("a single revoke is refused", () =>
				Effect.gen(function* () {
					const { result, b } = yield* racing(nth, change, Effect.flip(runRevoke({ ...base, id: "b" })), VERIFIED);
					assertChanged(result);
					assert.strictEqual(b, left);
				}),
			);
		});
	}
}

it.effect("a revoke of several skips a file that changed after the plan", () =>
	Effect.gen(function* () {
		const { result, b } = yield* racing(3, edit, runRevokeIds({ ...base, ids: ["a", "b"] }), VERIFIED);
		assert.deepStrictEqual(result.skipped, [{ id: "b", reason: "changed-during-read" }]);
		assert.deepStrictEqual(
			result.revoked.map((entry) => entry.id),
			["a"],
		);
		assert.strictEqual(b, EDITED);
	}),
);

/** The content digest of `a` and `b` as {@link racing} seeds them, by id: what a person was shown. */
const digests = Effect.gen(function* () {
	const bundle = yield* Bundle.load({ root: ROOT });
	const shown = new Map<string, string>();
	for (const [id, concept] of bundle.concepts) {
		shown.set(id, yield* Derivation.contentDigest(concept.frontmatter.raw, concept.document.source));
	}
	return shown;
}).pipe(Effect.provide(Layer.mergeAll(seedPlatform({ [A]: text("A"), [B]: text("B") }), NodeCrypto.layerDigest)));

for (const [when, nth] of moments) {
	for (const [what, change, left] of changes) {
		it.effect(`a single shown concept ${what} ${when} is refused as changed-since-shown`, () =>
			Effect.gen(function* () {
				const shown = (yield* digests).get("b") ?? null;
				assert.isNotNull(shown);
				const { result, b } = yield* racing(nth, change, Effect.flip(runVerify({ ...verify, id: "b", shown })));
				assert.strictEqual(result._tag, "VerifyConceptNotFoundError");
				assert.strictEqual((result as { readonly reason?: unknown }).reason, "changed-since-shown");
				assert.strictEqual(b, left);
			}),
		);
	}

	it.effect(`a shown concept edited ${when} is changed-since-shown, in the order of the ids`, () =>
		Effect.gen(function* () {
			const shown = yield* digests;
			shown.set("gone", "sha256:gone");
			const { result, b } = yield* racing(nth, edit, runVerifyIds({ ...verify, ids: ["b", "gone", "a"], shown }));
			assert.deepStrictEqual(result.skipped, [
				{ id: "b", reason: "changed-since-shown" },
				{ id: "gone", reason: "changed-since-shown" },
			]);
			assert.deepStrictEqual(
				result.verified.map((entry) => entry.id),
				["a"],
			);
			assert.strictEqual(b, EDITED);
		}),
	);
}
