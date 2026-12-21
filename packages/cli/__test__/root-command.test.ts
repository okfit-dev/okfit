import { assert, describe, it } from "@effect/vitest";
import { rootCommand } from "../src/commands/root.js";

describe("rootCommand", () => {
	it("is named okfit", () => {
		assert.strictEqual(rootCommand.name, "okfit");
	});

	it("registers trust and untrust last, after new", () => {
		const names = rootCommand.subcommands.flatMap((group) => group.commands.map((command) => command.name));
		assert.deepStrictEqual(names.slice(-5), ["mv", "bundles", "new", "trust", "untrust"]);
	});
});
