import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { Effect, Layer, Path } from "effect";
import { MAX_CITED_BYTES, fileDigest } from "../../src/cited/digest.js";
import { OkfitPlatform } from "../../src/platform.js";
import { Derivation } from "../../src/provenance/Derivation.js";

const over = (seed: Readonly<Record<string, string>>) =>
	Layer.mergeAll(MemoryFileSystem.layerWith(seed), Path.layer, NodeCrypto.layerDigest);

const LFS = "version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935\nsize 12345\n";

describe("fileDigest", () => {
	it.effect("is okfit's own digest of the text, and one digit moves it", () =>
		Effect.gen(function* () {
			const one = yield* fileDigest("/p", "/p/limit.ts");
			assert.deepStrictEqual(one, { _tag: "Digest", digest: yield* Derivation.digest("export const LIMIT = 5;\n") });
			assert.notDeepEqual(yield* fileDigest("/p", "/p/other.ts"), one);
		}).pipe(
			Effect.provide(over({ "/p/limit.ts": "export const LIMIT = 5;\n", "/p/other.ts": "export const LIMIT = 6;\n" })),
		),
	);

	it.effect("reads CRLF as LF, and a lone CR as itself", () =>
		Effect.gen(function* () {
			const lf = yield* fileDigest("/p", "/p/lf");
			assert.deepStrictEqual(yield* fileDigest("/p", "/p/crlf"), lf);
			assert.notDeepEqual(yield* fileDigest("/p", "/p/cr"), lf);
			assert.notDeepEqual(yield* fileDigest("/p", "/p/tail"), lf);
		}).pipe(
			Effect.provide(over({ "/p/lf": "a\nb\n", "/p/crlf": "a\r\nb\r\n", "/p/cr": "a\rb\r", "/p/tail": "a\nb\n\r" })),
		),
	);

	it.effect("takes a file of exactly the bound and refuses one byte more", () =>
		Effect.gen(function* () {
			assert.strictEqual((yield* fileDigest("/p", "/p/at"))._tag, "Digest");
			assert.deepStrictEqual(yield* fileDigest("/p", "/p/over"), { _tag: "None", reason: "too-large" });
		}).pipe(Effect.provide(over({ "/p/at": "x".repeat(MAX_CITED_BYTES), "/p/over": "x".repeat(MAX_CITED_BYTES + 1) }))),
	);

	it.effect("refuses a Git LFS pointer, and takes a file that only quotes one", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* fileDigest("/p", "/p/pointer"), { _tag: "None", reason: "lfs-pointer" });
			assert.deepStrictEqual(yield* fileDigest("/p", "/p/pointer-crlf"), { _tag: "None", reason: "lfs-pointer" });
			assert.strictEqual((yield* fileDigest("/p", "/p/quotes"))._tag, "Digest");
		}).pipe(
			Effect.provide(
				over({
					"/p/pointer": LFS,
					"/p/pointer-crlf": LFS.replaceAll("\n", "\r\n"),
					"/p/quotes": `An LFS pointer starts so:\n${LFS}`,
				}),
			),
		),
	);

	it.effect("answers a directory, an absent file and an unreadable one as no digest", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* fileDigest("/p", "/p/dir"), { _tag: "None", reason: "unreadable" });
			assert.deepStrictEqual(yield* fileDigest("/p", "/p/none"), { _tag: "None", reason: "unreadable" });
		}).pipe(Effect.provide(over({ "/p/dir/x": "x" }))),
	);

	// `it.live`: under the test clock a limit never fires, and a regression here is a read that waits for ever.
	it.live(
		"on a real disk, never opens a named pipe, never leaves the root and never reads a huge file whole",
		() =>
			Effect.acquireUseRelease(
				Effect.sync(() => mkdtempSync(join(tmpdir(), "okfit-cited-"))),
				(dir) =>
					Effect.gen(function* () {
						execFileSync("mkfifo", [join(dir, "pipe")]);
						symlinkSync("/etc/hosts", join(dir, "hosts"));
						writeFileSync(join(dir, "huge"), "");
						truncateSync(join(dir, "huge"), 3 * 1024 * 1024 * 1024);
						const read = (name: string) => fileDigest(dir, join(dir, name)).pipe(Effect.timeout("5 seconds"));
						assert.deepStrictEqual(yield* read("pipe"), { _tag: "None", reason: "not-regular" });
						assert.deepStrictEqual(yield* read("hosts"), { _tag: "None", reason: "unreadable" });
						assert.deepStrictEqual(yield* read("huge"), { _tag: "None", reason: "too-large" });
					}),
				(dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
			).pipe(Effect.provide(OkfitPlatform)),
		20_000,
	);
});
