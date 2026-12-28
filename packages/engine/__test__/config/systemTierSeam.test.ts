import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { SourceBoundary } from "@effected/workspaces/testing";
import { Effect } from "effect";

// `systemConfigDir` moves the system config tier, whose `load_plugins = false` keeps plugins off on the whole machine. It
// exists for tests. A front end that named it could take it from a flag, a variable or a config, and lift that refusal.

const ROOT = join(import.meta.dirname, "..", "..", "..", "..");
// The scan leaves `.tsx` out unless asked, and the CLI has such files.
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"];
const RULE = { forbidTokens: ["systemConfigDir"] };

/** The files under `src` that name the option. */
const namedUnder = (src: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const scan = yield* SourceBoundary.scan({ root: join(ROOT, ...src), rules: [RULE], extensions: EXTENSIONS });
		assert.isAbove(scan.files.length, 0, src.join("/"));
		return [...new Set(scan.offences.map((offence) => offence.file))].sort();
	});

describe("the option that moves the system config tier", () => {
	it.effect("is named by no front end", () =>
		Effect.gen(function* () {
			for (const src of [
				["packages", "cli", "src"],
				["packages", "mcp", "src"],
				["packages", "lsp", "src"],
				["packages", "plugin", "src"],
				["plugin", "src"],
				["vscode", "src"],
				["vscode", "server"],
			]) {
				assert.deepStrictEqual(yield* namedUnder(src), [], src.join("/"));
			}
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("is named in the engine only where the tiers are read and where it is handed on", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* namedUnder(["packages", "engine", "src"]), [
				"config/layer.ts",
				"config/resolve.ts",
				"engine/resolveFolder.ts",
			]);
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});
