import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { Effect, FileSystem, Layer, Runtime, Schema } from "effect";
import type { BundleEntry, BundleSet } from "../../src/config/set.js";
import { Derivation } from "../../src/provenance/Derivation.js";
import { PublicationEnvelope } from "../../src/render/sync.js";
import { PublicationNotFoundError, stampPublication } from "../../src/sync/publication.js";
import { seedPlatform } from "../utils/bundle.js";
import { entryOf, setOf } from "../utils/entry.js";
import { unopenable } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { recordingPlatform, rootOf } from "../utils/references.js";
import { touching, writeTree } from "../utils/set.js";

const X = "---\ntype: Module\ntitle: X\n---\n\n# X\n";
const A = "---\ntype: Module\ntitle: A\n---\n\n# A\n";
/** A Publication whose `x-okfit-renders` lines are `renders`, each entry's own lines joined by a line feed. */
const pub = (...renders: ReadonlyArray<string>): string =>
	`---\ntype: Publication\nresource: page.md\nx-okfit-surface: surfaces/s\nx-okfit-renders:\n${renders.join("\n")}\n---\n\nNotes.\n`;
const OWN_SOURCE = "  - path: ../modules/a.md";

/** The bundle `own`, which declares `kit` (present beside it) and `gone` (not mounted), and the set of the two present ones. */
const placed = (dir: string) => {
	const own = entryOf(join(dir, "own"), "read-write", {
		name: "own",
		references: new Map([
			["kit", rootOf("kit", join(dir, "kit"))],
			["gone", rootOf("gone", undefined)],
		]),
	});
	const kit = entryOf(join(dir, "kit"), "read", { name: "kit" });
	return { own, kit, set: setOf([own, kit], "own"), file: join(dir, "own/publications/p.md") };
};
const treeOf = (page: string): Record<string, string> => ({
	"own/modules/a.md": A,
	"own/publications/p.md": page,
	"kit/x.md": X,
	"kit/notes.txt": "plain\n",
});
const scenario = (dir: string, page: string, extra: Record<string, string> = {}) =>
	Effect.as(writeTree(dir, { ...treeOf(page), ...extra }), placed(dir));

const stamp = (at: { own: BundleEntry; set: BundleSet }, over: { dryRun?: boolean } = {}) =>
	stampPublication({
		bundleRoot: at.own.root,
		entry: at.own,
		set: at.set,
		id: "publications/p",
		dryRun: over.dryRun ?? false,
	});
const textOf = (file: string) => Effect.promise(() => readFile(file, "utf8"));
const inDir = <A, E, R>(body: (dir: string) => Effect.Effect<A, E, R>) => withDir("okfit-stamp-set-", body);

/** The refusal of a run that must fail with a `PublicationNotFoundError`. */
const refusalOf = (at: { own: BundleEntry; set: BundleSet }) =>
	Effect.map(Effect.flip(stamp(at)), (error) => {
		assert.instanceOf(error, PublicationNotFoundError);
		return error as PublicationNotFoundError;
	});

describe("stampPublication: sources in other bundles", () => {
	it.effect("stamps a named source beside an own one, is a no-op after, and follows the source's edit", () =>
		inDir((dir) =>
			Effect.gen(function* () {
				const at = yield* scenario(dir, pub("  - path: kit:x.md", OWN_SOURCE));
				const x = yield* Derivation.bodyDigest(X);
				const a = yield* Derivation.bodyDigest(A);
				assert.notStrictEqual(x, a);
				const first = yield* stamp(at);
				assert.deepStrictEqual(first, {
					id: "publications/p",
					written: true,
					digests: [
						{ path: "kit:x.md", body: x },
						{ path: "../modules/a.md", body: a },
					],
				});
				const stamped = yield* textOf(at.file);
				assert.match(stamped, new RegExp(`- path: kit:x\\.md\\n {4}body: "?${x}"?\\n`));
				assert.match(stamped, new RegExp(`- path: \\.\\./modules/a\\.md\\n {4}body: "?${a}"?\\n`));
				assert.strictEqual(yield* textOf(join(dir, "kit/x.md")), X);
				assert.strictEqual(yield* textOf(join(dir, "kit/notes.txt")), "plain\n");

				assert.isFalse((yield* stamp(at)).written);
				assert.strictEqual(yield* textOf(at.file), stamped);

				const edited = `${X}\nMore.\n`;
				yield* Effect.promise(() => writeFile(join(dir, "kit/x.md"), edited));
				const next = yield* Derivation.bodyDigest(edited);
				const third = yield* stamp(at);
				assert.isTrue(third.written);
				assert.deepStrictEqual(third.digests[0], { path: "kit:x.md", body: next });
				assert.include(yield* textOf(at.file), next);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("resolves a leading slash and a fragment to the same concept, keeping the path as written", () =>
		inDir((dir) =>
			Effect.gen(function* () {
				const at = yield* scenario(dir, pub("  - path: kit:/x.md", "  - path: kit:x.md#why"));
				const body = yield* Derivation.bodyDigest(X);
				const result = yield* stamp(at);
				assert.deepStrictEqual(result.digests, [
					{ path: "kit:/x.md", body },
					{ path: "kit:x.md#why", body },
				]);
				const text = yield* textOf(at.file);
				assert.include(text, "- path: kit:/x.md\n");
				assert.include(text, "- path: kit:x.md#why\n");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("reads a source that names the Publication's own bundle by a reference", () =>
		inDir((dir) =>
			Effect.gen(function* () {
				const at = yield* scenario(dir, pub("  - path: self:modules/a.md"));
				const own = { ...at.own, references: new Map([["self", rootOf("self", join(dir, "own"))]]) };
				const result = yield* stamp({ own, set: setOf([own, at.kit], "own") });
				assert.deepStrictEqual(result.digests, [{ path: "self:modules/a.md", body: yield* Derivation.bodyDigest(A) }]);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);
});

describe("stampPublication: a source whose bundle is not mounted", () => {
	it.effect("keeps its entry byte for byte and still stamps the others", () =>
		inDir((dir) =>
			Effect.gen(function* () {
				const kept = "  - path: gone:y.md\n    body: 0123456789abcdef";
				const at = yield* scenario(dir, pub(kept, OWN_SOURCE));
				const a = yield* Derivation.bodyDigest(A);
				const result = yield* stamp(at);
				assert.isTrue(result.written);
				assert.deepStrictEqual(result.digests, [
					{ path: "gone:y.md", body: "0123456789abcdef", state: "not-mounted" },
					{ path: "../modules/a.md", body: a },
				]);
				const text = yield* textOf(at.file);
				assert.include(text, `${kept}\n${OWN_SOURCE}\n`);
				assert.include(text, a);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("keeps a legacy body_sha256 line, and answers its first sixteen characters", () =>
		inDir((dir) =>
			Effect.gen(function* () {
				const legacy = "abcdef0123456789".repeat(4);
				const kept = `  - path: gone:y.md\n    body_sha256: ${legacy}`;
				const at = yield* scenario(dir, pub(kept, OWN_SOURCE));
				const result = yield* stamp(at);
				assert.isTrue(result.written);
				assert.deepStrictEqual(result.digests[0], {
					path: "gone:y.md",
					body: "abcdef0123456789",
					state: "not-mounted",
				});
				assert.include(yield* textOf(at.file), `${kept}\n${OWN_SOURCE}\n`);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("answers one that was never stamped without a body, and writes nothing", () =>
		inDir((dir) =>
			Effect.gen(function* () {
				const page = pub("  - path: gone:y.md");
				const at = yield* scenario(dir, page);
				const result = yield* stamp(at);
				assert.deepStrictEqual(result, {
					id: "publications/p",
					written: false,
					digests: [{ path: "gone:y.md", state: "not-mounted" }],
				});
				assert.strictEqual(yield* textOf(at.file), page);
				assert.deepStrictEqual(Schema.encodeSync(PublicationEnvelope)(result), result);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);
});

describe("stampPublication: a source that cannot be stamped", () => {
	const refused = [
		["other:y.md", "reference-undeclared", "whose name is not declared under [references]; declare it or fix that"],
		["kit:nope.md", "reference-missing", "which does not exist there; fix that"],
		["kit:x", "reference-missing", "which does not exist there; fix that"],
		["kit:notes.txt", "reference-not-a-concept", "which is not a concept of a bundle okfit loads here; fix that"],
	] as const;
	for (const [source, reason, wording] of refused) {
		it.effect(`${source} is ${reason}, and nothing is written`, () =>
			inDir((dir) =>
				Effect.gen(function* () {
					const page = pub(OWN_SOURCE, `  - path: ${source}`);
					const at = yield* scenario(dir, page);
					const error = yield* refusalOf(at);
					assert.strictEqual(error.reason, reason);
					assert.strictEqual(error.id, source);
					assert.strictEqual(error.publication, "publications/p");
					assert.strictEqual(error[Runtime.errorExitCode], 64);
					assert.strictEqual(
						error.message,
						`a x-okfit-renders entry of "publications/p" points at "${source}", ${wording} x-okfit-renders entry`,
					);
					assert.strictEqual(yield* textOf(at.file), page);
				}),
			).pipe(Effect.provide(TestPlatform)),
		);
	}

	it.effect("a named source in a bundle that declares no references is reference-undeclared", () =>
		inDir((dir) =>
			Effect.gen(function* () {
				const at = yield* scenario(dir, pub("  - path: kit:x.md"));
				const own = { ...at.own, references: new Map() };
				const error = yield* refusalOf({ own, set: setOf([own, at.kit], "own") });
				assert.strictEqual(error.reason, "reference-undeclared");
				assert.strictEqual(error.id, "kit:x.md");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("without a set a concept of another bundle is reference-not-a-concept", () =>
		inDir((dir) =>
			Effect.gen(function* () {
				const at = yield* scenario(dir, pub("  - path: kit:x.md"));
				const error = yield* Effect.flip(
					stampPublication({ bundleRoot: at.own.root, entry: at.own, id: "publications/p", dryRun: false }),
				);
				assert.instanceOf(error, PublicationNotFoundError);
				assert.strictEqual((error as PublicationNotFoundError).reason, "reference-not-a-concept");
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	for (const source of ["../../kit/x.md", "https://example.com/x.md", "kit://x.md"]) {
		it.effect(`${source} fails with no reason, as before`, () =>
			inDir((dir) =>
				Effect.gen(function* () {
					const page = pub(`  - path: ${source}`);
					const at = yield* scenario(dir, page);
					const error = yield* refusalOf(at);
					assert.isUndefined(error.reason);
					assert.include(error.message, "which is not a concept in the bundle");
					assert.strictEqual(yield* textOf(at.file), page);
				}),
			).pipe(Effect.provide(TestPlatform)),
		);
	}
});

describe("stampPublication: the bundles it loads", () => {
	it.effect("a bundle that cannot be read fails the run only when a source needs it", () => {
		const blocked = new Set<string>();
		return inDir((dir) =>
			Effect.gen(function* () {
				const index = { "kit/index.md": "# kit\n" };
				const page = pub(OWN_SOURCE, "  - path: kit:x.md");
				const at = yield* scenario(dir, page, index);
				blocked.add(join(dir, "kit/index.md"));
				const error = yield* Effect.flip(stamp(at));
				assert.strictEqual(error._tag, "BundleReadError");
				assert.include(error.message, join(dir, "kit"));
				assert.strictEqual(yield* textOf(at.file), page);

				yield* writeTree(dir, { "own/publications/p.md": pub(OWN_SOURCE) });
				assert.isTrue((yield* stamp(at)).written);
				// Loaded for the not-mounted source's sake, and still not needed by any source.
				yield* writeTree(dir, { "own/publications/p.md": pub(OWN_SOURCE, "  - path: gone:y.md") });
				assert.isTrue((yield* stamp(at)).written);
			}),
		).pipe(Effect.provide(unopenable(blocked)));
	});

	it.effect("a dry run reports the change and writes nothing", () =>
		inDir((dir) =>
			Effect.gen(function* () {
				const page = pub("  - path: kit:x.md");
				const at = yield* scenario(dir, page);
				const result = yield* stamp(at, { dryRun: true });
				assert.isTrue(result.written);
				assert.deepStrictEqual(result.digests, [{ path: "kit:x.md", body: yield* Derivation.bodyDigest(X) }]);
				assert.strictEqual(yield* textOf(at.file), page);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a Publication with own sources only touches nothing of another bundle", () => {
		const calls: Array<string> = [];
		return inDir((dir) =>
			Effect.gen(function* () {
				const at = yield* scenario(dir, pub(OWN_SOURCE));
				assert.isTrue((yield* stamp(at)).written);
				assert.deepStrictEqual(touching(calls, join(dir, "kit")), []);
				// Control: a named source does open it.
				yield* writeTree(dir, { "own/publications/p.md": pub("  - path: kit:x.md") });
				yield* stamp(at);
				assert.isNotEmpty(touching(calls, join(dir, "kit")));
			}),
		).pipe(Effect.provide(recordingPlatform(calls)));
	});

	it.effect("a source saved again while its bundle is read is changed-during-read, never missing", () => {
		const at = placed("/repo");
		const source = "/repo/kit/x.md";
		const page = pub("  - path: kit:x.md#why");
		const swap = MemoryFileSystem.interleave(
			(fs: FileSystem.FileSystem) =>
				Effect.gen(function* () {
					yield* fs.remove(source);
					yield* fs.writeFileString(source, X);
				}),
			{ path: source, at: "after" },
		);
		const seed = Object.fromEntries(Object.entries(treeOf(page)).map(([rel, text]) => [`/repo/${rel}`, text]));
		return Effect.gen(function* () {
			const error = yield* refusalOf(at);
			assert.strictEqual(swap.ran, 1, "the save must have landed during the load");
			assert.strictEqual(error.reason, "changed-during-read");
			assert.strictEqual(error.publication, "publications/p");
			assert.strictEqual(error[Runtime.errorExitCode], 64);
			assert.strictEqual(error.message, '"kit:x.md" changed while it was read; try again');
			assert.strictEqual(yield* (yield* FileSystem.FileSystem).readFileString(at.file), page);
		}).pipe(Effect.provide(Layer.mergeAll(seedPlatform(seed, { open: swap }), NodeCrypto.layerDigest)));
	});
});
