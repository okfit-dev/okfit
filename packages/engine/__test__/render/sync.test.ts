import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { PublicationEnvelope, SyncEnvelope, syncEnvelope } from "../../src/render/sync.js";
import type { SyncResult } from "../../src/sync/run.js";
import { ENGINE_VERSION } from "../../src/version.js";

const EMPTY_MODE = { selected: true, written: [], unchanged: [], migrated: [], skipped: [] } as const;

const baseResult: SyncResult = {
	bundleRoot: "/repo/okf",
	dryRun: false,
	generated: { ...EMPTY_MODE, written: ["decisions/x"] },
	index: { ...EMPTY_MODE, unchanged: ["modules/index.md"] },
	log: { ...EMPTY_MODE, written: ["log.md"] },
};

describe("syncEnvelope", () => {
	it.effect("builds a schema-1 envelope with one block per mode, deepStrictEqual", () =>
		Effect.sync(() => {
			const built = syncEnvelope({
				okfitVersion: "0.1.0",
				root: "okf",
				dryRun: false,
				result: baseResult,
			});
			assert.deepStrictEqual(built, {
				schema: 1,
				okfit_version: "0.1.0",
				engine_version: ENGINE_VERSION,
				distribution: null,
				root: "okf",
				dry_run: false,
				exit_code: 0,
				generated: { selected: true, written: ["decisions/x"], unchanged: [], migrated: [], skipped: [] },
				index: { selected: true, written: [], unchanged: ["modules/index.md"], migrated: [], skipped: [] },
				log: { selected: true, written: ["log.md"], unchanged: [], migrated: [], skipped: [] },
			});
		}),
	);

	it.effect("syncEnvelope carries clock_behind only when the result does (#509)", () =>
		Effect.sync(() => {
			const clockBehind = { now: "2026-11-24T10:00:00Z", latest: "2031-01-01T00:00:00Z", concepts: ["a", "b"] };
			const with_ = syncEnvelope({
				okfitVersion: "0.1.0",
				root: "okf",
				dryRun: false,
				result: { ...baseResult, clockBehind },
			});
			assert.deepStrictEqual(with_.clock_behind, clockBehind);
			const encoded = Schema.encodeSync(SyncEnvelope)(with_);
			assert.deepStrictEqual(encoded.clock_behind, clockBehind);
			const without = syncEnvelope({ okfitVersion: "0.1.0", root: "okf", dryRun: false, result: baseResult });
			assert.isFalse("clock_behind" in without);
		}),
	);

	it("marks an unselected mode selected: false with three empty lists", () => {
		const unselected: SyncResult = {
			bundleRoot: "/repo/okf",
			dryRun: false,
			generated: { selected: false, written: [], unchanged: [], migrated: [], skipped: [] },
			index: { ...EMPTY_MODE, unchanged: ["modules/index.md"] },
			log: { selected: false, written: [], unchanged: [], migrated: [], skipped: [] },
		};
		const built = syncEnvelope({ okfitVersion: "0.1.0", root: "okf", dryRun: false, result: unselected });
		assert.deepStrictEqual(built.generated, { selected: false, written: [], unchanged: [], migrated: [], skipped: [] });
		assert.deepStrictEqual(built.log, { selected: false, written: [], unchanged: [], migrated: [], skipped: [] });
		assert.strictEqual(built.index.selected, true);
	});

	it("dry_run true and exit_code always 0, even with skips present", () => {
		const withSkip: SyncResult = {
			bundleRoot: "/repo/okf",
			dryRun: true,
			generated: {
				selected: true,
				written: [],
				unchanged: [],
				migrated: [],
				skipped: [{ id: "decisions/y", reason: "dirty" }],
			},
			index: EMPTY_MODE,
			log: EMPTY_MODE,
		};
		const built = syncEnvelope({ okfitVersion: "0.1.0", root: "okf", dryRun: true, result: withSkip });
		assert.strictEqual(built.dry_run, true);
		assert.strictEqual(built.exit_code, 0);
		assert.deepStrictEqual(built.generated.skipped, [{ id: "decisions/y", reason: "dirty" }]);
	});

	it.effect("Schema.encodeSync(SyncEnvelope) round-trips through Schema.decodeUnknownSync", () =>
		Effect.sync(() => {
			const built = syncEnvelope({ okfitVersion: "0.1.0", root: "okf", dryRun: false, result: baseResult });
			const encoded = Schema.encodeSync(SyncEnvelope)(built);
			const decoded = Schema.decodeUnknownSync(SyncEnvelope)(encoded);
			assert.deepStrictEqual(decoded, built);
		}),
	);

	it.effect("carries engine_version === ENGINE_VERSION and echoes a given distribution", () =>
		Effect.sync(() => {
			const built = syncEnvelope({
				okfitVersion: "0.1.0",
				root: "okf",
				dryRun: false,
				result: baseResult,
				distribution: { name: "@okfit/plugin", version: "0.3.7" },
			});
			assert.strictEqual(built.engine_version, ENGINE_VERSION);
			assert.deepStrictEqual(built.distribution, { name: "@okfit/plugin", version: "0.3.7" });
		}),
	);

	it("with a publication and no result: three unselected modes and the publication member", () => {
		const publication = {
			id: "publications/pr",
			written: true,
			digests: [{ path: "../modules/x.md", body: "a" }],
		};
		const built = syncEnvelope({ okfitVersion: "0.1.0", root: "okf", dryRun: true, publication });
		const unselected = { selected: false, written: [], unchanged: [], migrated: [], skipped: [] };
		assert.deepStrictEqual(built.generated, unselected);
		assert.deepStrictEqual(built.index, unselected);
		assert.deepStrictEqual(built.log, unselected);
		assert.deepStrictEqual(built.publication, publication);
		assert.strictEqual(built.dry_run, true);
		assert.strictEqual(built.exit_code, 0);
		assert.deepStrictEqual(Schema.decodeUnknownSync(SyncEnvelope)(Schema.encodeSync(SyncEnvelope)(built)), built);
	});

	it("a publication's digest row may be stamped, kept for a bundle that is not mounted, or never stamped", () => {
		const publication = {
			id: "publications/pr",
			written: true,
			digests: [
				{ path: "kit:x.md", body: "0123456789abcdef" },
				{ path: "gone:y.md", body: "fedcba9876543210", state: "not-mounted" as const },
				{ path: "gone:z.md", state: "not-mounted" as const },
			],
		};
		assert.deepStrictEqual(Schema.decodeUnknownSync(PublicationEnvelope)(publication), publication);
		assert.throws(() =>
			Schema.decodeUnknownSync(PublicationEnvelope)({ ...publication, digests: [{ path: "x", state: "gone" }] }),
		);
	});

	it("omits the publication key when none is given", () => {
		const built = syncEnvelope({ okfitVersion: "0.1.0", root: "okf", dryRun: false, result: baseResult });
		assert.isFalse("publication" in built);
	});

	it("rejects an unknown skipped[].reason value (contract §9.1: reason is the closed SkipReason)", () => {
		const built = syncEnvelope({
			okfitVersion: "0.1.0",
			root: "okf",
			dryRun: false,
			result: {
				bundleRoot: "/repo/okf",
				dryRun: false,
				generated: {
					selected: true,
					written: [],
					unchanged: [],
					migrated: [],
					skipped: [{ id: "a", reason: "dirty" }],
				},
				index: EMPTY_MODE,
				log: EMPTY_MODE,
			},
		});
		const encoded = Schema.encodeSync(SyncEnvelope)(built);
		const tampered = {
			...encoded,
			generated: { ...encoded.generated, skipped: [{ id: "a", reason: "not-a-reason" }] },
		};
		assert.throws(() => Schema.decodeUnknownSync(SyncEnvelope)(tampered));
	});

	it.effect("round-trips reason symlink-escape through the envelope schema", () =>
		Effect.sync(() => {
			const skipped = [{ id: "index.md", reason: "symlink-escape" }] as const;
			const result: SyncResult = {
				...baseResult,
				index: { ...EMPTY_MODE, skipped },
				log: { ...EMPTY_MODE, skipped: [{ id: "log.md", reason: "symlink-escape" }] },
			};
			const built = syncEnvelope({ okfitVersion: "0.1.0", root: "okf", dryRun: false, result });
			assert.deepStrictEqual(built.index.skipped, skipped);
			assert.strictEqual(built.exit_code, 0);
			const decoded = Schema.decodeUnknownSync(SyncEnvelope)(Schema.encodeSync(SyncEnvelope)(built));
			assert.deepStrictEqual(decoded, built);
			assert.throws(() =>
				Schema.decodeUnknownSync(SyncEnvelope)({
					...Schema.encodeSync(SyncEnvelope)(built),
					index: { ...built.index, skipped: [{ id: "index.md", reason: "symlink-escapes" }] },
				}),
			);
		}),
	);
});
