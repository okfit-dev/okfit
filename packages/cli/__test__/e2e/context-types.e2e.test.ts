/**
 * @module-tag e2e
 */

// `okfit context --type`: the built bin, spawned, for what a caller sees: the named types alone, and the refusals.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";

/** A project made of `files`, path by path. */
const projectOf = (files: Readonly<Record<string, string>>) =>
	Effect.promise(async () => {
		const sandbox = await makeSandbox("okfit-context-types-");
		for (const [path, text] of Object.entries(files)) {
			const file = join(sandbox.cwd, path);
			await mkdir(dirname(file), { recursive: true });
			await writeFile(file, text, "utf8");
		}
		return sandbox;
	});

const OWN = { "okfit.toml": '[bundle]\npath = "okf"\n', "okf/index.md": "# Index\n" };

/** A project with no bundle of its own: one bundle present and one in a checkout that is not mounted. */
const SET = {
	"okfit.toml":
		'[bundles.kit]\npath = "kit"\n\n[checkouts.far]\nrepo = "acme/far"\npath = "far"\n\n[bundles.away]\npath = "far/away"\n',
	"kit/okfit.toml": '[bundle]\nprofile = "none"\n\n[types.Recipe]\ndescription = "How to cook it."\n',
	"kit/index.md": "# Index\n",
};

interface TypesJson {
	readonly types: ReadonlyArray<{ readonly name: string }>;
}

describe("okfit context --type", () => {
	it.effect("prints the named types in full and nothing else, the same entries as the whole context has", () =>
		Effect.gen(function* () {
			const sandbox = yield* projectOf(OWN);
			const whole = yield* runOkfit(["context", "--format", "json"], sandbox);
			const some = yield* runOkfit(["context", "--type", "Module", "--type", "Decision", "--format", "json"], sandbox);
			assert.strictEqual(some.exitCode, 0, some.stderr);
			assert.strictEqual(some.stderr, "");
			const envelope = JSON.parse(some.stdout) as TypesJson;
			assert.deepStrictEqual(Object.keys(envelope), ["schema", "cli_version", "bundle_root", "config_path", "types"]);
			assert.deepStrictEqual(
				envelope.types,
				(JSON.parse(whole.stdout) as TypesJson).types.filter(({ name }) => name === "Decision" || name === "Module"),
			);

			const text = yield* runOkfit(["context", "--type", "Decision"], sandbox);
			assert.strictEqual(text.exitCode, 0, text.stderr);
			assert.match(text.stdout, /^Decision {2}A choice made/);
			assert.match(text.stdout, /\n {4}guidance: \S/);
			assert.match(text.stdout, /\n {4}shape: Context\*, Decision\*/);
			assert.notInclude(text.stdout, "project root:");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("refuses a type the config does not declare, and names the ones it does", () =>
		Effect.gen(function* () {
			const sandbox = yield* projectOf(OWN);
			const result = yield* runOkfit(["context", "--type", "Decison", "--type", "Module"], sandbox);
			assert.strictEqual(result.exitCode, 64);
			assert.strictEqual(result.stdout, "");
			assert.match(result.stderr, /no type "Decison" is declared for this bundle; its types are: .*Decision, /);
			const json = yield* runOkfit(["context", "--type", "Decison", "--format", "json"], sandbox);
			assert.strictEqual(json.exitCode, 64);
			assert.property(JSON.parse(json.stdout), "error");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("refuses --trust and --index-text beside it", () =>
		Effect.gen(function* () {
			const sandbox = yield* projectOf(OWN);
			for (const flag of ["--trust", "--index-text"]) {
				const result = yield* runOkfit(["context", "--type", "Decision", flag], sandbox);
				assert.strictEqual(result.exitCode, 64);
				assert.include(result.stderr, `--type cannot be combined with ${flag}`);
			}
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("in a project with no bundle of its own, asks for --bundle and then answers for that bundle", () =>
		Effect.gen(function* () {
			const sandbox = yield* projectOf(SET);
			const unnamed = yield* runOkfit(["context", "--type", "Recipe"], sandbox);
			assert.strictEqual(unnamed.exitCode, 64);
			assert.include(unnamed.stderr, "name one with --bundle: kit, away");

			const named = yield* runOkfit(["context", "--type", "Recipe", "--bundle", "kit"], sandbox);
			assert.strictEqual(named.exitCode, 0, named.stderr);
			assert.match(named.stdout, /^Recipe {2}How to cook it\./);

			const away = yield* runOkfit(["context", "--type", "Recipe", "--bundle", "away"], sandbox);
			assert.strictEqual(away.exitCode, 64);
			assert.include(away.stderr, "not mounted");
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});
