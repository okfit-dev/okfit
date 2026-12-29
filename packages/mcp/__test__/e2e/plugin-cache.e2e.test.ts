/**
 * @module-tag e2e
 */

import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { ENV, INITIALIZE, readResponse, spawnMcp } from "./utils/session.js";

const CONFIG = `[bundle]
path = "okf"
profile = "towns/guide"

[plugins.towns]
package = "@acme/towns"
version = "1.0.0"
`;

const PLUGIN = `export default {
	contract: 1,
	name: "towns",
	types: { Inn: { description: "A place to stay." } },
	profiles: { guide: { description: "A guide to a town." } },
};
`;

/** The files of the package as `okfit plugins install` leaves them in the cache, its record included. */
const cached = (): Readonly<Record<string, string>> => {
	const files = {
		"package.json": JSON.stringify({ name: "@acme/towns", version: "1.0.0", type: "module", exports: "./index.js" }),
		"index.js": PLUGIN,
	};
	const record = {
		package: "@acme/towns",
		version: "1.0.0",
		registry: "https://registry.npmjs.org",
		integrity: "sha512-AAAA",
		files: Object.fromEntries(Object.entries(files).map(([name, text]) => [name, Buffer.byteLength(text)])),
	};
	return { ...files, ".okfit-plugin.json": JSON.stringify(record) };
};

const write = async (root: string, files: Readonly<Record<string, string>>): Promise<void> => {
	for (const [name, text] of Object.entries(files)) {
		await mkdir(dirname(join(root, name)), { recursive: true });
		await writeFile(join(root, name), text);
	}
};

const world = Effect.acquireRelease(
	Effect.promise(async () => {
		const root = await realpath(await mkdtemp(join(tmpdir(), "okfit-mcp-cache-")));
		await write(join(root, "project"), { "okfit.toml": CONFIG, "okf/index.md": "---\nokf_version: '0.3'\n---\n" });
		await write(join(root, "cache", "okfit", "plugins", "default", "@acme", "towns", "1.0.0"), cached());
		return root;
	}),
	(root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
);

describe("a plugin that `okfit plugins install` downloaded", () => {
	it.live("is loaded by the server, as by the CLI", () =>
		Effect.gen(function* () {
			const root = yield* world;
			const server = yield* spawnMcp({
				...ENV,
				HOME: root,
				XDG_CACHE_HOME: join(root, "cache"),
				OKFIT_PROJECT_DIR: join(root, "project"),
			});
			yield* server.send(INITIALIZE);
			yield* readResponse(server, 1);
			yield* server.send({ jsonrpc: "2.0", method: "notifications/initialized" });
			yield* server.send({
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: "describe_vocabulary", arguments: {} },
			});
			const { result } = (yield* readResponse(server, 2)) as {
				readonly result: {
					readonly structuredContent: {
						readonly profile: string | null;
						readonly plugins: ReadonlyArray<{ readonly state: string; readonly reason: string | null }>;
						readonly types: ReadonlyArray<{ readonly name: string }>;
					};
				};
			};
			const { profile, plugins, types } = result.structuredContent;
			assert.deepStrictEqual(
				plugins.map(({ state, reason }) => ({ state, reason })),
				[{ state: "loaded", reason: null }],
			);
			assert.strictEqual(profile, "towns/guide");
			assert.deepStrictEqual(
				types.map(({ name }) => name),
				["Inn"],
			);
			yield* server.closeStdin;
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);
});
