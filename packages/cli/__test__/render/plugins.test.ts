import { assert, describe, it } from "@effect/vitest";
import type { PluginInstallRow } from "@okfit/engine";
import { Schema } from "effect";
import { PluginsInstallEnvelope, humanPluginsInstall, pluginsInstallEnvelope } from "../../src/render/plugins.js";

const row = (more: Partial<PluginInstallRow> = {}): PluginInstallRow => ({
	name: "recipes",
	package: "@okfit/recipes",
	version: "1.2.0",
	bundle: "okf",
	state: "installed",
	...more,
});

/** The envelope of `rows`, as the command makes it. */
const envelopeOf = (rows: ReadonlyArray<PluginInstallRow>, names: ReadonlyArray<string> = []) =>
	pluginsInstallEnvelope({ okfitVersion: "1.0.0", projectRoot: "/p", rows, names });

describe("pluginsInstallEnvelope", () => {
	it("exits 1 for a failed row and 0 for every other state", () => {
		for (const state of ["installed", "present", "node_modules", "skipped"] as const) {
			assert.strictEqual(envelopeOf([row({ state })]).exit_code, 0, state);
		}
		assert.strictEqual(envelopeOf([row(), row({ state: "failed", reason: "no" })]).exit_code, 1);
		assert.strictEqual(envelopeOf([]).exit_code, 0);
	});

	it("carries each row as it is, leaves out what a row does not have, and encodes", () => {
		const { version: _version, bundle: _bundle, ...bare } = row({ state: "failed", reason: "why" });
		const envelope = Schema.encodeSync(PluginsInstallEnvelope)(envelopeOf([row(), bare]));
		assert.strictEqual(envelope.command, "plugins install");
		assert.deepStrictEqual(envelope.plugins, [
			{ name: "recipes", package: "@okfit/recipes", version: "1.2.0", bundle: "okf", state: "installed" },
			{ name: "recipes", package: "@okfit/recipes", state: "failed", reason: "why" },
		]);
		assert.isFalse("files" in envelope);
	});

	it("names the plugins that were asked for and are a file, which have no row", () => {
		assert.deepStrictEqual(envelopeOf([row()], ["recipes", "house-rules", "house-rules"]).files, ["house-rules"]);
	});
});

describe("humanPluginsInstall", () => {
	const human = (rows: ReadonlyArray<PluginInstallRow>, names?: ReadonlyArray<string>) =>
		humanPluginsInstall(envelopeOf(rows, names));

	it("is one line per plugin, in columns, with its version and why", () => {
		assert.deepStrictEqual(human([row(), row({ name: "food", state: "failed", reason: "npm.example.com is down" })]), [
			"installed     recipes  @okfit/recipes 1.2.0",
			"failed        food     @okfit/recipes 1.2.0: npm.example.com is down",
		]);
	});

	it("names the bundle of each when more than one declares a plugin", () => {
		assert.deepStrictEqual(human([row(), row({ bundle: "aa", state: "skipped", reason: "it may not run" })]), [
			"installed     recipes  @okfit/recipes 1.2.0 (bundle okf)",
			"skipped       recipes  @okfit/recipes 1.2.0 (bundle aa): it may not run",
		]);
	});

	it("leaves out a version nobody gives", () => {
		const { version: _version, ...bare } = row({ state: "failed", reason: "why" });
		assert.deepStrictEqual(human([bare]), ["failed        recipes  @okfit/recipes: why"]);
	});

	it("says so when there is no package to install, and when a named plugin is a file", () => {
		assert.deepStrictEqual(human([]), [
			"no config declares an npm package as a plugin, so there is nothing to download",
		]);
		assert.deepStrictEqual(human([], ["house-rules"]), [
			"house-rules is a file of its repository, not a package, so there is nothing to download",
		]);
		assert.lengthOf(human([row()], ["recipes", "house-rules"]), 2);
	});

	it("keeps a hostile value on its line", () => {
		const reason = `a\nb${String.fromCodePoint(0x1b)}[31mc`;
		const lines = human([row({ reason, state: "failed" })]);
		assert.lengthOf(lines, 1);
		for (const code of [0x0a, 0x1b]) assert.notInclude(lines[0], String.fromCodePoint(code));
	});
});
