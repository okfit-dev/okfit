import { rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { Effect } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import type { BundlesResult } from "../../src/features/bundles.js";
import { BUNDLES_REQUEST } from "../../src/features/bundles.js";
import type { BundleChangedParams } from "../../src/features/concepts.js";
import { BUNDLE_CHANGED_NOTIFICATION, CONCEPTS_REQUEST } from "../../src/features/concepts.js";
import { request } from "../utils/harness.js";
import { WATCHING_CLIENT } from "../utils/pathProfile.js";
import type { SetHarness } from "../utils/setHarness.js";
import { makeSetHarnessWith } from "../utils/setHarness.js";

/** The checkout `mounts/knowledge` (bundle `infra`) is beside the project until {@link mount} moves it in. */
const KNOWLEDGE = "mounts/knowledge";
const ASIDE = "aside";

const mount = (h: SetHarness) => Effect.promise(() => rename(join(h.root, ASIDE), join(h.root, KNOWLEDGE)));
const unmounted = (root: string) => Effect.promise(() => rename(join(root, KNOWLEDGE), join(root, ASIDE)));

/**
 * The `set` notifications received since the last call. `shutdown` answers only once every message sent before it has been
 * handled and every revalidate has settled, so nothing more can come: no wait, and the count is final.
 */
const setChangesAtShutdown = (h: SetHarness) =>
	Effect.gen(function* () {
		yield* request(h.client, "shutdown", undefined);
		return (yield* h.pollNotifications)
			.filter((notification) => notification.method === BUNDLE_CHANGED_NOTIFICATION)
			.map((notification) => notification.params as BundleChangedParams)
			.filter((params) => params.reason === "set");
	});

const stateOf = (h: SetHarness, name: string) =>
	Effect.map(
		request<BundlesResult>(h.client, BUNDLES_REQUEST, {}),
		(result) => result.bundles.find((bundle) => bundle.name === name)?.state,
	);

const folderUri = (h: SetHarness) => LspUri.fromPath(h.root, URI_OPTIONS);

describe("okfit/bundleChanged with the reason set", () => {
	it.live(
		"is sent once when a checkout directory appears in a watched folder",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith({ prepare: unmounted });
				assert.strictEqual(yield* stateOf(h, "infra"), "not-mounted");
				yield* mount(h);
				// The directory itself, then the files in it: what a clone or a move is seen as.
				yield* h.watch(KNOWLEDGE);
				yield* h.watch(`${KNOWLEDGE}/infra/decisions/shared.md`, `${KNOWLEDGE}/infra/okfit.toml`);
				assert.deepStrictEqual(yield* setChangesAtShutdown(h), [{ rootUri: folderUri(h), reason: "set" }]);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"is sent once when a checkout directory goes, with the bundle's own dropped",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith();
				yield* request(h.client, CONCEPTS_REQUEST, {});
				assert.strictEqual(yield* stateOf(h, "infra"), "present");
				yield* h.pollNotifications;
				yield* Effect.promise(() => rm(join(h.root, KNOWLEDGE), { recursive: true }));
				yield* h.watch(KNOWLEDGE);
				yield* request(h.client, "shutdown", undefined);
				const changes = (yield* h.pollNotifications)
					.filter((notification) => notification.method === BUNDLE_CHANGED_NOTIFICATION)
					.map((notification) => notification.params as BundleChangedParams);
				assert.deepStrictEqual(
					changes.filter((change) => change.reason === "set"),
					[{ rootUri: folderUri(h), reason: "set" }],
				);
				assert.deepStrictEqual(
					changes.filter((change) => change.reason === "dropped"),
					[{ rootUri: h.uriOf(`${KNOWLEDGE}/infra`), reason: "dropped" }],
				);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"is sent once when a parent of the checkouts goes, with each bundle under it dropped once",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith();
				yield* request(h.client, CONCEPTS_REQUEST, {});
				yield* h.pollNotifications;
				yield* Effect.promise(() => rm(join(h.root, "mounts"), { recursive: true }));
				yield* h.watch("mounts");
				yield* request(h.client, "shutdown", undefined);
				const changes = (yield* h.pollNotifications)
					.filter((notification) => notification.method === BUNDLE_CHANGED_NOTIFICATION)
					.map((notification) => notification.params as BundleChangedParams)
					.filter((change) => change.reason !== "revalidated");
				assert.sameDeepMembers(changes, [
					{ rootUri: folderUri(h), reason: "set" },
					{ rootUri: h.uriOf(`${KNOWLEDGE}/infra`), reason: "dropped" },
					{ rootUri: h.uriOf("mounts/notes/api"), reason: "dropped" },
				]);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"is sent once when the config declares one more bundle, not mounted",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith();
				yield* stateOf(h, "infra");
				const config = ".config/okfit.toml";
				const text = yield* h.read(config);
				yield* Effect.promise(() => writeFile(join(h.root, config), `${text}\n[bundles.later]\npath = "later"\n`));
				yield* h.watch(config);
				assert.strictEqual((yield* setChangesAtShutdown(h)).length, 1);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"is not sent for the first resolution, an edit, or an event that changes no bundle's presence",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith();
				yield* request(h.client, CONCEPTS_REQUEST, {});
				yield* h.open("okf/metrics/churn.md");
				yield* h.watch("okf/metrics/churn.md", `${KNOWLEDGE}/infra/metrics/uptime.md`, `${KNOWLEDGE}/ghost/a.md`);
				assert.deepStrictEqual(yield* setChangesAtShutdown(h), []);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"has the client watch every declared checkout and mounted bundle, there or not, and the directories above them",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith({ clientCapabilities: WATCHING_CLIENT, prepare: unmounted });
				const { promise: asked, resolve } = Promise.withResolvers<ReadonlyArray<string>>();
				h.onServerRequest("client/unregisterCapability", () => null);
				h.onServerRequest<
					{
						registrations: ReadonlyArray<{
							registerOptions: { watchers: ReadonlyArray<{ globPattern: { baseUri: string; pattern: string } }> };
						}>;
					},
					null
				>("client/registerCapability", ({ registrations }) => {
					const watched = (registrations[0]?.registerOptions.watchers ?? []).map(
						({ globPattern }) => `${globPattern.baseUri}/${globPattern.pattern}`,
					);
					if (watched.some((uri) => uri.startsWith(folderUri(h)))) resolve(watched);
					return null;
				});
				yield* stateOf(h, "infra");
				const watched = yield* Effect.promise(() => asked);
				assert.sameMembers(
					watched.filter((uri) => uri.startsWith(folderUri(h))),
					[
						"mounts",
						KNOWLEDGE,
						`${KNOWLEDGE}/infra`,
						`${KNOWLEDGE}/ghost`,
						"mounts/notes",
						"mounts/notes/api",
						"mounts/notes/broken",
					].map(h.uriOf),
				);
			}).pipe(Effect.scoped),
		30_000,
	);
});
