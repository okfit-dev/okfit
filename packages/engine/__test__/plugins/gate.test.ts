import { assert, describe, it } from "@effect/vitest";
import type { PluginGate } from "../../src/plugins/gate.js";
import { pluginRun } from "../../src/plugins/gate.js";

const OPEN: PluginGate = { off: undefined, within: [], trusted: [], nested: undefined };

const because = (gate: Partial<PluginGate>): string => {
	const answer = pluginRun({ ...OPEN, ...gate });
	return answer.run ? "it runs" : answer.because;
};

describe("pluginRun", () => {
	it("runs the plugins of the project's own config: declaring one is all it takes", () => {
		assert.deepStrictEqual(pluginRun(OPEN), { run: true });
	});

	it("runs none while they are off for the project, before it looks at anything else", () => {
		assert.strictEqual(because({ off: "the switch is off" }), "the switch is off");
		assert.strictEqual(because({ off: "the switch is off", within: ["a"], nested: "b" }), "the switch is off");
	});

	it("runs those of a bundle in a checkout only when every checkout that holds it is trusted", () => {
		assert.strictEqual(because({ within: ["outer", "inner"], trusted: ["inner", "outer"] }), "it runs");
		assert.include(because({ within: ["outer", "inner"], trusted: ["inner"] }), '"outer" is not trusted');
		assert.include(because({ within: ["outer", "inner"], trusted: ["outer"] }), "on [checkouts.inner]");
	});

	it("runs none of a nested repository that no declared checkout holds", () => {
		assert.include(because({ nested: "clone" }), "nested git repository (clone)");
		// A declared checkout is a repository of its own too, and its own setting decides.
		assert.strictEqual(because({ within: ["a"], trusted: ["a"], nested: "a" }), "it runs");
	});
});
