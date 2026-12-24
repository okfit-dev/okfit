import { assert, describe, it } from "@effect/vitest";
import * as Barrel from "../src/index.js";

describe("@okfit/cli barrel", () => {
	it("exports the version and nothing else: the interface is the command line, and the programs are the engine's", () => {
		assert.deepStrictEqual(Object.keys(Barrel), ["CLI_VERSION"]);
	});

	it("CLI_VERSION is semver-shaped; in unbuilt source it is the '0.0.0' fallback (K-32)", () => {
		assert.match(Barrel.CLI_VERSION, /^\d+\.\d+\.\d+/);
	});
});
