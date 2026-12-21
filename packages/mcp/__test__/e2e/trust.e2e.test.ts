/**
 * @module-tag e2e
 */

import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { McpProcess } from "@effected/mcp-kit/testing";
import { Effect } from "effect";
import { ChildProcess } from "effect/process";
import { CLI_BIN, MCP_BIN, SIBLINGS_IMPORT } from "./utils/bins.js";

// The user's profile-code grants as the MCP server sees them: a repository nobody granted keeps its profile's code held, and
// `okfit trust` run between two calls of one long-lived server lifts the hold on the second (the grants are read per call).

const RECIPES = resolve(import.meta.dirname, "..", "..", "..", "engine", "__test__", "fixtures", "profiles", "recipes");

const write = async (path: string, text: string): Promise<void> => {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, text, "utf8");
};

/** A repository whose own bundle holds one Recipe and whose config names the profile `prof` with `allow_code = true`. */
const seed = async (cwd: string): Promise<void> => {
	await write(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
	await write(
		join(cwd, "okfit.toml"),
		`[profiles]\nallow_code = true\n\n[bundle]\npath = "okf"\n\n[bundle.profile]\npath = "prof"\n`,
	);
	await write(join(cwd, "okf", "index.md"), '---\nokf_version: "0.3"\n---\n\n# Index\n');
	await write(
		join(cwd, "okf", "dish.md"),
		"---\ntype: Recipe\ntitle: Dish\ndescription: A dish.\ngenerated:\n  by: okfit/claude-code\n  at: 2026-01-01T00:00:00Z\n---\n\nBody\n",
	);
	await Promise.all(
		["okfit-profile.toml", "checks.js"].map((file) => cp(join(RECIPES, file), join(cwd, "prof", file))),
	);
};

const INITIALIZE = {
	jsonrpc: "2.0",
	id: 1,
	method: "initialize",
	params: {
		protocolVersion: "2025-11-25",
		capabilities: {},
		clientInfo: { name: "okfit-e2e", version: "0.0.0" },
	},
} as const;

interface Validated {
	readonly result: {
		readonly structuredContent: {
			readonly bundles: ReadonlyArray<{ readonly diagnostics?: ReadonlyArray<{ readonly code: string }> }>;
			readonly diagnostics?: ReadonlyArray<{ readonly code: string }>;
		};
	};
}

const codesOf = (response: Validated): ReadonlyArray<string> => {
	const { bundles, diagnostics } = response.result.structuredContent;
	return [...(diagnostics ?? []), ...bundles.flatMap((bundle) => bundle.diagnostics ?? [])].map((d) => d.code);
};

describe("profile-code grants over the MCP server", () => {
	it.live(
		"a grant written between two validate_bundle calls takes effect on the second",
		() =>
			Effect.gen(function* () {
				const base = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-mcp-trust-")));
				const project = join(yield* Effect.promise(() => realpath(base)), "project");
				yield* Effect.promise(() => seed(project));
				const env = {
					PATH: process.env.PATH ?? "",
					HOME: join(base, "home"),
					XDG_DATA_HOME: join(base, "data"),
					XDG_CONFIG_HOME: join(base, "config"),
					XDG_STATE_HOME: join(base, "state"),
					XDG_CACHE_HOME: join(base, "cache"),
					NO_COLOR: "1",
					OKFIT_PROJECT_DIR: project,
				};
				const server = yield* McpProcess.spawn(
					ChildProcess.make(process.execPath, [...SIBLINGS_IMPORT, MCP_BIN], { env, cwd: project }),
				);
				yield* server.send(INITIALIZE);
				yield* server.readUntilResponse(1);
				yield* server.send({ jsonrpc: "2.0", method: "notifications/initialized" });
				const validate = (id: number) =>
					Effect.gen(function* () {
						yield* server.send({
							jsonrpc: "2.0",
							id,
							method: "tools/call",
							params: { name: "validate_bundle", arguments: {} },
						});
						const { response } = yield* server.readUntilResponse(id);
						return response as Validated;
					});

				const before = codesOf(yield* validate(2));
				assert.include(before, "profile-code-skipped");
				assert.notInclude(before, "recipes/missing-photo");

				yield* Effect.sync(() =>
					execFileSync(process.execPath, [...SIBLINGS_IMPORT, CLI_BIN, "trust", "--yes"], {
						cwd: project,
						env: { ...env, TERM: "dumb" },
						encoding: "utf8",
					}),
				);

				const after = codesOf(yield* validate(3));
				assert.notInclude(after, "profile-code-skipped");
				assert.include(after, "recipes/missing-photo");
				yield* server.closeStdin;
			}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
		120_000,
	);
});
