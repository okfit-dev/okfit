import { Schema } from "effect";
import { CitedReason } from "../cited/files.js";
import type { NotRecorded } from "../cited/record.js";
import { DriftReason } from "../provenance/Trust.js";
import type { VerifyBatchSkipReason } from "../verify/select.js";
import { ENGINE_VERSION } from "../version.js";
import type { Distribution } from "./distribution.js";
import { DistributionField } from "./distribution.js";

/** The cited files whose digest a verification did not record, each value as written with the reason; empty when none. */
const NotRecordedField = Schema.Array(Schema.Struct({ value: Schema.String, reason: CitedReason }));

/**
 * V-11's success envelope, schema 1, snake_case — the same convention as
 * `render/json.ts`'s `JsonEnvelope`. Identical in shape for a dry run,
 * which sets `dry_run: true` and still exits 0. There is no content tier,
 * so `exit_code` is the literal `0`; a failure produces K-22's
 * `JsonErrorEnvelope` instead, unchanged.
 *
 * @public
 */
export const VerifyEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	okfit_version: Schema.String,
	engine_version: Schema.String,
	distribution: DistributionField,
	id: Schema.String,
	path: Schema.String,
	verified: Schema.Struct({ by: Schema.String, at: Schema.String }),
	/** Issue #185: the status change `--stable`/`--draft` made; `null` when neither flag was given. */
	status: Schema.NullOr(
		Schema.Struct({ from: Schema.NullOr(Schema.String), to: Schema.Literals(["stable", "draft"]) }),
	),
	/** Why the prior human verification no longer bound the concept; absent when it did not drift. */
	prior_integrity: Schema.optionalKey(DriftReason),
	not_recorded: NotRecordedField,
	dry_run: Schema.Boolean,
	exit_code: Schema.Literal(0),
});
/** @public */
export type VerifyEnvelope = typeof VerifyEnvelope.Type;

/**
 * `path` is already the display form — `displayRoot(cwd, bundle.root, path)`
 * joined to the bundle-relative `concept.path` — because `LoadedConcept.path`
 * alone would print `decisions/cli-exit-codes.md`, not
 * `tooling:decisions/cli-exit-codes` (contract §12 note 5).
 *
 * @public
 */
export const verifyEnvelope = (input: {
	readonly okfitVersion: string;
	readonly id: string;
	readonly path: string;
	readonly by: string;
	readonly at: string;
	readonly dryRun: boolean;
	readonly status: { readonly from: string | null; readonly to: "stable" | "draft" } | null;
	/** The drift reason the prior verification had, when it had drifted. */
	readonly priorIntegrity?: DriftReason | null;
	readonly notRecorded: ReadonlyArray<NotRecorded>;
	readonly distribution?: Distribution;
}): VerifyEnvelope => ({
	schema: 1,
	okfit_version: input.okfitVersion,
	engine_version: ENGINE_VERSION,
	distribution: input.distribution ?? null,
	id: input.id,
	path: input.path,
	verified: { by: input.by, at: input.at },
	status: input.status,
	...(input.priorIntegrity === undefined || input.priorIntegrity === null
		? {}
		: { prior_integrity: input.priorIntegrity }),
	not_recorded: input.notRecorded,
	dry_run: input.dryRun,
	exit_code: 0,
});

/**
 * Issue #138's batch success envelope, schema 1, the same snake_case
 * convention as `VerifyEnvelope`. `concepts` carries every concept
 * `okfit verify --all`/`--type` attested (or would attest under a dry run),
 * in write order; `skipped` carries every candidate it declined, with why.
 * A run over several bundles prints one envelope per bundle: `bundle` names it,
 * and a bundle that refused the user carries `refused` (its `reason` and one
 * plain `message`), empty `concepts` and `skipped`, no `verified_by` or
 * `verified_at` (it never resolved them), and that bundle's own `exit_code`.
 * A decoded envelope holds either `refused` and neither verifier field, or both verifier fields and no `refused`.
 *
 * @public
 */
export const VerifyBatchEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	okfit_version: Schema.String,
	engine_version: Schema.String,
	distribution: DistributionField,
	/** The bundle this envelope covers; absent for a one-bundle run. */
	bundle: Schema.optionalKey(Schema.String),
	verified_by: Schema.optionalKey(Schema.String),
	verified_at: Schema.optionalKey(Schema.String),
	concepts: Schema.Array(Schema.Struct({ id: Schema.String, path: Schema.String, not_recorded: NotRecordedField })),
	skipped: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			reason: Schema.Literals([
				"draft",
				"deprecated",
				"unknown-status",
				"already-verified",
				"not-current",
				"changed-during-read",
				"symlinked",
				"symlink-escape",
				"changed-since-shown",
				"content-unhashable",
			]),
		}),
	),
	/** Why the bundle refused the user; absent when it accepted them. */
	refused: Schema.optionalKey(
		Schema.Struct({
			reason: Schema.Literals(["read-only", "no-identity", "actor-not-allowed", "unreadable", "failed"]),
			message: Schema.String,
		}),
	),
	dry_run: Schema.Boolean,
	exit_code: Schema.Number,
}).check(
	Schema.makeFilter(
		(envelope) =>
			envelope.refused !== undefined
				? envelope.verified_by === undefined && envelope.verified_at === undefined
				: envelope.verified_by !== undefined && envelope.verified_at !== undefined,
		{ expected: "a `refused` object alone, or both `verified_by` and `verified_at` without `refused`" },
	),
);
/** @public */
export type VerifyBatchEnvelope = typeof VerifyBatchEnvelope.Type;

/**
 * Why a bundle of a several-bundle run has no verification in its envelope: a reason the plan refused the user
 * (`VerifyRefusalReason`), or `failed`, a bundle the plan accepted whose write then failed. Derived from the
 * envelope's own `refused.reason` literals, the one place they are spelled.
 *
 * @public
 */
export type VerifyEnvelopeRefusalReason = NonNullable<VerifyBatchEnvelope["refused"]>["reason"];

/**
 * `concepts[].path` is already the display form, the same convention
 * {@link verifyEnvelope} uses for its own `path`. Without `bundle` the output is the one-bundle envelope, unchanged;
 * a bundle that refused the user is {@link refusedBatchEnvelope}.
 *
 * @public
 */
export const verifyBatchEnvelope = (input: {
	readonly okfitVersion: string;
	readonly by: string;
	readonly at: string;
	readonly concepts: ReadonlyArray<{
		readonly id: string;
		readonly path: string;
		readonly notRecorded: ReadonlyArray<NotRecorded>;
	}>;
	readonly skipped: ReadonlyArray<{ readonly id: string; readonly reason: VerifyBatchSkipReason }>;
	readonly dryRun: boolean;
	readonly distribution?: Distribution;
	readonly bundle?: string;
	readonly refused?: {
		readonly reason: VerifyEnvelopeRefusalReason;
		readonly message: string;
		readonly exitCode: number;
	};
}): VerifyBatchEnvelope => ({
	schema: 1,
	okfit_version: input.okfitVersion,
	engine_version: ENGINE_VERSION,
	distribution: input.distribution ?? null,
	...(input.bundle === undefined ? {} : { bundle: input.bundle }),
	...(input.refused === undefined ? { verified_by: input.by, verified_at: input.at } : {}),
	concepts:
		input.refused === undefined
			? input.concepts.map(({ id, path, notRecorded }) => ({ id, path, not_recorded: notRecorded }))
			: [],
	skipped: input.refused === undefined ? input.skipped.map(({ id, reason }) => ({ id, reason })) : [],
	...(input.refused === undefined ? {} : { refused: { reason: input.refused.reason, message: input.refused.message } }),
	dry_run: input.dryRun,
	exit_code: input.refused?.exitCode ?? 0,
});

/**
 * The envelope of a bundle that refused the user before it resolved a `by` or an
 * `at`, so it carries neither `verified_by` nor `verified_at`.
 *
 * @public
 */
export const refusedBatchEnvelope = (input: {
	readonly okfitVersion: string;
	readonly bundle: string;
	readonly refused: {
		readonly reason: VerifyEnvelopeRefusalReason;
		readonly message: string;
		readonly exitCode: number;
	};
	readonly dryRun: boolean;
	readonly distribution?: Distribution;
}): VerifyBatchEnvelope => ({
	schema: 1,
	okfit_version: input.okfitVersion,
	engine_version: ENGINE_VERSION,
	distribution: input.distribution ?? null,
	bundle: input.bundle,
	concepts: [],
	skipped: [],
	refused: { reason: input.refused.reason, message: input.refused.message },
	dry_run: input.dryRun,
	exit_code: input.refused.exitCode,
});

/**
 * `okfit verify --revoke`'s success envelope, schema 1, snake_case. `removed`
 * lists the `at` of every verification entry taken out (in list order);
 * `binding_cleared` says whether `x-okfit-integrity.verified` went with them.
 *
 * @public
 */
export const RevokeEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	okfit_version: Schema.String,
	engine_version: Schema.String,
	distribution: DistributionField,
	id: Schema.String,
	path: Schema.String,
	revoked_by: Schema.String,
	removed: Schema.Array(Schema.String),
	binding_cleared: Schema.Boolean,
	dry_run: Schema.Boolean,
	exit_code: Schema.Literal(0),
});
/** @public */
export type RevokeEnvelope = typeof RevokeEnvelope.Type;

/**
 * `path` is already the display form, as for {@link verifyEnvelope}.
 *
 * @public
 */
export const revokeEnvelope = (input: {
	readonly okfitVersion: string;
	readonly id: string;
	readonly path: string;
	readonly by: string;
	readonly removed: ReadonlyArray<string>;
	readonly bindingCleared: boolean;
	readonly dryRun: boolean;
	readonly distribution?: Distribution;
}): RevokeEnvelope => ({
	schema: 1,
	okfit_version: input.okfitVersion,
	engine_version: ENGINE_VERSION,
	distribution: input.distribution ?? null,
	id: input.id,
	path: input.path,
	revoked_by: input.by,
	removed: input.removed,
	binding_cleared: input.bindingCleared,
	dry_run: input.dryRun,
	exit_code: 0,
});
