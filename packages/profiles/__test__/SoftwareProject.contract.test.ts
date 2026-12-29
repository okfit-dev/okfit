import { assert, describe, it } from "@effect/vitest";
import { Plugin, codeSourceOf } from "@okfit/core";
import { Result } from "effect";
import * as Builtin from "../src/builtin.js";
import { okfitPlugin } from "../src/okfit/plugin.js";
import { checks } from "./utils/softwareProject.js";

describe("the plugin okfit on the public contract", () => {
	it("decodes through the contract's one strict decoder as a built-in, unchanged, and as no other plugin", () => {
		const decoded = Plugin.decode(okfitPlugin, { builtin: true });
		if (Result.isFailure(decoded)) assert.fail(`refused: ${JSON.stringify(decoded.failure)}`);
		assert.deepStrictEqual(decoded.success, okfitPlugin);
		// Its name is okfit's own: the same definition is refused where a config declares it.
		assert.isTrue(Result.isFailure(Plugin.decode(okfitPlugin)));
	});

	it("is named okfit, is written for the contract this okfit writes, and holds the one profile software-project", () => {
		assert.strictEqual(okfitPlugin.name, "okfit");
		assert.strictEqual(okfitPlugin.contract, Plugin.CONTRACT.current);
		assert.deepStrictEqual(Object.keys(okfitPlugin.profiles ?? {}), ["software-project"]);
	});

	it("declares the three project codes at error and the two publication codes at warn and error", () => {
		assert.deepStrictEqual(
			Object.entries(okfitPlugin.codes ?? {}).map(([name, { default: level }]) => [name, level]),
			[
				["project-missing", "error"],
				["project-multiple", "error"],
				["project-not-at-root", "error"],
				["publication-drift", "warn"],
				["publication-orphan", "error"],
			],
		);
	});

	it("gives two checks in its own namespace that report every code it declares, once, under source profile", () => {
		assert.deepStrictEqual(Object.keys(checks), ["okfit/project", "okfit/publications"]);
		const codes = Object.keys(okfitPlugin.codes ?? {}).map((name) => Plugin.qualify("okfit", name));
		assert.deepStrictEqual(
			Object.values(checks).flatMap((check) => check.codes),
			codes,
		);
		for (const check of Object.values(checks)) {
			assert.deepStrictEqual(
				[check.source, check.scope, check.kind, check.status],
				["profile", "bundle", "memoized", "implemented"],
			);
		}
		for (const code of codes) assert.strictEqual(codeSourceOf(code), "profile");
	});

	it("is what the subpath the front ends import lists, and the whole of it", () => {
		assert.deepStrictEqual(Object.keys(Builtin).sort(), ["BUILTIN_PLUGINS", "okfitPlugin"]);
		assert.deepStrictEqual(Builtin.BUILTIN_PLUGINS, [okfitPlugin]);
	});
});
