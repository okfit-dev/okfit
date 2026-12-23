import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { ConceptsResult } from "../../src/features/concepts.js";
import { CONCEPTS_REQUEST } from "../../src/features/concepts.js";
import { request } from "../utils/harness.js";
import { makeSetHarness } from "../utils/setHarness.js";

/** Which bundle each `okfit/concepts` entry is, over the `mounted-set` fixture. */
describe("okfit/concepts over a bundle set", () => {
	it.live(
		"names each bundle, marks the project's own and gives a bundle in a read checkout read access",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarness;
				const { bundles } = yield* request<ConceptsResult>(h.client, CONCEPTS_REQUEST, {});
				assert.deepStrictEqual(
					bundles.map(({ rootUri, name, own, access }) => ({ rootUri, name, own, access })),
					[
						{ rootUri: h.uriOf("mounts/knowledge/infra"), name: "infra", own: false, access: "read" },
						{ rootUri: h.uriOf("mounts/notes/api"), name: "api", own: false, access: "read-write" },
						{ rootUri: h.uriOf("okf"), name: "okf", own: true, access: "read-write" },
					],
				);
			}).pipe(Effect.scoped),
		30_000,
	);
});
