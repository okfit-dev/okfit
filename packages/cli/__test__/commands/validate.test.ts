import { assert, describe, it } from "@effect/vitest";
import { rootCommand } from "../../src/commands/root.js";
import { validateCommand } from "../../src/commands/validate.js";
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

describe("validateCommand", () => {
	it("is named 'validate' and describes what it does (K-2, K-6)", () => {
		assert.strictEqual(validateCommand.name, "validate");
		assert.isTrue((validateCommand.description ?? "").includes("diagnostics"));
	});

	it("declares an optional targets argument and the root/ the config/format/skip-provenance/document flags, by name (contract §6.1, S-31, spec 4.5)", () => {
		const config = configOf(validateCommand);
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
				"document",
				"target",
				"fix",
				"only",
				"dry-run",
			],
		);
	});

	it("--skip-provenance defaults to false (S-31)", () => {
		const config = configOf(validateCommand);
		const skipProvenanceFlag = config.flags.find((flag) => nameOf(flag) === "skip-provenance");
		if (skipProvenanceFlag === undefined) throw new Error("expected a --skip-provenance flag");
		assert.strictEqual(defaultOf(skipProvenanceFlag), false);
	});

	it("--config carries no mustExist on its underlying Path primitive (contract §6.1)", () => {
		const config = configOf(validateCommand);
		const configFlag = config.flags.find((flag) => nameOf(flag) === "config");
		if (configFlag === undefined) throw new Error("expected a --config flag");
		const primitiveType = primitiveTypeOf(configFlag);
		assert.strictEqual(primitiveType._tag, "Path");
		assert.isFalse("mustExist" in primitiveType);
	});
});

describe("rootCommand", () => {
	it("is still named 'okfit' once validate is registered (K-5)", () => {
		assert.strictEqual(rootCommand.name, "okfit");
	});
});
