/**
 * @module-tag e2e
 */

import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox, removeSandbox } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";

const AT = "2026-12-20T00:00:00Z";
const CONCEPT = "okf/decisions/limit.md";
const CITED = ["../../src/limit.ts", "../../src/big.bin", "../../src/gone.ts", "api:src/auth.ts"];

const CONFIG = `[bundle]
path = "okf"

[references.api]
repo = "acme/api"

[checkouts.api]
repo = "acme/api"
path = "../api"
kind = "path"
`;

/** A project whose one Decision cites a file, one that is too large, one that is gone, and one of a checkout not present. */
const project = async () => {
	const sandbox = await makeSandbox("okfit-cited-");
	const { cwd } = sandbox;
	await mkdir(join(cwd, "src"), { recursive: true });
	await mkdir(join(cwd, "okf/decisions"), { recursive: true });
	await writeFile(join(cwd, "okfit.toml"), CONFIG);
	await writeFile(join(cwd, "src/limit.ts"), "export const LIMIT = 5;\n");
	await writeFile(join(cwd, "src/big.bin"), "x".repeat(1024 * 1024 + 1));
	await writeFile(join(cwd, "okf/index.md"), '---\nokf_version: "0.3"\n---\n\n# Index\n');
	await writeFile(
		join(cwd, CONCEPT),
		`---\ntype: Decision\ntitle: Limit\ndescription: The limit.\nsources:\n${CITED.map((value) => `  - resource: ${value}\n`).join("")}---\n\n# Limit\n\nFive.\n`,
	);
	const env = {
		...sandbox.env,
		PATH: process.env.PATH ?? "",
		NO_COLOR: "1",
		GIT_CONFIG_SYSTEM: "/dev/null",
		GIT_CONFIG_GLOBAL: join(cwd, "gitconfig"),
	};
	await writeFile(join(cwd, "gitconfig"), "[user]\n\tname = Ada Lovelace\n\temail = ada@example.com\n");
	const okfit = (...args: ReadonlyArray<string>) =>
		Effect.runPromise(runOkfit([...args], { cwd, env }).pipe(Effect.provide(TestPlatform)));
	return { sandbox, cwd, okfit };
};

describe("code a concept cites, through the built bin", () => {
	it("is recorded by verify, and each later situation reads as the design says", { timeout: 120_000 }, async () => {
		const { sandbox, cwd, okfit } = await project();
		try {
			const lines = async (...args: ReadonlyArray<string>) => (await okfit(...args)).stdout.trimEnd().split("\n");
			const about = async () =>
				(await lines("validate")).filter((line) =>
					/ resource-changed | source-resource-missing | reference-/u.test(line),
				);

			const verified = await lines("verify", "decisions/limit", "--at", AT);
			assert.deepStrictEqual(verified, [
				`verified decisions/limit by human:ada at ${AT}`,
				"not recorded: ../../src/big.bin (larger than 1 MiB)",
				"not recorded: ../../src/gone.ts (no such file)",
				"not recorded: api:src/auth.ts (not present here)",
			]);
			const text = await readFile(join(cwd, CONCEPT), "utf8");
			assert.match(text, /\n {4}resources:\n {6}'\.\.\/\.\.\/src\/limit\.ts': \S+\n/u);

			// Nothing changed: only what validate said of the other two before.
			const before = await about();
			assert.isTrue(before.every((line) => !line.includes("resource-changed")));
			assert.include(await lines("query", "get", "decisions/limit"), "cited code: not-checked");

			await writeFile(join(cwd, "src/limit.ts"), "export const LIMIT = 10;\n");
			const added = (await about()).filter((line) => !before.includes(line));
			assert.deepStrictEqual(added, [
				`decisions/limit.md:6:15 info resource-changed "../../src/limit.ts" changed since human:ada verified this concept at ${AT}; read it again, then run okfit verify decisions/limit`,
			]);
			assert.include(await lines("query", "get", "decisions/limit"), "cited code: changed (../../src/limit.ts)");
			assert.include(await lines("query", "get", "decisions/limit"), "integrity: current");
			assert.deepStrictEqual(await lines("query", "list", "--code-changed"), [
				"decisions/limit  stable  human-reviewed,code-changed  Decision  Limit",
			]);
			assert.include(
				await lines("context", "--trust"),
				"cited code: 1 changed since a human verified the concept, 0 not recorded (okfit query list --code-changed)",
			);
			// A batch does not confirm code nobody read.
			const batch = await lines("verify", "--type", "Decision");
			assert.strictEqual(batch.length, 2);
			assert.include(batch[0], "skipped decisions/limit: already verified by human:ada");
			assert.strictEqual(batch[1], "verified 0, skipped 1");

			// A renamed file is missing, and says nothing of having changed.
			await rename(join(cwd, "src/limit.ts"), join(cwd, "src/renamed.ts"));
			const moved = (await about()).filter((line) => !before.includes(line));
			assert.strictEqual(moved.length, 1);
			assert.include(moved[0], 'source-resource-missing Resource "../../src/limit.ts" does not exist');
			assert.include(await lines("query", "get", "decisions/limit"), "cited code: not-checked");

			// Verifying again writes the map anew: what is gone now has no digest.
			const json = JSON.parse((await okfit("verify", "decisions/limit", "--format", "json")).stdout) as {
				readonly not_recorded: ReadonlyArray<{ readonly value: string; readonly reason: string }>;
			};
			assert.deepStrictEqual(json.not_recorded, [
				{ value: "../../src/limit.ts", reason: "missing" },
				{ value: "../../src/big.bin", reason: "too-large" },
				{ value: "../../src/gone.ts", reason: "missing" },
				{ value: "api:src/auth.ts", reason: "not-present" },
			]);
			assert.notInclude(await readFile(join(cwd, CONCEPT), "utf8"), "resources:");
			await rm(join(cwd, "src/renamed.ts"));
		} finally {
			await removeSandbox(sandbox);
		}
	});
});
