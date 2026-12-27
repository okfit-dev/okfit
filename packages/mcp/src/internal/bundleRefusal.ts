import type { Remediation } from "@effected/kit";
import { UntrustedText } from "@effected/kit";
import { ToolFailure, ToolOutcome, ToolRefusal } from "@effected/mcp-kit";
import type { BundleChoice, BundleEntry, BundleReadOnlyError } from "@okfit/engine";
import { absenceOf } from "@okfit/engine";
import { Option, Schema } from "effect";
import { bundleText, untrustedLine } from "./untrustedText.js";

const LIST_BUNDLES_HINT = (bundles: ReadonlyArray<string>) => ({
	hint: `Pass bundle: one of ${bundles.join(", ")}; list_bundles describes each.`,
	suggestedTool: "list_bundles",
});

/** The project whose set the bundle was chosen from; a refusal read no bundle, so it names no bundle root. */
const ProjectRoot = { project_root: Schema.String };

/** More than one bundle is present and none is the project's own: the call must name one. @internal */
export const BundleRequired = ToolOutcome.error("BundleRequired", {
	bundles: Schema.Array(Schema.String),
	...ProjectRoot,
});

/** `bundle` names no bundle of the set; `bundles` are the declared names. @internal */
export const UnknownBundle = ToolOutcome.error("UnknownBundle", {
	bundle: Schema.String,
	bundles: Schema.Array(Schema.String),
	...ProjectRoot,
});

/** The named bundle is declared but its directory is not there (its checkout is not mounted). @internal */
export const BundleNotMounted = ToolOutcome.error("BundleNotMounted", {
	bundle: Schema.String,
	checkout: Schema.NullOr(Schema.String),
	...ProjectRoot,
});

/** The named bundle is there but cannot be read: its config does not parse, or a link leaves its checkout. @internal */
export const BundleInvalid = ToolOutcome.error("BundleInvalid", {
	bundle: Schema.String,
	issues: Schema.Array(Schema.String),
	...ProjectRoot,
});

/** No bundle of the set is present. @internal */
export const NoBundles = ToolOutcome.error("NoBundles", { bundles: Schema.Array(Schema.String), ...ProjectRoot });

/** Two inputs of one call contradict each other; `inputs` names them. @internal */
export const ConflictingInputs = ToolOutcome.error("ConflictingInputs", { inputs: Schema.Array(Schema.String) });

/** The bundle is read-only and the call would write it: `apply_lint_fixes` and `apply_generated_stamps` answer it. @internal */
export const BundleReadOnly = ToolOutcome.error("BundleReadOnly", { bundle: Schema.String, ...ProjectRoot });

/**
 * {@link BundleReadOnly} for a write of `tool`: data, since the caller can still ask for the plan. `own` says whether the
 * bundle is the project's own.
 *
 * @internal
 */
export const readOnlyRefusal = (
	cause: BundleReadOnlyError,
	at: { readonly tool: string; readonly own: boolean; readonly projectRoot: string },
) =>
	ToolOutcome.failure("BundleReadOnly", {
		message: `${bundleText(cause.message, at.own).replace(/\.$/, "")}; no file was written`,
		remediation: {
			hint: `Call ${at.tool} with dry_run: true to see the plan. The change belongs in the repository that holds the bundle; only the user changes its access.`,
		},
		bundle: cause.bundle,
		project_root: UntrustedText.verbatim(at.projectRoot),
	});

/**
 * The members of {@link BundleRefusal}, for a tool's `ToolOutcome.envelope(found, [..., ...BundleRefusalMembers])`.
 *
 * @internal
 */
export const BundleRefusalMembers = [
	BundleRequired,
	UnknownBundle,
	BundleNotMounted,
	BundleInvalid,
	NoBundles,
	ConflictingInputs,
] as const;

/** The error payload of a bundle-selection refusal, a union tagged by `_tag`. @internal */
export const BundleRefusal = Schema.Union(BundleRefusalMembers);
/** @internal */
export type BundleRefusal = typeof BundleRefusal.Type;

/** The `ok: false` envelope a tool answers on its success channel when no one bundle can be chosen. @internal */
export interface BundleRefusalEnvelope {
	readonly ok: false;
	readonly error: BundleRefusal;
}

const isRefusal = Schema.is(BundleRefusal);

/** Whether `value` is a bundle-selection refusal envelope (and not, say, `ConceptNotFound`'s). @internal */
export const isBundleRefusal = (value: unknown): value is BundleRefusalEnvelope =>
	ToolOutcome.isFailure(value) && isRefusal((value as { readonly error?: unknown }).error);

/**
 * A refusal envelope as the declared `ToolRefusal`, for a tool that has no `bundle` input yet and so answers a failed
 * default selection the way every wrong call is answered.
 *
 * @internal
 */
export const toToolRefusal = (envelope: BundleRefusalEnvelope): ToolRefusal =>
	ToolRefusal.refuse(envelope.error.message, envelope.error.remediation);

const failure = <const Tag extends BundleRefusal["_tag"], const Fields extends object>(
	tag: Tag,
	message: string,
	remediation: Remediation,
	fields: Fields,
) => ToolOutcome.failure(tag, { message, remediation, ...fields });

/**
 * The refusal for a choice that is not `Chosen`. The own bundle declared but not present is the caller's to word
 * (`ToolRefusal`), not this function's: it is passed here only for a bundle that is not the project's own.
 *
 * @internal
 */
export const refusalFor = (
	choice: Exclude<BundleChoice, { readonly _tag: "Chosen" }>,
	projectRoot: string,
): BundleRefusalEnvelope => {
	const project_root = UntrustedText.verbatim(projectRoot);
	switch (choice._tag) {
		case "Ambiguous":
			return failure(
				"BundleRequired",
				`more than one bundle is present and none is this project's own: ${choice.present.join(", ")}`,
				LIST_BUNDLES_HINT(choice.present),
				{ bundles: choice.present, project_root },
			);
		case "Unknown":
			return failure(
				"UnknownBundle",
				`no bundle named "${ToolFailure.truncate(choice.name)}" in this project; declared: ${choice.declared.length === 0 ? "none" : choice.declared.join(", ")}`,
				LIST_BUNDLES_HINT(choice.declared),
				{ bundle: ToolFailure.truncate(choice.name), bundles: choice.declared, project_root },
			);
		case "None":
			return failure(
				"NoBundles",
				`no bundle is present in this project; declared: ${choice.declared.length === 0 ? "none" : choice.declared.join(", ")}`,
				{ hint: "Run `okfit bundles mount`, or `okfit init` to create a bundle." },
				{ bundles: choice.declared, project_root },
			);
		case "NotPresent":
			return notPresent(choice.entry, project_root);
	}
};

const notPresent = (entry: BundleEntry, project_root: string): BundleRefusalEnvelope => {
	if (entry.state === "invalid") {
		// The issues quote keys and paths from another repository's files: plain, capped text only.
		const issues = entry.issues.map((issue) => untrustedLine(issue.message));
		return failure(
			"BundleInvalid",
			`bundle "${entry.name}" cannot be read: ${issues.join("; ") || "its config or path is refused"}`,
			{ hint: "Fix the bundle's okfit.toml or the checkout link the issue names." },
			{ bundle: entry.name, issues, project_root },
		);
	}
	const checkout = Option.getOrNull(entry.checkout);
	const reason = absenceOf(entry);
	return failure(
		"BundleNotMounted",
		`bundle "${entry.name}" is not mounted here${reason !== undefined ? `: ${untrustedLine(reason)}` : checkout === null ? "" : `: checkout "${checkout}" does not hold it`}`,
		{ hint: checkout === null ? "Run `okfit bundles`." : `Run \`okfit bundles mount ${checkout}\`.` },
		{ bundle: entry.name, checkout, project_root },
	);
};

/**
 * The refusal for a call whose inputs contradict each other (`all` with `bundle`, or with `documents`): `inputs` names
 * them, in the order the message reads.
 *
 * @internal
 */
export const conflictingInputs = (inputs: readonly [string, string]): BundleRefusalEnvelope =>
	failure(
		"ConflictingInputs",
		`${inputs[0]} and ${inputs[1]} cannot be combined in one call`,
		{ hint: `Drop ${inputs[0]}, or drop ${inputs[1]}.` },
		{ inputs },
	);
