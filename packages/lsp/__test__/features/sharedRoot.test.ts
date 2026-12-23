import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { BundlesResult } from "../../src/features/bundles.js";
import { BUNDLES_REQUEST } from "../../src/features/bundles.js";
import type { BundleChangedParams, ConceptsResult } from "../../src/features/concepts.js";
import { BUNDLE_CHANGED_NOTIFICATION, CONCEPTS_REQUEST } from "../../src/features/concepts.js";
import { request } from "../utils/harness.js";
import { makeSetHarnessWith } from "../utils/setHarness.js";

/** Makes the checkout `mounts/knowledge` a project of its own, whose own bundle is the `infra` the outer project mounts. */
const ownProject = (root: string) =>
	Effect.promise(() =>
		writeFile(join(root, "mounts/knowledge/.okfit.toml"), '[bundle]\npath = "infra"\nprofile = "none"\n'),
	);

/**
 * A window that holds a project and, as a folder of its own, a checkout the project mounts. The two folders disagree on
 * whose bundle `infra` is, and share its one session: a client that asks again after each change must come to rest.
 */
describe("a bundle that is one folder's own and another folder's mount", () => {
	for (const folders of [
		["", "mounts/knowledge"],
		["mounts/knowledge", ""],
	]) {
		it.live(
			`settles after its first load, whatever is asked again (folders ${JSON.stringify(folders)})`,
			() =>
				Effect.gen(function* () {
					const h = yield* makeSetHarnessWith({ folders, prepare: ownProject });
					const rounds: Array<ReadonlyArray<readonly [string, boolean, string]>> = [];
					for (let round = 0; round < 5; round++) {
						const { bundles } = yield* request<ConceptsResult>(h.client, CONCEPTS_REQUEST, {});
						rounds.push(bundles.map(({ name, own, access }) => [name, own, access] as const));
						yield* request<BundlesResult>(h.client, BUNDLES_REQUEST, {});
					}
					// `shutdown` answers once every scheduled revalidate has run, so the count is final.
					yield* request(h.client, "shutdown", undefined);
					const changes = (yield* h.pollNotifications)
						.filter((notification) => notification.method === BUNDLE_CHANGED_NOTIFICATION)
						.map((notification) => notification.params as BundleChangedParams);
					assert.sameDeepMembers(
						changes,
						["okf", "mounts/knowledge/infra", "mounts/notes/api"].map((root) => ({
							rootUri: h.uriOf(root),
							reason: "revalidated" as const,
						})),
					);
					// The narrowest of what the folders say, like the access: another repository's text is never taken as the user's own.
					for (const round of rounds) {
						assert.sameDeepMembers(
							[...round],
							[
								["infra", false, "read"],
								["api", false, "read-write"],
								["okf", true, "read-write"],
							],
						);
					}
				}).pipe(Effect.scoped),
			30_000,
		);
	}
});
