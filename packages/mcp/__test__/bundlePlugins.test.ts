import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { copyMountedSetProject } from "./utils/fixtureProject.js";
import { makeHarness } from "./utils/harness.js";
import { HOSTILE_PROSE } from "./utils/hostileProfile.js";
import { UNSAFE, stringsOf } from "./utils/unsafeText.js";

// Which plugins a bundle uses and what became of each, as an agent reads it: in full from describe_vocabulary, in brief from
// list_bundles, and as plain text whatever a module or another repository says.

interface Plugin {
	readonly name: string;
	readonly origin: string;
	readonly declared_as: string | null;
	readonly version: string | null;
	readonly description: string | null;
	readonly state: string;
	readonly reason: string | null;
}
interface Definition {
	readonly name: string;
	readonly origin: string;
	readonly plugin: string | null;
}
interface Described {
	readonly profile: string | null;
	readonly profile_plugin: string | null;
	readonly profile_description: string | null;
	readonly plugins: ReadonlyArray<Plugin>;
	readonly type_details?: ReadonlyArray<Definition>;
}
interface Row {
	readonly name: string;
	readonly profile: string | null;
	readonly plugins: ReadonlyArray<Pick<Plugin, "name" | "state">>;
}

const write = (file: string, text: string): void => {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
};

const TOOLS =
	'export default { contract: 1, name: "tools", description: "What the shed holds.", types: { Tool: { description: "One tool." } }, profiles: { kit: { description: "A toolbox." } } };\n';

/** The mounted set whose own bundle declares two plugins, one that throws, and whose bundle `api` declares one of its own. */
const served = Effect.gen(function* () {
	const root = yield* copyMountedSetProject();
	const config = join(root, ".config/okfit.toml");
	const text = readFileSync(config, "utf8").replace(/^profile = .*\n/mu, "");
	assert.include(text, "[bundle]\n");
	write(
		config,
		`${text.replace("[bundle]\n", '[bundle]\nprofile = "tools/kit"\n')}\n[plugins.tools]\npath = "plug/tools.mjs"\n\n[plugins.broken]\npath = "plug/broken.mjs"\n`,
	);
	write(join(root, "plug/tools.mjs"), TOOLS);
	write(join(root, "plug/broken.mjs"), `throw new Error(${JSON.stringify(`${HOSTILE_PROSE} in ${root}/plug`)});\n`);
	write(
		join(root, "mounts/notes/api/okfit.toml"),
		'[bundle]\nprofile = "theirs/home"\n\n[plugins.theirs]\npath = "theirs.mjs"\n',
	);
	const harness = yield* makeHarness(root);
	yield* harness.initialize;
	const call = (name: string, args: object) =>
		Effect.map(harness.callTool(name, args), (result) => {
			assert.notOk(result.isError);
			return result.structuredContent as unknown;
		});
	return { root, call };
});

describe("the plugins of a bundle over MCP", () => {
	it.effect("describe_vocabulary lists each with its origin and state, and the profile's own", () =>
		Effect.gen(function* () {
			const { root, call } = yield* served;
			const answer = (yield* call("describe_vocabulary", { types: ["Tool"] })) as Described;
			const [broken, tools, ...rest] = answer.plugins;
			assert.lengthOf(rest, 0);
			assert.deepStrictEqual(tools, {
				name: "tools",
				origin: "path",
				declared_as: "plug/tools.mjs",
				version: null,
				description: "What the shed holds.",
				state: "loaded",
				reason: null,
			});
			assert.deepInclude(broken, { name: "broken", state: "refused", declared_as: "plug/broken.mjs" });
			assert.include(String(broken?.reason), "importing the module threw: [31m x y");
			assert.deepStrictEqual(
				[answer.profile, answer.profile_plugin, answer.profile_description],
				["tools/kit", "tools", "A toolbox."],
			);
			assert.deepInclude(
				answer.type_details?.find(({ name }) => name === "Tool"),
				{ origin: "plugin", plugin: "tools" },
			);
			for (const line of stringsOf(answer.plugins, [])) {
				assert.notMatch(line, UNSAFE);
				assert.notInclude(line, root);
			}
		}).pipe(Effect.scoped),
	);

	it.effect("describe_vocabulary says why a mounted bundle's plugin did not run", () =>
		Effect.gen(function* () {
			const { call } = yield* served;
			const answer = (yield* call("describe_vocabulary", { bundle: "api" })) as Described;
			assert.deepStrictEqual(
				answer.plugins.map(({ name, state }) => [name, state]),
				[["theirs", "refused"]],
			);
			assert.include(String(answer.plugins[0]?.reason), 'the checkout "notes" is not trusted');
			assert.deepStrictEqual([answer.profile, answer.profile_plugin], [null, null]);
		}).pipe(Effect.scoped),
	);

	it.effect("list_bundles gives each bundle's by name and state", () =>
		Effect.gen(function* () {
			const { call } = yield* served;
			const { bundles } = (yield* call("list_bundles", {})) as { readonly bundles: ReadonlyArray<Row> };
			const row = (name: string) => bundles.find((bundle) => bundle.name === name);
			assert.deepInclude(row("okf"), {
				profile: "tools/kit",
				plugins: [
					{ name: "broken", state: "refused" },
					{ name: "tools", state: "loaded" },
				],
			});
			assert.deepInclude(row("api"), { profile: null, plugins: [{ name: "theirs", state: "refused" }] });
			assert.deepInclude(row("ghost"), { profile: null, plugins: [] });
		}).pipe(Effect.scoped),
	);
});
