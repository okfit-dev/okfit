/**
 * @module-tag e2e
 */

import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { McpProcess } from "@effected/mcp-kit/testing";
import { Effect } from "effect";
import { ChildProcess } from "effect/process";
import { CLI_BIN, MCP_BIN, SIBLINGS_IMPORT } from "./utils/bins.js";

// What okfit checks in a project and what it does not is one object: `okfit context --format json` and `list_bundles`, asked
// of the same project by two processes, answer the same.

const checkout = (name: string, trusted: boolean) =>
	`\n[checkouts.${name}]\nrepo = "o/${name}"\npath = "vendor/${name}"\nkind = "path"\nbundles = ["${name}-kb"]\n${trusted ? 'trusted = true\naccess = "read-write"\n' : 'access = "read"\n'}`;

const files = {
	".git/HEAD": "ref: refs/heads/main\n",
	"okfit.toml": `[bundle]\npath = "okf"\nprofile = "none"\n${checkout("good", true)}${checkout("bad", false)}`,
	"okf/index.md": "# Index\n",
	...Object.fromEntries(
		["good", "bad"].flatMap((name) => [
			[`vendor/${name}/.git/HEAD`, "ref: refs/heads/main\n"],
			[`vendor/${name}/${name}-kb/okfit.toml`, '[bundle]\npath = "."\nprofile = "none"\n'],
			[`vendor/${name}/${name}-kb/index.md`, "# Index\n"],
		]),
	),
};

const seed = async (): Promise<{ readonly project: string; readonly env: Record<string, string> }> => {
	const base = await realpath(await mkdtemp(join(tmpdir(), "okfit-mcp-security-")));
	const project = join(base, "project");
	for (const [rel, text] of Object.entries(files)) {
		const path = join(project, rel);
		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, text, "utf8");
	}
	return {
		project,
		env: {
			PATH: process.env.PATH ?? "",
			HOME: join(base, "home"),
			XDG_DATA_HOME: join(base, "data"),
			XDG_CONFIG_HOME: join(base, "config"),
			XDG_STATE_HOME: join(base, "state"),
			XDG_CACHE_HOME: join(base, "cache"),
			NO_COLOR: "1",
			OKFIT_PROJECT_DIR: project,
		},
	};
};

const INITIALIZE = {
	jsonrpc: "2.0",
	id: 1,
	method: "initialize",
	params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "okfit-e2e", version: "0.0.0" } },
} as const;

interface Status {
	readonly schema: number;
	readonly hooks: { readonly turned_off_by_okfit_hooks: boolean };
	readonly bundles: ReadonlyArray<{ readonly name: string; readonly access: string; readonly trust: string }>;
}
interface Listed {
	readonly result: { readonly structuredContent: { readonly security: Status } };
}

describe("the security status in two front ends", () => {
	it.live(
		"list_bundles gives the object okfit context gives, for a set with a trusted and an untrusted checkout",
		() =>
			Effect.gen(function* () {
				const { project, env: base } = yield* Effect.promise(seed);
				for (const env of [base, { ...base, OKFIT_HOOKS: "off" }]) {
					const stdout = execFileSync(process.execPath, [...SIBLINGS_IMPORT, CLI_BIN, "context", "--format", "json"], {
						cwd: project,
						env,
						encoding: "utf8",
					});
					const { security } = JSON.parse(stdout) as { readonly security: Status };
					assert.strictEqual(security.schema, 1);
					assert.strictEqual(security.hooks.turned_off_by_okfit_hooks, env !== base);
					assert.deepStrictEqual(
						security.bundles.map((row) => [row.name, row.access, row.trust]),
						[
							["okf", "read-write", "own"],
							["good-kb", "read-write", "trusted"],
							["bad-kb", "read", "untrusted"],
						],
					);
					const server = yield* McpProcess.spawn(
						ChildProcess.make(process.execPath, [...SIBLINGS_IMPORT, MCP_BIN], { env, cwd: project }),
					);
					yield* server.send(INITIALIZE);
					yield* server.readUntilResponse(1);
					yield* server.send({ jsonrpc: "2.0", method: "notifications/initialized" });
					yield* server.send({
						jsonrpc: "2.0",
						id: 2,
						method: "tools/call",
						params: { name: "list_bundles", arguments: {} },
					});
					const { response } = yield* server.readUntilResponse(2);
					assert.deepStrictEqual((response as Listed).result.structuredContent.security, security);
				}
			}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
		120_000,
	);
});
