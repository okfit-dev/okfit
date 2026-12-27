import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { Hover, Location } from "../../src/protocol/types.js";
import { request } from "../utils/harness.js";
import type { SetHarness } from "../utils/setHarness.js";
import { makeSetHarness, makeSetHarnessWith } from "../utils/setHarness.js";

/** Hover and definition across bundles, over the `mounted-set` fixture: `orders.md` (bundle `api`) references `infra`. */

const ORDERS = "mounts/notes/api/endpoints/orders.md";
const API_ROOT = "mounts/notes/api";
const UPTIME = "mounts/knowledge/infra/metrics/uptime.md";

/** The position of the first `needle` in the file's text, in LSP line and character terms. */
const positionOf = (text: string, needle: string, from = 0) => {
	const offset = text.indexOf(needle, from);
	const before = text.slice(0, offset);
	const lines = before.split("\n");
	return { line: lines.length - 1, character: (lines.at(-1) ?? "").length + 1 };
};

/** The markdown of a hover answer, or the empty string. */
const hoverText = (hover: Hover | null): string => {
	const contents = hover?.contents;
	return typeof contents === "object" && contents !== null && "value" in contents ? String(contents.value) : "";
};

const hoverAt = (h: SetHarness, relative: string, position: { line: number; character: number }) =>
	request<Hover | null>(h.client, "textDocument/hover", { textDocument: { uri: h.uriOf(relative) }, position });

const definitionAt = (h: SetHarness, relative: string, position: { line: number; character: number }) =>
	request<Location | null>(h.client, "textDocument/definition", { textDocument: { uri: h.uriOf(relative) }, position });

describe("references into another bundle", () => {
	it.live(
		"hover on a reference value renders the target's bundle and title",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarness;
				yield* h.open(UPTIME);
				yield* h.open(ORDERS);
				yield* h.loaded(API_ROOT);
				const text = yield* h.read(ORDERS);
				const hover = yield* hoverAt(h, ORDERS, positionOf(text, "shared:metrics/uptime.md"));
				const value = hoverText(hover);
				assert.include(value, "bundle: infra");
				assert.include(value, "Uptime");
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"definition on a body link with a reference lands in the target bundle's file",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarness;
				yield* h.open(UPTIME);
				yield* h.open(ORDERS);
				yield* h.loaded(API_ROOT);
				const text = yield* h.read(ORDERS);
				const location = yield* definitionAt(
					h,
					ORDERS,
					positionOf(text, "shared:metrics/uptime.md", text.indexOf("See ")),
				);
				assert.strictEqual(location?.uri, h.uriOf(UPTIME));
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"hover on a reference into an unmounted bundle answers null",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarness;
				yield* h.open(ORDERS);
				yield* h.loaded(API_ROOT);
				const text = yield* h.read(ORDERS);
				assert.isNull(yield* hoverAt(h, ORDERS, positionOf(text, "phantom:decisions/gone.md")));
			}).pipe(Effect.scoped),
		30_000,
	);
});

describe("a bundle mounted from beside the workspace folder", () => {
	/** The fixture's project moved into `project/`, the one workspace folder, with its checkouts left outside it. */
	const beside = makeSetHarnessWith({
		folders: ["project"],
		prepare: (root) =>
			Effect.promise(async () => {
				await cp(join(root, "okf"), join(root, "project/okf"), { recursive: true });
				await cp(join(root, ".config"), join(root, "project/.config"), { recursive: true });
				const config = join(root, "project/.config/okfit.toml");
				await writeFile(config, (await readFile(config, "utf8")).replaceAll('"mounts/', '"../mounts/'));
			}),
	});

	it.live(
		"is served when one of its pages is opened",
		() =>
			Effect.gen(function* () {
				const h = yield* beside;
				yield* h.open(ORDERS);
				yield* h.loaded(API_ROOT);
				const position = positionOf(yield* h.read(ORDERS), "shared:metrics/uptime.md");
				assert.include(hoverText(yield* hoverAt(h, ORDERS, position)), "bundle: infra");
				assert.strictEqual((yield* definitionAt(h, ORDERS, position))?.uri, h.uriOf(UPTIME));
			}).pipe(Effect.scoped),
		30_000,
	);
});
