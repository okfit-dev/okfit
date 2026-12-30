import { assert, describe, it } from "@effect/vitest";
import { styleCommand } from "../../src/commands/style.js";
import { nameOf } from "../utils/params.js";

/** `Command`'s public interface declares no `config` member; every real command carries one at runtime. */
const { config } = styleCommand as unknown as {
	readonly config: { readonly arguments: ReadonlyArray<unknown>; readonly flags: ReadonlyArray<unknown> };
};

describe("styleCommand", () => {
	it("is named 'style' and takes one name and these flags", () => {
		assert.strictEqual(styleCommand.name, "style");
		assert.deepStrictEqual(config.arguments.map(nameOf), ["name"]);
		assert.deepStrictEqual(config.flags.map(nameOf), [
			"root",
			"config",
			"bundle",
			"no-local",
			"word",
			"graph",
			"check",
		]);
	});
});
