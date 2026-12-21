import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { testPlatformWithReadHook } from "../utils/platform.js";
import { makeSetHarnessWith } from "../utils/setHarness.js";

/**
 * A full revalidate loads other bundles only for a bundle that declares `[references]`: the load reads the files of the
 * bundles those references point into, so a bundle with none must cost no read of another bundle. Counted through the
 * filesystem, over the `mounted-set` fixture: `infra` declares no references, `api` declares three into `infra`.
 */

const INFRA = "mounts/knowledge/infra/decisions/shared.md";
const API = "mounts/notes/api/endpoints/orders.md";
const INFRA_ROOT = "mounts/knowledge/infra";
const API_ROOT = "mounts/notes/api";

/** Which files under `marker` the platform was asked to open or read. */
const readsUnder = (reads: ReadonlyArray<string>, marker: string): number =>
	reads.filter((path) => path.includes(`/${marker}/`)).length;

describe("the set load of a full revalidate", () => {
	it.live(
		"reads no other bundle for a bundle with no [references]",
		() =>
			Effect.gen(function* () {
				const reads: Array<string> = [];
				const h = yield* makeSetHarnessWith({ platform: testPlatformWithReadHook((path) => void reads.push(path)) });
				yield* h.open(INFRA);
				yield* h.loaded(INFRA_ROOT);
				assert.isAbove(readsUnder(reads, INFRA_ROOT), 0, "control: the bundle's own files were read");
				assert.strictEqual(readsUnder(reads, API_ROOT), 0);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"reads the other bundles for a bundle that declares [references] (control)",
		() =>
			Effect.gen(function* () {
				const reads: Array<string> = [];
				const h = yield* makeSetHarnessWith({ platform: testPlatformWithReadHook((path) => void reads.push(path)) });
				yield* h.open(API);
				yield* h.loaded(API_ROOT);
				assert.isAbove(readsUnder(reads, INFRA_ROOT), 0);
			}).pipe(Effect.scoped),
		30_000,
	);
});
