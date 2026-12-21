import { Schema } from "effect";
import { ENGINE_VERSION } from "../version.js";
import type { Distribution } from "./distribution.js";
import { DistributionField } from "./distribution.js";

/**
 * `okfit new`'s success envelope, schema 1, snake_case. `bundle` is the bundle the concept goes into, `type` the concept type
 * as the config declares it, `file` the bundle-relative path (`/`-separated, ending in `.md`) and `path` its display form.
 * `dry_run` says whether the file was left unwritten. `pending` lists the keys the type requires that the new file lacks, for
 * the author to add by hand, and `generated_by` the actor its `generated` block names (`null`: it has none).
 *
 * @public
 */
export const NewEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	okfit_version: Schema.String,
	engine_version: Schema.String,
	distribution: DistributionField,
	bundle: Schema.String,
	type: Schema.String,
	file: Schema.String,
	path: Schema.String,
	dry_run: Schema.Boolean,
	pending: Schema.Array(Schema.String),
	generated_by: Schema.NullOr(Schema.String),
	exit_code: Schema.Literal(0),
});
/** @public */
export type NewEnvelope = typeof NewEnvelope.Type;

/**
 * `path` is already the display form, as for the other envelope builders.
 *
 * @public
 */
export const newEnvelope = (input: {
	readonly okfitVersion: string;
	readonly bundle: string;
	readonly type: string;
	readonly file: string;
	readonly path: string;
	readonly dryRun: boolean;
	readonly pending: ReadonlyArray<string>;
	readonly generatedBy?: string;
	readonly distribution?: Distribution;
}): NewEnvelope => ({
	schema: 1,
	okfit_version: input.okfitVersion,
	engine_version: ENGINE_VERSION,
	distribution: input.distribution ?? null,
	bundle: input.bundle,
	type: input.type,
	file: input.file,
	path: input.path,
	dry_run: input.dryRun,
	pending: input.pending,
	generated_by: input.generatedBy ?? null,
	exit_code: 0,
});
