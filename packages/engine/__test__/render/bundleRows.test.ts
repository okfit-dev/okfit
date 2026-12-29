import { fileURLToPath } from "node:url";
import { assert, describe, it } from "@effect/vitest";
import { Bundle } from "@okfit/core";
import { Effect, Option } from "effect";
import { buildConfigLayer } from "../../src/config/layer.js";
import { resolveProjectConfig } from "../../src/config/resolve.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { bundleRows } from "../../src/render/bundleRows.js";
import { testEnv } from "../utils/configEnv.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { setAt, writeTree } from "../utils/set.js";
import { own } from "../utils/setGraph.js";

/** The MCP server's `mounted-set` fixture, read in place and never written: the set `list_bundles` is tested over. */
const MOUNTED_SET = fileURLToPath(new URL("../../../mcp/__test__/fixtures/mounted-set", import.meta.url));

const mountedSet = Effect.gen(function* () {
	const explicit = Option.none<string>();
	const resolved = yield* resolveProjectConfig({
		pathArg: Option.none(),
		explicitConfigPath: explicit,
		cwd: MOUNTED_SET,
	}).pipe(Effect.provide(buildConfigLayer({ explicitConfigPath: explicit, discoveryCwd: MOUNTED_SET })));
	return yield* resolveBundleSet(resolved);
}).pipe(Effect.provide(testEnv), Effect.orDie);

const base = {
	declared_in: "project",
	purpose: null,
	description: null,
	okf_version: null,
	profile: null,
	plugins: [],
};

/** What `list_bundles` answered over the fixture before the rows moved here, each with whether it is the project's own. */
const EXPECTED = [
	{ ...base, name: "okf", path: "okf", own: true, access: "read-write", state: "present", concepts: 10 },
	{
		...base,
		name: "infra",
		path: "mounts/knowledge/infra",
		own: false,
		access: "read",
		state: "present",
		concepts: 2,
		read_only_by: ["knowledge"],
	},
	{
		...base,
		name: "ghost",
		path: "mounts/knowledge/ghost",
		own: false,
		access: "read",
		state: "not-mounted",
		reason: "nothing is at its path",
		concepts: null,
		read_only_by: ["knowledge"],
	},
	{ ...base, name: "api", path: "mounts/notes/api", own: false, access: "read-write", state: "present", concepts: 2 },
	{
		...base,
		name: "broken",
		path: "mounts/notes/broken",
		own: false,
		// Its own config cannot be read and may say so, so it is held read-only.
		access: "read",
		read_only_by: ["okfit.toml"],
		state: "invalid",
		concepts: null,
	},
];

describe("bundleRows", () => {
	it.effect("answers list_bundles' rows over the mounted-set fixture, in declaration order", () =>
		Effect.gen(function* () {
			const rows = yield* bundleRows(yield* mountedSet);
			assert.deepStrictEqual<unknown>(rows, EXPECTED);
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("answers purpose and description as they were written, unclean", () =>
		withDir("okfit-rows-", (dir) =>
			Effect.gen(function* () {
				const hostile = `a\nb${String.fromCodePoint(0x202e)}c`;
				yield* writeTree(dir, {
					"okfit.toml": `[bundle]\npath = "okf"\n[checkouts.pat]\nrepo = "o/pat"\npath = "pat"\nbundles = ["kit"]\npurpose = ${JSON.stringify(hostile)}\n`,
					"okf/index.md": "# Index\n",
					"pat/kit/okfit.toml": own(),
					"pat/kit/index.md": `---\ndescription: ${JSON.stringify(hostile)}\n---\n\n# Index\n`,
				});
				const kit = (yield* bundleRows(yield* setAt(dir)).pipe(Effect.provide(TestPlatform)))[1];
				assert.strictEqual(kit?.purpose, hostile);
				assert.strictEqual(kit?.description, hostile);
			}),
		),
	);

	it.effect("a present bundle that cannot be loaded is a row with no concept count", () =>
		Effect.gen(function* () {
			const rows = yield* bundleRows(yield* mountedSet, {
				load: (entry) =>
					entry.name === "infra" ? Effect.succeed(Option.none()) : Effect.option(Bundle.load({ root: entry.root })),
			});
			assert.deepStrictEqual(
				rows.map((row) => [row.name, row.state, row.concepts]),
				[
					["okf", "present", 10],
					["infra", "present", null],
					["ghost", "not-mounted", null],
					["api", "present", 2],
					["broken", "invalid", null],
				],
			);
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a bundle that fails to load from disk carries the reason as it was raised, and no other row does", () =>
		withDir("okfit-rows-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\n',
					"okf/index.md": "# Index\n",
					[`okf/${"d/".repeat(260)}x.md`]: "x\n",
				});
				const set = yield* setAt(dir);
				const failure = yield* Effect.flip(Bundle.load({ root: `${dir}/okf` }));
				const [row] = yield* bundleRows(set);
				assert.strictEqual(row?.concepts, null);
				assert.strictEqual(row?.error, failure.message);
				for (const other of yield* bundleRows(yield* mountedSet)) assert.notProperty(other, "error");
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("asks its loader only for the bundles that are present", () =>
		Effect.gen(function* () {
			const asked: Array<string> = [];
			yield* bundleRows(yield* mountedSet, {
				load: (entry) =>
					Effect.sync(() => {
						asked.push(entry.name);
						return Option.none();
					}),
			});
			assert.deepStrictEqual(asked, ["okf", "infra", "api"]);
		}).pipe(Effect.provide(TestPlatform)),
	);
});
