import { assert, describe, it } from "@effect/vitest";
import { rootCommand } from "../src/commands/root.js";

describe("rootCommand", () => {
	it("is named okfit", () => {
		assert.strictEqual(rootCommand.name, "okfit");
	});

	it("registers new last, after bundles", () => {
		const names = rootCommand.subcommands.flatMap((group) => group.commands.map((command) => command.name));
		assert.deepStrictEqual(names.slice(-3), ["mv", "bundles", "new"]);
	});
});
