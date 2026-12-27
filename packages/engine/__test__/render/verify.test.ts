import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Schema } from "effect";
import {
	VerifyBatchEnvelope,
	VerifyEnvelope,
	refusedBatchEnvelope,
	verifyBatchEnvelope,
	verifyEnvelope,
} from "../../src/render/verify.js";
import { ENGINE_VERSION } from "../../src/version.js";

describe("verifyEnvelope", () => {
	it.effect("builds a schema-1 envelope, deepStrictEqual, distribution null by default", () =>
		Effect.sync(() => {
			const built = verifyEnvelope({
				okfitVersion: "0.1.0",
				id: "decisions/x",
				path: "okf/decisions/x.md",
				by: "human:spencer",
				at: "2026-09-16T00:00:00Z",
				dryRun: false,
				notRecorded: [{ value: "gone:a.ts", reason: "not-present" }],
				status: null,
			});
			assert.deepStrictEqual(built, {
				schema: 1,
				okfit_version: "0.1.0",
				engine_version: ENGINE_VERSION,
				distribution: null,
				id: "decisions/x",
				path: "okf/decisions/x.md",
				verified: { by: "human:spencer", at: "2026-09-16T00:00:00Z" },
				status: null,
				not_recorded: [{ value: "gone:a.ts", reason: "not-present" }],
				dry_run: false,
				exit_code: 0,
			});
		}),
	);

	it.effect("carries the prior drift reason as prior_integrity, and omits the key otherwise", () =>
		Effect.sync(() => {
			const base = {
				okfitVersion: "0.1.0",
				id: "decisions/x",
				path: "okf/decisions/x.md",
				by: "human:spencer",
				at: "2026-09-16T00:00:00Z",
				dryRun: false,
				status: null,
				notRecorded: [],
			} as const;
			const drifted = verifyEnvelope({ ...base, priorIntegrity: "content-changed" });
			assert.strictEqual(drifted.prior_integrity, "content-changed");
			assert.deepStrictEqual(
				Schema.decodeUnknownSync(VerifyEnvelope)(Schema.encodeSync(VerifyEnvelope)(drifted)),
				drifted,
			);
			assert.isFalse("prior_integrity" in verifyEnvelope({ ...base, priorIntegrity: null }));
			assert.isFalse("prior_integrity" in verifyEnvelope(base));
		}),
	);

	it.effect("echoes a given distribution unchanged", () =>
		Effect.sync(() => {
			const built = verifyEnvelope({
				okfitVersion: "0.1.0",
				id: "decisions/x",
				path: "okf/decisions/x.md",
				by: "human:spencer",
				at: "2026-09-16T00:00:00Z",
				dryRun: false,
				notRecorded: [{ value: "gone:a.ts", reason: "not-present" }],
				status: null,
				distribution: { name: "@okfit/plugin", version: "0.3.7" },
			});
			assert.deepStrictEqual(built.distribution, { name: "@okfit/plugin", version: "0.3.7" });
		}),
	);

	it.effect("Schema.encodeSync(VerifyEnvelope) round-trips through Schema.decodeUnknownSync", () =>
		Effect.sync(() => {
			const built = verifyEnvelope({
				okfitVersion: "0.1.0",
				id: "decisions/x",
				path: "okf/decisions/x.md",
				by: "human:spencer",
				at: "2026-09-16T00:00:00Z",
				dryRun: true,
				notRecorded: [{ value: "gone:a.ts", reason: "not-present" }],
				status: null,
			});
			const encoded = Schema.encodeSync(VerifyEnvelope)(built);
			const decoded = Schema.decodeUnknownSync(VerifyEnvelope)(encoded);
			assert.deepStrictEqual(decoded, built);
		}),
	);
});

describe("verifyEnvelope status (#185)", () => {
	it.effect("carries the status transition and round-trips through the schema", () =>
		Effect.sync(() => {
			const built = verifyEnvelope({
				okfitVersion: "0.1.0",
				id: "decisions/x",
				path: "okf/decisions/x.md",
				by: "human:spencer",
				at: "2026-09-16T00:00:00Z",
				dryRun: false,
				notRecorded: [{ value: "gone:a.ts", reason: "not-present" }],
				status: { from: "draft", to: "stable" },
			});
			assert.deepStrictEqual(built.status, { from: "draft", to: "stable" });
			const decoded = Schema.decodeUnknownSync(VerifyEnvelope)(Schema.encodeSync(VerifyEnvelope)(built));
			assert.deepStrictEqual(decoded, built);
		}),
	);
});

describe("verifyBatchEnvelope", () => {
	it.effect("builds a schema-1 batch envelope, deepStrictEqual, distribution null by default", () =>
		Effect.sync(() => {
			const built = verifyBatchEnvelope({
				okfitVersion: "0.1.0",
				by: "human:ada",
				at: "2026-09-16T12:00:00Z",
				concepts: [{ id: "decisions/a", path: "okf/decisions/a.md", notRecorded: [] }],
				skipped: [{ id: "decisions/d", reason: "draft" }],
				dryRun: false,
			});
			assert.deepStrictEqual(built, {
				schema: 1,
				okfit_version: "0.1.0",
				engine_version: ENGINE_VERSION,
				distribution: null,
				verified_by: "human:ada",
				verified_at: "2026-09-16T12:00:00Z",
				concepts: [{ id: "decisions/a", path: "okf/decisions/a.md", not_recorded: [] }],
				skipped: [{ id: "decisions/d", reason: "draft" }],
				dry_run: false,
				exit_code: 0,
			});
		}),
	);

	it.effect("echoes a given distribution unchanged", () =>
		Effect.sync(() => {
			const built = verifyBatchEnvelope({
				okfitVersion: "0.1.0",
				by: "human:ada",
				at: "2026-09-16T12:00:00Z",
				concepts: [],
				skipped: [],
				dryRun: false,
				distribution: { name: "@okfit/plugin", version: "0.3.7" },
			});
			assert.deepStrictEqual(built.distribution, { name: "@okfit/plugin", version: "0.3.7" });
		}),
	);

	it.effect("Schema.encodeSync(VerifyBatchEnvelope) round-trips through Schema.decodeUnknownSync", () =>
		Effect.sync(() => {
			const built = verifyBatchEnvelope({
				okfitVersion: "0.1.0",
				by: "human:ada",
				at: "2026-09-16T12:00:00Z",
				concepts: [{ id: "decisions/a", path: "okf/decisions/a.md", notRecorded: [] }],
				skipped: [{ id: "decisions/d", reason: "draft" }],
				dryRun: true,
			});
			const encoded = Schema.encodeSync(VerifyBatchEnvelope)(built);
			const decoded = Schema.decodeUnknownSync(VerifyBatchEnvelope)(encoded);
			assert.deepStrictEqual(decoded, built);
		}),
	);
});

describe("batch envelope over several bundles", () => {
	const input = {
		okfitVersion: "0.1.0",
		by: "human:ada",
		at: "2026-09-16T12:00:00Z",
		concepts: [{ id: "decisions/a", path: "okf/decisions/a.md", notRecorded: [] }],
		skipped: [],
		dryRun: false,
	} as const;

	it.effect("without bundle the envelope is unchanged", () =>
		Effect.sync(() => {
			const built = verifyBatchEnvelope(input);
			assert.strictEqual(
				JSON.stringify(Schema.encodeSync(VerifyBatchEnvelope)(built)),
				JSON.stringify({
					schema: 1,
					okfit_version: "0.1.0",
					engine_version: ENGINE_VERSION,
					distribution: null,
					verified_by: "human:ada",
					verified_at: "2026-09-16T12:00:00Z",
					concepts: [{ id: "decisions/a", path: "okf/decisions/a.md", not_recorded: [] }],
					skipped: [],
					dry_run: false,
					exit_code: 0,
				}),
			);
		}),
	);

	it.effect("bundle is carried", () =>
		Effect.sync(() => {
			const built = verifyBatchEnvelope({ ...input, bundle: "docs" });
			assert.strictEqual(built.bundle, "docs");
			assert.isFalse("refused" in built);
			assert.strictEqual(built.exit_code, 0);
			assert.deepStrictEqual(
				Schema.decodeUnknownSync(VerifyBatchEnvelope)(Schema.encodeSync(VerifyBatchEnvelope)(built)),
				built,
			);
		}),
	);

	it.effect("a refused envelope has empty concepts, the reason and the bundle's exit code", () =>
		Effect.sync(() => {
			const built = verifyBatchEnvelope({
				...input,
				bundle: "docs",
				refused: { reason: "read-only", message: "docs is read-only", exitCode: 64 },
			});
			assert.deepStrictEqual(built.concepts, []);
			assert.deepStrictEqual(built.skipped, []);
			assert.deepStrictEqual(built.refused, { reason: "read-only", message: "docs is read-only" });
			assert.strictEqual(built.exit_code, 64);
			assert.isFalse("verified_by" in built);
			assert.isFalse("verified_at" in built);
		}),
	);

	it.effect("the schema accepts each valid shape and rejects the others", () =>
		Effect.sync(() => {
			const base = {
				schema: 1 as const,
				okfit_version: "0.1.0",
				engine_version: "0.1.0",
				distribution: null,
				concepts: [],
				skipped: [],
				dry_run: false,
				exit_code: 0,
			};
			const refused = { reason: "unreadable", message: "m" };
			const decode = Schema.decodeUnknownExit(VerifyBatchEnvelope);
			const ok = (value: unknown) => assert.isTrue(Exit.isSuccess(decode(value)));
			const bad = (value: unknown) => assert.isTrue(Exit.isFailure(decode(value)));
			ok({ ...base, verified_by: "human:ada", verified_at: "2026-09-16T12:00:00Z" });
			ok({ ...base, refused });
			ok({ ...base, refused: { reason: "failed", message: "m" } });
			bad(base);
			bad({ ...base, verified_by: "human:ada" });
			bad({ ...base, verified_at: "2026-09-16T12:00:00Z" });
			bad({ ...base, refused, verified_by: "human:ada" });
			bad({ ...base, refused, verified_at: "2026-09-16T12:00:00Z" });
			bad({ ...base, refused, verified_by: "human:ada", verified_at: "2026-09-16T12:00:00Z" });
			bad({ ...base, refused: { reason: "nope", message: "m" } });
			bad({ ...base, refused, exit_code: "64" });
		}),
	);

	it.effect("refusedBatchEnvelope carries no by or at", () =>
		Effect.sync(() => {
			const built = refusedBatchEnvelope({
				okfitVersion: "0.1.0",
				bundle: "docs",
				refused: { reason: "no-identity", message: "no identity", exitCode: 64 },
				dryRun: true,
			});
			assert.deepStrictEqual(built, {
				schema: 1,
				okfit_version: "0.1.0",
				engine_version: ENGINE_VERSION,
				distribution: null,
				bundle: "docs",
				concepts: [],
				skipped: [],
				refused: { reason: "no-identity", message: "no identity" },
				dry_run: true,
				exit_code: 64,
			});
			assert.deepStrictEqual(
				Schema.decodeUnknownSync(VerifyBatchEnvelope)(Schema.encodeSync(VerifyBatchEnvelope)(built)),
				built,
			);
		}),
	);

	it.effect("the schema still decodes an envelope written before this change", () =>
		Effect.sync(() => {
			const old = {
				schema: 1 as const,
				okfit_version: "0.1.0",
				engine_version: "0.1.0",
				distribution: null,
				verified_by: "human:ada",
				verified_at: "2026-09-16T12:00:00Z",
				concepts: [],
				skipped: [],
				dry_run: false,
				exit_code: 0,
			};
			assert.deepStrictEqual(Schema.decodeUnknownSync(VerifyBatchEnvelope)(old), old);
		}),
	);
});
