import { Schema } from "effect";
import type { LeftReference, OtherBundleEdits } from "../move/across.js";
import { ENGINE_VERSION } from "../version.js";
import type { Distribution } from "./distribution.js";
import { DistributionField } from "./distribution.js";

/**
 * `okfit mv`'s success envelope, schema 1, snake_case. `from`/`to` are bundle-relative paths, `path`
 * the display form of the destination; `edits` lists every file that changes (post-move path) with
 * its edit count, and `drifts` the ids whose current human verification the move invalidates, plus an edited concept
 * whose recorded body digest matched before the move but could not be re-recorded (listed even when no human verified
 * it).
 *
 * `rewritten` and `left` are about the other bundles of the project, and each is absent when it would be empty:
 * the files rewritten there (`path` relative to that bundle, `drifts` whether that concept is left drifted by the rule
 * above), and the references left as they were with the reason. A `left` row without `reference` is a file that was
 * not looked in, so it may still refer to the old path; one without `path` is a whole bundle.
 *
 * @public
 */
export const MoveEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	okfit_version: Schema.String,
	engine_version: Schema.String,
	distribution: DistributionField,
	from: Schema.String,
	to: Schema.String,
	path: Schema.String,
	dry_run: Schema.Boolean,
	edits: Schema.Array(Schema.Struct({ path: Schema.String, count: Schema.Number })),
	drifts: Schema.Array(Schema.String),
	rewritten: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({ bundle: Schema.String, path: Schema.String, count: Schema.Number, drifts: Schema.Boolean }),
		),
	),
	left: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				bundle: Schema.String,
				path: Schema.optionalKey(Schema.String),
				reference: Schema.optionalKey(Schema.String),
				reason: Schema.Literals(["read-only", "unreadable", "outside-root", "symlinked", "unrewritable"]),
			}),
		),
	),
	exit_code: Schema.Literal(0),
});
/** @public */
export type MoveEnvelope = typeof MoveEnvelope.Type;

/**
 * `path` is already the display form, as for the other envelope builders.
 *
 * @public
 */
export const moveEnvelope = (input: {
	readonly okfitVersion: string;
	readonly from: string;
	readonly to: string;
	readonly path: string;
	readonly dryRun: boolean;
	readonly edits: ReadonlyArray<{ readonly path: string; readonly count: number }>;
	readonly drifts: ReadonlyArray<string>;
	readonly others?: ReadonlyArray<OtherBundleEdits>;
	readonly left?: ReadonlyArray<LeftReference>;
	readonly distribution?: Distribution;
}): MoveEnvelope => {
	const rewritten = (input.others ?? []).flatMap(({ bundle, edits, drifts }) =>
		edits.map(({ path, count }) => ({ bundle, path, count, drifts: drifts.includes(path.slice(0, -3)) })),
	);
	const left = input.left ?? [];
	return {
		schema: 1,
		okfit_version: input.okfitVersion,
		engine_version: ENGINE_VERSION,
		distribution: input.distribution ?? null,
		from: input.from,
		to: input.to,
		path: input.path,
		dry_run: input.dryRun,
		edits: input.edits.map(({ path, count }) => ({ path, count })),
		drifts: input.drifts,
		...(rewritten.length > 0 ? { rewritten } : {}),
		...(left.length > 0 ? { left } : {}),
		exit_code: 0,
	};
};
