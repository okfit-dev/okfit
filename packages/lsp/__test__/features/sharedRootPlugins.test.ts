import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { Effect } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import { BUNDLES_REQUEST } from "../../src/features/bundles.js";
import { CONCEPTS_REQUEST } from "../../src/features/concepts.js";
import type { Published } from "../utils/harness.js";
import { notify, request } from "../utils/harness.js";
import { MODULE_MARKER, WATCHING_CLIENT, loadsOf, moduleText, rewrite, uniqueKey } from "../utils/pathPlugin.js";
import type { SetHarness } from "../utils/setHarness.js";
import { makeSetHarnessWith } from "../utils/setHarness.js";

// A mounted bundle that declares a plugin, in a window that also has the checkout open as a folder of its own: the plugin
// runs only when no folder that serves the bundle keeps it out, whichever folder comes first and whoever's own bundle it is.

const KNOWLEDGE = "mounts/knowledge";
const INFRA = `${KNOWLEDGE}/infra`;
const PROJECT = ".config/okfit.toml";
const CONCEPT = `${INFRA}/decisions/shared.md`;
/** The one finding of the plugin's check. */
const NOTE = "wp/note";
const ORDERS = [
	["", KNOWLEDGE],
	[KNOWLEDGE, ""],
] as const;

interface Allows {
	/** The project's `load_plugins`. */
	readonly loadPlugins?: boolean;
	/** The project's `trusted` on the checkout. */
	readonly trusted?: boolean;
	/** The module the bundle's config names: one that is not there does not load in any folder. */
	readonly module?: string;
}

/** The project's config with `allows` in it, over the text the fixture has. */
const configOf = (fixture: string, { loadPlugins = true, trusted = true }: Allows): string => {
	const mounted = `path = "${KNOWLEDGE}"\n`;
	assert.include(fixture, mounted);
	return `load_plugins = ${loadPlugins}\n${fixture.replace(mounted, `${mounted}trusted = ${trusted}\n`)}`;
};

const start = (folders: ReadonlyArray<string>, allows: Allows) =>
	Effect.gen(function* () {
		const key = uniqueKey();
		let fixture = "";
		const h = yield* makeSetHarnessWith({
			folders,
			clientCapabilities: WATCHING_CLIENT,
			prepare: (root) =>
				Effect.promise(async () => {
					const plug = join(root, INFRA, "plug");
					await mkdir(join(root, ".git"));
					await mkdir(join(root, KNOWLEDGE, ".git"));
					await mkdir(plug);
					await writeFile(join(plug, "wp.js"), moduleText(key, "a decision", "Decision"));
					await writeFile(join(plug, "package.json"), MODULE_MARKER);
					await writeFile(
						join(root, INFRA, "okfit.toml"),
						`[bundle]\nprofile = "none"\n\n[plugins.wp]\npath = "plug/${allows.module ?? "wp.js"}"\n`,
					);
					await writeFile(
						join(root, KNOWLEDGE, "okfit.toml"),
						'[bundle]\npath = "infra"\nprofile = "none"\n\n[plugins.wp]\npath = "infra/plug/wp.js"\n',
					);
					const project = join(root, PROJECT);
					fixture = await readFile(project, "utf8");
					await writeFile(project, configOf(fixture, allows));
				}),
		});
		h.onServerRequest("client/registerCapability", () => null);
		h.onServerRequest("client/unregisterCapability", () => null);
		yield* request(h.client, CONCEPTS_REQUEST, {});
		yield* h.open(CONCEPT);
		return { h, key, fixture };
	});

/** Asks what a client asks again and again, then waits for all that was scheduled: the last publish of every file. */
const settled = (h: SetHarness) =>
	Effect.gen(function* () {
		for (let round = 0; round < 3; round++) {
			yield* request(h.client, CONCEPTS_REQUEST, {});
			yield* request(h.client, BUNDLES_REQUEST, {});
		}
		yield* request(h.client, "shutdown", undefined);
		return new Map((yield* h.pollPublished).map((published) => [published.uri, published.diagnostics]));
	});

const ran = (diagnostics: Published["diagnostics"] | undefined) =>
	(diagnostics ?? []).some((diagnostic) => diagnostic.code === NOTE);

/** What a window says of the plugin that did not run, on the bundle's config. */
const heldIn = (h: SetHarness, published: ReadonlyMap<string, Published["diagnostics"]>) =>
	(published.get(h.uriOf(`${INFRA}/okfit.toml`)) ?? [])
		.filter((diagnostic) => diagnostic.code === "plugin-not-loaded")
		.map((diagnostic) => diagnostic.message);

describe("the plugin of a bundle that is one folder's own and another folder's mount", () => {
	const cases: ReadonlyArray<{
		readonly name: string;
		readonly allows: Allows;
		readonly held?: string;
	}> = [
		{ name: "the project does not trust the checkout", allows: { trusted: false }, held: "is not trusted" },
		{ name: "the project says load_plugins = false", allows: { loadPlugins: false }, held: "load_plugins is false" },
		{ name: "both allow it", allows: {} },
	];
	for (const folders of ORDERS) {
		it.live(
			`does not run when its module does not load (folders ${JSON.stringify(folders)})`,
			() =>
				Effect.gen(function* () {
					const { h } = yield* start(folders, { module: "missing.js" });
					const published = yield* settled(h);
					assert.isFalse(ran(published.get(h.uriOf(CONCEPT))));
					assert.include(
						(published.get(h.uriOf(`${INFRA}/okfit.toml`)) ?? []).map((diagnostic) => diagnostic.code),
						"plugin-unloadable",
					);
				}).pipe(Effect.scoped),
			60_000,
		);
	}
	for (const folders of ORDERS) {
		const order = JSON.stringify(folders);
		for (const { name, allows, held } of cases) {
			it.live(
				`${held === undefined ? "runs" : "is held"} when ${name} (folders ${order})`,
				() =>
					Effect.gen(function* () {
						const { h, key } = yield* start(folders, allows);
						const published = yield* settled(h);
						assert.strictEqual(ran(published.get(h.uriOf(CONCEPT))), held === undefined);
						const said = heldIn(h, published);
						assert.lengthOf(said, held === undefined ? 0 : 1);
						if (held !== undefined) assert.include(said[0], held);
						// The known limit: a folder that runs the plugin imports the module for its own resolution all the same.
						assert.strictEqual(loadsOf(key), 1);
					}).pipe(Effect.scoped),
				60_000,
			);
		}

		it.live(
			`follows the trust of the checkout, taken away and given again while the editor is open (folders ${order})`,
			() =>
				Effect.gen(function* () {
					const { h, fixture } = yield* start(folders, {});
					const until = (expected: boolean) =>
						h.drainUntil(
							(published) => published.uri === h.uriOf(CONCEPT) && ran(published.diagnostics) === expected,
							"20 seconds",
						);
					const flip = (allows: Allows) =>
						Effect.gen(function* () {
							const file = join(h.root, PROJECT);
							yield* rewrite(file, configOf(fixture, allows));
							yield* notify(h.client, "workspace/didChangeWatchedFiles", {
								changes: [{ uri: LspUri.fromPath(file, URI_OPTIONS), type: 2 }],
							});
						});
					yield* until(true);
					for (const off of [{ trusted: false }, { loadPlugins: false }]) {
						yield* flip(off);
						yield* until(false);
						yield* flip({});
						yield* until(true);
					}
					yield* flip({ trusted: false });
					yield* until(false);
					// It stays so, whatever is asked again.
					const published = yield* settled(h);
					const last = published.get(h.uriOf(CONCEPT));
					if (last !== undefined) assert.isFalse(ran(last));
				}).pipe(Effect.scoped),
			60_000,
		);
	}
});
