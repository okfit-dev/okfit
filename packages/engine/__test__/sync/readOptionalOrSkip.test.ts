import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import * as PlatformError from "effect/PlatformError";
import { readOptionalOrSkip } from "../../src/sync/write.js";
import { linkCases, linkFixture } from "../utils/linkFixture.js";

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);

// Real links on a real disk: the answers are the ones the read gave before `AtomicFile.checkReadable` replaced
// `relativeWithin`. The dangling-inside rows are the ones the kit alone reads as an absent file.
describe("readOptionalOrSkip over a real directory", () => {
	for (const { name, relative, sync } of linkCases) {
		it.effect(`${name}: ${sync}`, () =>
			Effect.gen(function* () {
				const { root } = yield* linkFixture;
				const result = yield* Effect.result(readOptionalOrSkip(root, join(root, relative)));
				if (sync === "fails") {
					assert.strictEqual(result._tag, "Failure");
					return;
				}
				assert.strictEqual(result._tag, "Success");
				if (result._tag !== "Success") return;
				const read = result.success;
				if (sync === "symlink-escape" || sync === "symlinked") assert.deepStrictEqual(read, { skip: sync });
				else if (sync === "absent") assert.deepStrictEqual(read, { text: undefined, bom: "", newline: "\n" });
				else assert.deepStrictEqual(read, { text: "x", bom: "", newline: "\n" });
			}).pipe(Effect.provide(platform)),
		);
	}
});

// `AtomicFile.isConfinementRefusal` is the whole test for "the confinement refused this": `operation === "confine"` also
// names a failed call inside the check, and a `PermissionDenied` the file system itself raised is another module's.
describe("readOptionalOrSkip: what is not a confinement refusal", () => {
	it.effect("a root that does not exist is a failed call inside the check: it fails, never a symlink-escape skip", () =>
		Effect.gen(function* () {
			const { root } = yield* linkFixture;
			const gone = join(root, "..", "no-such-root");
			const result = yield* Effect.result(readOptionalOrSkip(gone, join(gone, "x.md")));
			// It fails, as an unanswerable root does, rather than being named a link out.
			assert.strictEqual(result._tag, "Failure", "a missing root is no refusal, so no symlink-escape skip is named");
			// Control: the same call over a root with a link out is the refusal, so the answer above is not a blanket one.
			const refused = yield* readOptionalOrSkip(root, join(root, "okOut.md"));
			assert.deepStrictEqual(refused, { skip: "symlink-escape" });
		}).pipe(Effect.provide(platform)),
	);

	it.effect("a PermissionDenied the file system itself raised fails the read and is not a skip", () =>
		Effect.gen(function* () {
			const { root } = yield* linkFixture;
			const fs = yield* FileSystem.FileSystem;
			const denied: FileSystem.FileSystem = {
				...fs,
				// A confined `AtomicFile.readText` opens the file (it called `readFile` before @effected/files 0.13).
				open: (path) =>
					Effect.fail(
						PlatformError.systemError({
							_tag: "PermissionDenied",
							module: "FileSystem",
							method: "open",
							pathOrDescriptor: String(path),
						}),
					),
			};
			const result = yield* Effect.result(
				readOptionalOrSkip(root, join(root, "real", "f.md")).pipe(Effect.provideService(FileSystem.FileSystem, denied)),
			);
			assert.strictEqual(result._tag, "Failure");
			// Control: untouched, the same file reads.
			assert.deepStrictEqual(yield* readOptionalOrSkip(root, join(root, "real", "f.md")), {
				text: "x",
				bom: "",
				newline: "\n",
			});
		}).pipe(Effect.provide(platform)),
	);
});
