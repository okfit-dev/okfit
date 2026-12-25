import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeUserFiles } from "../../src/session/userFiles.js";

const directory = Effect.acquireRelease(
	Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "okfit-lsp-user-files-")))),
	(made) => Effect.sync(() => rmSync(made, { recursive: true, force: true })),
);

describe("makeUserFiles", () => {
	it.effect("knows a file by the name it was given and by the real path of a linked directory above it", () =>
		Effect.gen(function* () {
			const above = yield* directory;
			mkdirSync(join(above, "real", "data"), { recursive: true });
			symlinkSync(join(above, "real"), join(above, "home"));
			const files = yield* makeUserFiles([
				join(above, "home", "data", "grants.json"),
				// a directory that is not made yet: the link above it still counts
				join(above, "home", "config", "okfit", "config.toml"),
			]);
			assert.deepStrictEqual(files.paths, [
				join(above, "home", "data", "grants.json"),
				join(above, "home", "config", "okfit", "config.toml"),
			]);
			assert.isTrue(files.has(join(above, "home", "data", "grants.json")));
			assert.isTrue(files.has(join(above, "real", "data", "grants.json")));
			assert.isTrue(files.has(`${above}/real/data/../data/grants.json`));
			assert.isTrue(files.has(join(above, "real", "config", "okfit", "config.toml")));
			assert.isFalse(files.has(join(above, "real", "data", "other.json")));
			assert.isFalse(files.has(join(above, "grants.json")));
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);
});
