import { assert, describe, it } from "@effect/vitest";
import { contextCommand } from "../../src/commands/context.js";
import { rootCommand } from "../../src/commands/root.js";
import { nameOf, primitiveTypeOf } from "../utils/params.js";

/** `Command`'s public interface declares no `config` member; every real command carries one at runtime. */
const configOf = (
	command: unknown,
): { readonly arguments: ReadonlyArray<unknown>; readonly flags: ReadonlyArray<unknown> } =>
	(
		command as {
			readonly config: { readonly arguments: ReadonlyArray<unknown>; readonly flags: ReadonlyArray<unknown> };
		}
	).config;

describe("contextCommand", () => {
	it("is named 'context' and describes what it does (contract §8.3)", () => {
		assert.strictEqual(contextCommand.name, "context");
		assert.isTrue((contextCommand.description ?? "").includes("vocabulary"));
	});

	it("declares no subcommands of its own", () => {
		assert.deepStrictEqual(contextCommand.subcommands, []);
	});

	it("declares no positionals and the root/ the config/format/trust/index-text/type flags, by name; no --profile (M-15)", () => {
		const config = configOf(contextCommand);
		assert.deepStrictEqual(
			config.arguments.map((argument) => nameOf(argument)),
			[],
		);
		assert.deepStrictEqual(
			config.flags.map((flag) => nameOf(flag)),
			["root", "config", "bundle", "no-local", "verbose", "trust", "index-text", "type"],
		);
	});

	it("--config carries no mustExist on its underlying Path primitive (contract §8.3)", () => {
		const config = configOf(contextCommand);
		const configFlag = config.flags.find((flag) => nameOf(flag) === "config");
		if (configFlag === undefined) throw new Error("expected a --config flag");
		const primitiveType = primitiveTypeOf(configFlag);
		assert.strictEqual(primitiveType._tag, "Path");
		assert.isFalse("mustExist" in primitiveType);
	});
});

describe("rootCommand", () => {
	it("registers validate, init, context, verify, sync, lint, graph, stale, query, mv, bundles, new, markdown, plugins, style, in that order (introduction order)", () => {
		// `Command.subcommands` is grouped (`{ group, commands }[]`), not a flat
		// array (same shape `__test__/commands/init.test.ts` already asserted
		// against for the two-command tree; this is that same assertion, moved
		// here and updated as later commands land per this group's decision 3).
		// `lint`, `graph`, `stale` were appended after `sync` in introduction
		// order (never reordered in) per issue #17.
		assert.deepStrictEqual(
			rootCommand.subcommands.flatMap((group) => group.commands.map((command) => command.name)),
			[
				"validate",
				"init",
				"context",
				"verify",
				"sync",
				"lint",
				"graph",
				"stale",
				"query",
				"mv",
				"bundles",
				"new",
				"markdown",
				"plugins",
				"style",
			],
		);
	});
});
