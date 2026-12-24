import { assert, describe, it } from "@effect/vitest";
import { rootCommand } from "../src/commands/root.js";

describe("rootCommand", () => {
	it("is named okfit", () => {
		assert.strictEqual(rootCommand.name, "okfit");
	});

	it("registers markdown last, after trust and untrust", () => {
		const names = rootCommand.subcommands.flatMap((group) => group.commands.map((command) => command.name));
		assert.deepStrictEqual(names.slice(-6), ["mv", "bundles", "new", "trust", "untrust", "markdown"]);
	});
});
