import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import { projectFolder } from "../../src/engine/projectFolder.js";

const none = Option.none<string>();

describe("projectFolder", () => {
	it("a directory alone is resolved as a command run in it would resolve it", () => {
		assert.deepStrictEqual(projectFolder("/work/app"), {
			folder: "/work/app",
			resolve: { pathArg: none, explicitConfigPath: none, cwd: "/work/app" },
			discoveryCwd: "/work/app",
		});
	});

	it("a root moves the discovery and keeps the working directory and the folder's key", () => {
		const root = Option.some("/work/other");
		const config = Option.some("custom.toml");
		assert.deepStrictEqual(projectFolder("/work/app", { root, config, noLocal: true }), {
			folder: "/work/app",
			resolve: { pathArg: root, explicitConfigPath: config, cwd: "/work/app", noLocal: true },
			discoveryCwd: "/work/other",
		});
	});

	it("an order says where it stands among the folders", () => {
		assert.strictEqual(projectFolder("/work/app", { order: 2 }).order, 2);
	});
});
