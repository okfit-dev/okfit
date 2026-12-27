/**
 * @module-tag e2e
 */

// Each built program, copied to a directory with no `node_modules` above it, answers a real request there. A dependency its
// `effected.toml` leaves out of `bundle` stays an import, and the copy cannot resolve it.

import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const PACKAGES = resolve(import.meta.dirname, "..", "..", "..");
const built = (name: string): string => join(PACKAGES, name, "dist", "prod", "npm", "pkg");

let scratch = "";
beforeAll(() => {
	scratch = realpathSync(mkdtempSync(join(tmpdir(), "okfit-alone-")));
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Runs a copy of `bin`, writes `input`, and resolves with its output once `done` matches it or the program ends. */
const answer = (
	name: string,
	bin: string,
	args: ReadonlyArray<string>,
	input: string,
	done: RegExp,
): Promise<string> => {
	const at = join(scratch, name);
	cpSync(built(name), at, { recursive: true });
	return new Promise((settle, fail) => {
		const child = spawn(process.execPath, [join(at, "bin", bin), ...args], {
			cwd: scratch,
			env: { PATH: process.env.PATH, HOME: scratch, XDG_CONFIG_HOME: scratch, XDG_DATA_HOME: scratch },
		});
		let output = "";
		const read = (chunk: Buffer): void => {
			output += chunk.toString("utf8");
			if (done.test(output)) child.kill();
		};
		child.stdout.on("data", read);
		child.stderr.on("data", read);
		child.on("error", fail);
		child.on("close", () => settle(output));
		child.stdin.on("error", () => undefined);
		child.stdin.write(input);
	});
};

const request = (params: object): string => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params });

describe("each program runs with nothing installed beside it", () => {
	it("okfit", async () => {
		const done = /config-schema [\d.]+\)/;
		expect(await answer("cli", "okfit.js", ["--version"], "", done)).toMatch(done);
	});

	it("okfit-mcp", async () => {
		const input = request({
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "test", version: "1.0.0" },
		});
		const done = /"serverInfo"/;
		expect(await answer("mcp", "okfit-mcp.js", [], `${input}\n`, done)).toMatch(done);
	});

	it("okfit-lsp", async () => {
		const input = request({ processId: process.pid, rootUri: null, capabilities: {} });
		const framed = `Content-Length: ${Buffer.byteLength(input)}\r\n\r\n${input}`;
		const done = /"capabilities"/;
		expect(await answer("lsp", "okfit-lsp.js", ["--stdio"], framed, done)).toMatch(done);
	});

	it("okfit asks for no dependencies, and each package ships the notices of the code in it", () => {
		const manifest = JSON.parse(readFileSync(join(built("cli"), "package.json"), "utf8")) as Record<string, unknown>;
		expect(manifest.dependencies).toBeUndefined();
		expect(manifest.peerDependenciesMeta).toEqual({ "@betterleaks/sdk": { optional: true } });
		for (const name of ["cli", "mcp", "lsp"]) {
			expect(readFileSync(join(built(name), "THIRD_PARTY_LICENSES.txt"), "utf8"), name).toContain("License: MIT");
		}
	});
});
