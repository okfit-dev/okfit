import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { BUNDLES_REQUEST } from "../../src/features/bundles.js";
import type { ClientCapabilities } from "../../src/protocol/types.js";
import type { Published } from "../utils/harness.js";
import { notify, request } from "../utils/harness.js";
import { WATCHING_CLIENT } from "../utils/pathProfile.js";
import type { SetHarness } from "../utils/setHarness.js";
import { makeSetHarnessWith } from "../utils/setHarness.js";

// A settle writes the in-flight record outside the editor, so its finding must follow the file with no restart.

const CONFIG = ".config/okfit.toml";
const NOTES = "mounts/notes";
const RECORD = `${NOTES}/.git/okfit-submit.json`;
const COMMIT = "a".repeat(40);
const MOVE = "an earlier update's checkout move for fix-a in notes (#7) is unfinished; run okfit bundles settle notes";

const entry = (localCommit: string) => ({
	topic: "fix-a",
	branch: "okf/fix-a",
	pr: 7,
	localCommit,
	paths: [],
	submittedAt: "2026-12-01T00:00:00Z",
	pushedCommit: COMMIT,
	state: "open",
	reason: null,
	conflictPaths: [],
	repairs: 0,
	requeues: 0,
});
const record = (entries: ReadonlyArray<unknown>, retired: ReadonlyArray<unknown> = []) =>
	JSON.stringify({ version: 2, entries, conflicted: [], retired, built: [] });
const UNFINISHED = record([entry("")], [{ topic: "fix-a", commit: COMMIT }]);
/** What a settle that finished the move leaves: the pull request is only open. */
const FINISHED = record([entry(COMMIT)]);

const write = async (root: string, relative: string, text: string) => {
	await mkdir(dirname(join(root, relative)), { recursive: true });
	await writeFile(join(root, relative), text);
};
const writeRecord = (h: SetHarness, text: string) => Effect.promise(() => write(h.root, RECORD, text));

/** The fixture's `notes` made a clone okfit submits from; `text` is its record, none when absent. */
const submitting = (text?: string) => (root: string) =>
	Effect.promise(async () => {
		const config = await readFile(join(root, CONFIG), "utf8");
		const at = config.indexOf("[checkouts.notes]");
		await write(root, CONFIG, config.slice(0, at) + config.slice(at).replace('"path"', '"clone"'));
		await write(root, `${NOTES}/okfit.toml`, "[contribute]\n");
		await write(root, `${NOTES}/.git/HEAD`, "ref: refs/heads/main\n");
		if (text !== undefined) await write(root, RECORD, text);
	});

const start = (text?: string, clientCapabilities: ClientCapabilities = {}) =>
	makeSetHarnessWith({ prepare: submitting(text), clientCapabilities });

const unsettled = (published: Published) =>
	published.diagnostics.filter((diagnostic) => diagnostic.code === "checkout-unsettled");

/** The publish of the project's config file that holds `count` of the findings. */
const configWith = (h: SetHarness, count: number) =>
	h.drainUntil((published) => published.uri === h.uriOf(CONFIG) && unsettled(published).length === count, "20 seconds");

describe("checkout-unsettled in the editor", () => {
	it.live(
		"is on the checkout's table of the config file, and goes when settle writes the record, no document open",
		() =>
			Effect.gen(function* () {
				const h = yield* start(UNFINISHED);
				// What the extension asks for its bundles view: the folder's set is resolved for it.
				yield* request(h.client, BUNDLES_REQUEST, {});
				const shown = unsettled(yield* configWith(h, 1));
				assert.strictEqual(shown[0]?.message, MOVE);
				const line = (yield* h.read(CONFIG)).split("\n").indexOf("[checkouts.notes]");
				assert.deepStrictEqual(shown[0]?.range, {
					start: { line, character: 1 },
					end: { line, character: 1 + "checkouts.notes".length },
				});
				yield* writeRecord(h, FINISHED);
				yield* h.watch(RECORD);
				yield* configWith(h, 0);
				// It comes back the same way, and goes when the file itself is removed.
				yield* writeRecord(h, UNFINISHED);
				yield* h.watch(RECORD);
				yield* configWith(h, 1);
				yield* Effect.promise(() => rm(join(h.root, RECORD)));
				yield* h.watch(RECORD);
				yield* configWith(h, 0);
			}).pipe(Effect.scoped),
		60_000,
	);

	it.live(
		"goes on the next save in an editor that sends no event for the record",
		() =>
			Effect.gen(function* () {
				const h = yield* start(UNFINISHED);
				yield* h.open("okf/metrics/churn.md");
				yield* configWith(h, 1);
				yield* writeRecord(h, FINISHED);
				yield* notify(h.client, "textDocument/didSave", { textDocument: { uri: h.uriOf("okf/metrics/churn.md") } });
				yield* configWith(h, 0);
			}).pipe(Effect.scoped),
		60_000,
	);

	it.live(
		"has the client watch the record of the checkout okfit submits from, there or not",
		() =>
			Effect.gen(function* () {
				const h = yield* start(undefined, WATCHING_CLIENT);
				const asked = Promise.withResolvers<ReadonlyArray<string>>();
				h.onServerRequest("client/unregisterCapability", () => null);
				h.onServerRequest<
					{
						readonly registrations: ReadonlyArray<{
							readonly registerOptions: {
								readonly watchers: ReadonlyArray<{
									readonly globPattern: { readonly baseUri: string; readonly pattern: string };
								}>;
							};
						}>;
					},
					null
				>("client/registerCapability", ({ registrations }) => {
					const uris = (registrations[0]?.registerOptions.watchers ?? []).map(
						({ globPattern }) => `${globPattern.baseUri}/${globPattern.pattern}`,
					);
					if (uris.includes(h.uriOf(NOTES))) asked.resolve(uris);
					return null;
				});
				yield* request(h.client, BUNDLES_REQUEST, {});
				const uris = yield* Effect.promise(() => asked.promise);
				assert.deepStrictEqual(
					uris.filter((uri) => uri.endsWith("okfit-submit.json")),
					[h.uriOf(RECORD)],
				);
			}).pipe(Effect.scoped),
		60_000,
	);
});
