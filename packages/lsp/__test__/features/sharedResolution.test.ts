import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { Effect, Layer } from "effect";
import { BUNDLES_REQUEST } from "../../src/features/bundles.js";
import type { BundleChangedParams } from "../../src/features/concepts.js";
import { BUNDLE_CHANGED_NOTIFICATION, CONCEPTS_REQUEST } from "../../src/features/concepts.js";
import { notify, request } from "../utils/harness.js";
import { testPlatform } from "../utils/platform.js";
import type { SetHarness } from "../utils/setHarness.js";
import { makeSetHarnessWith } from "../utils/setHarness.js";

const CONFIG = ".config/okfit.toml";
/** The bundles the `notes` checkout holds besides `api`; with `okf`, `infra` and `api` the folder serves {@link ROOTS}. */
const MORE = ["one", "two", "three", "four", "five"];
const ROOTS = MORE.length + 3;
/** A mounted bundle's own config: only the resolution of the folder reads it, and each one the same number of times. */
const MOUNTED_CONFIG = join("mounts", "notes", "one", "okfit.toml");

const prepare = (root: string) =>
	Effect.promise(async () => {
		for (const name of MORE) {
			const bundle = join(root, "mounts", "notes", name);
			await mkdir(bundle, { recursive: true });
			await writeFile(join(bundle, "okfit.toml"), '[bundle]\nprofile = "none"\n');
			await writeFile(join(bundle, "note.md"), "---\ntype: Note\ntitle: Note\ndescription: One.\n---\n\nText.\n");
		}
		const text = await readFile(join(root, CONFIG), "utf8");
		await writeFile(join(root, CONFIG), text.replace('["api", "broken"]', JSON.stringify(["api", ...MORE])));
	});

/** A server whose every bundle was validated once, and the count of what an event makes it do. */
const settled = Effect.gen(function* () {
	const reads = { count: 0 };
	const h = yield* makeSetHarnessWith({
		prepare,
		platform: Layer.provideMerge(
			MemoryFileSystem.layerFaulty({
				// Declines every call, so each one reads the disk.
				readFile: (path) => {
					if (path.endsWith(MOUNTED_CONFIG)) reads.count++;
					return undefined;
				},
			}),
			testPlatform(),
		),
	});
	yield* request(h.client, CONCEPTS_REQUEST, {});
	yield* h.pollNotifications;
	/** The reads one resolution of the folder makes: a request that resolves it once and validates nothing. */
	reads.count = 0;
	yield* request(h.client, BUNDLES_REQUEST, {});
	const once = reads.count;
	assert.isAbove(once, 0, "control: a resolution of the folder reads the mounted bundle's config");
	/** How many times `event` resolved the folder, and how many revalidates it ran, once `runs` of them are over. */
	const counting = (event: Effect.Effect<unknown>, runs = ROOTS) =>
		Effect.gen(function* () {
			reads.count = 0;
			yield* event;
			for (let run = 0; run < runs; run++) yield* revalidated(h);
			return reads.count / once;
		});
	return { h, counting };
});

const revalidated = (h: SetHarness) =>
	h.nextNotification(
		({ method, params }) =>
			method === BUNDLE_CHANGED_NOTIFICATION && (params as BundleChangedParams).reason === "revalidated",
		"20 seconds",
	);

const write = (h: SetHarness, relative: string, change: (text: string) => string) =>
	Effect.flatMap(h.read(relative), (text) =>
		Effect.promise(() => writeFile(join(h.root, relative), change(text), "utf8")),
	);

describe("a folder that serves several bundles is resolved once for one event (#624)", () => {
	for (const [name, runs, event] of [
		["a watched document", ROOTS, (h) => h.watch("okf/metrics/churn.md")],
		[
			"a watched config file that changed",
			ROOTS,
			(h) =>
				Effect.andThen(
					write(h, CONFIG, (text) => `${text}\n[lint]\nbroken_links = "off"\n`),
					h.watch(CONFIG),
				),
		],
		[
			"a watched config file that does not load",
			ROOTS,
			(h) =>
				Effect.andThen(
					write(h, CONFIG, (text) => `${text}\n[bundle\n`),
					h.watch(CONFIG),
				),
		],
		["a watched config file whose text is the same", ROOTS, (h) => h.watch(CONFIG)],
		[
			"a checkout that went",
			ROOTS - 1,
			(h) =>
				Effect.andThen(
					Effect.promise(() => rm(join(h.root, "mounts", "knowledge"), { recursive: true })),
					h.watch("mounts/knowledge"),
				),
		],
		[
			"a saved document",
			1,
			(h) =>
				notify(h.client, "textDocument/didSave", {
					textDocument: { uri: h.uriOf("mounts/notes/api/endpoints/orders.md") },
				}),
		],
		[
			"the command that validates every bundle again",
			ROOTS,
			(h) => request(h.client, "workspace/executeCommand", { command: "okfit.lsp.revalidate", arguments: [] }),
		],
	] as const satisfies ReadonlyArray<readonly [string, number, (h: SetHarness) => Effect.Effect<unknown>]>) {
		it.live(
			name,
			() =>
				Effect.gen(function* () {
					const { h, counting } = yield* settled;
					assert.strictEqual(yield* counting(event(h), runs), 1);
					// And again: what the first event read is no answer to the second.
					if (name === "a watched document") assert.strictEqual(yield* counting(event(h), runs), 1);
				}).pipe(Effect.scoped),
			30_000,
		);
	}
});
