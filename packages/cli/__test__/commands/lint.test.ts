import { assert, describe, it } from "@effect/vitest";
import { lintCommand } from "../../src/commands/lint.js";
import { defaultOf, nameOf, primitiveTypeOf } from "../utils/params.js";

/** `Command`'s public interface declares no `config` member; every real command carries one at runtime. */
const configOf = (
	command: unknown,
): { readonly arguments: ReadonlyArray<unknown>; readonly flags: ReadonlyArray<unknown> } =>
	(
		command as {
			readonly config: { readonly arguments: ReadonlyArray<unknown>; readonly flags: ReadonlyArray<unknown> };
		}
	).config;

describe("lintCommand", () => {
	it("is named 'lint' and describes what it does", () => {
		assert.strictEqual(lintCommand.name, "lint");
		assert.isTrue((lintCommand.description ?? "").includes("diagnostics"));
	});

	it("declares an optional targets argument and the root/ the config/format/skip-provenance flags, by name", () => {
		const config = configOf(lintCommand);
		assert.deepStrictEqual(
			config.arguments.map((argument) => nameOf(argument)),
			["targets"],
		);
		assert.deepStrictEqual(
			config.flags.map((flag) => nameOf(flag)),
			[
				"root",
				"config",
				"bundle",
				"no-local",
				"verbose",
				"skip-provenance",
				"require-secrets",
				"fix",
				"code",
				"dry-run",
			],
		);
	});

	for (const name of ["skip-provenance", "fix", "dry-run"]) {
		it(`--${name} defaults to false`, () => {
			const flag = configOf(lintCommand).flags.find((one) => nameOf(one) === name);
			if (flag === undefined) throw new Error(`expected a --${name} flag`);
			assert.strictEqual(defaultOf(flag), false);
		});
	}

	it("--config carries no mustExist on its underlying Path primitive", () => {
		const config = configOf(lintCommand);
		const configFlag = config.flags.find((flag) => nameOf(flag) === "config");
		if (configFlag === undefined) throw new Error("expected a --config flag");
		const primitiveType = primitiveTypeOf(configFlag);
		assert.strictEqual(primitiveType._tag, "Path");
		assert.isFalse("mustExist" in primitiveType);
	});
});
