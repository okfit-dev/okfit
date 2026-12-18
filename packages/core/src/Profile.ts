import type { Effect } from "effect";
import { Schema } from "effect";
import type { AnyCheck, Check } from "./Check.js";
import type { Diagnostic, DiagnosticCode, DiagnosticRange } from "./Diagnostic.js";
import { ConformanceCode, isLintCode } from "./Diagnostic.js";
import type { Facts } from "./Facts.js";
import { LintLevel } from "./LintTable.js";
import { okfitConfigFields } from "./OkfitConfig.js";
import type { NamespacedName, ProfileCode } from "./ProfileCode.js";
import { LEGACY_CODES, LOCAL_NAME_PATTERN, isLegacyCode, isNamespacedName } from "./ProfileCode.js";
import { Reference } from "./Reference.js";

/**
 * The profile contract's versions: the major this okfit writes and the inclusive range of majors it loads. A profile
 * declares the major it was written for in `[profile] contract`; the schema represents any positive integer and the
 * loader decides with {@link Profile.supports}.
 *
 * @public
 */
export interface ProfileContract {
	readonly current: number;
	/** The lowest and the highest major okfit loads, both inclusive. */
	readonly supported: readonly [number, number];
}

const isCoreCode = (code: string): boolean =>
	isLintCode(code) || (ConformanceCode.literals as ReadonlyArray<string>).includes(code);

const LocalName = Schema.String.annotate({
	title: "Local name",
	description:
		"A code or check name, written without its namespace: a lower-case letter, then lower-case letters, digits or hyphens, up to 64 characters in all.",
	examples: ["missing-photo", "photos"],
}).check(Schema.isPattern(LOCAL_NAME_PATTERN));

const Namespace = Schema.String.annotate({
	title: "Profile name",
	description:
		"The profile's name, which is also the namespace of its codes and check ids: a lower-case letter, then lower-case letters, digits or hyphens, two to 32 characters in all.",
	examples: ["recipes", "software-project"],
}).check(Schema.isPattern(Reference.NAME_PATTERN));

const OUTSIDE_STATE = Schema.Literals(["git", "disk"]);

/** One `[codes.<name>]` declaration. */
const ProfileCodeDeclaration = Schema.Struct({
	description: Schema.String.annotate({ description: "What a finding with this code means." }),
	default: LintLevel.annotate({
		title: "Default severity",
		description: "The severity this code has when `[lint]` does not set one.",
	}),
	legacy: Schema.optionalKey(
		Schema.Boolean.annotate({
			title: "Legacy code",
			description:
				"True to keep one of the five legacy spellings (publication-drift, publication-orphan, project-missing, project-multiple, project-not-at-root) bare instead of under the profile's namespace. Any other code may not set it.",
		}),
	),
}).annotate({ title: "Profile code", description: "One `[codes.<name>]` declaration." });

/** One `[checks.<name>]` declaration: what the profile's code module must provide under that name. */
const ProfileCheckDeclaration = Schema.Struct({
	codes: Schema.Array(Schema.String).check(Schema.isMinLength(1)).annotate({
		description:
			"The codes the check may emit: names from `[codes]`, written without the namespace, or a core lint code.",
	}),
	scope: Schema.Literals(["document", "bundle", "set"]).annotate({
		description: "How much the check looks at in a run.",
	}),
	kind: Schema.Literals(["memoized", "opaque"]).annotate({
		description: "memoized reruns when a fact it read changed; opaque follows a refresh policy.",
	}),
	requires: Schema.optionalKey(
		Schema.Array(OUTSIDE_STATE).annotate({
			description: "The outside state a memoized check reads: git, disk or both.",
		}),
	),
}).annotate({ title: "Profile check", description: "One `[checks.<name>]` declaration." });

/** `[layout]`: what `okfit init` scaffolds. */
const ProfileLayout = Schema.Struct({
	directories: Schema.Array(
		Schema.Struct({
			directory: Schema.String.annotate({ description: "A directory of the bundle, relative to its root." }),
			type: Schema.String.annotate({ description: "The `[types.<Name>]` key of the concepts held there." }),
		}),
	).annotate({ description: "The concept directories the bundle starts with, each with its own index.md." }),
}).annotate({ title: "Profile layout", description: "What `okfit init` scaffolds." });

interface ManifestShape {
	readonly codes?: Readonly<Record<string, typeof ProfileCodeDeclaration.Type>>;
	readonly checks?: Readonly<Record<string, typeof ProfileCheckDeclaration.Type>>;
}

/** The cross-table rules the field schemas cannot hold: what a manifest may not say about its own codes and checks. */
const manifestProblems = (manifest: ManifestShape): ReadonlyArray<Schema.FilterIssue> => {
	const problems: Array<Schema.FilterIssue> = [];
	const codes = manifest.codes ?? {};
	for (const [name, declaration] of Object.entries(codes)) {
		if (declaration.legacy === true && !isLegacyCode(name)) {
			problems.push({
				path: ["codes", name, "legacy"],
				issue: `"${name}" is not one of the five legacy codes, so it may not set legacy = true`,
			});
		}
		if (declaration.legacy !== true && isCoreCode(name)) {
			problems.push({
				path: ["codes", name],
				issue: `"${name}" is a core code; to keep a legacy spelling set legacy = true, otherwise choose another name`,
			});
		}
	}
	for (const [name, check] of Object.entries(manifest.checks ?? {})) {
		check.codes.forEach((code, index) => {
			if (!Object.hasOwn(codes, code) && !isCoreCode(code)) {
				problems.push({
					path: ["checks", name, "codes", index],
					issue: `check "${name}" names code "${code}", which [codes] does not declare and is not a core code`,
				});
			}
		});
		if (check.kind === "opaque" && (check.requires?.length ?? 0) > 0) {
			problems.push({
				path: ["checks", name, "requires"],
				issue: `check "${name}" is opaque and cannot declare requires`,
			});
		}
	}
	return problems;
};

/**
 * The decoder of `okfit-profile.toml`, over an already-parsed TOML value (core parses no file). Built from
 * `OkfitConfig`'s own pieces, so the definition tables (`[concepts]`, `[types]`, `[tags]`, `[lint]`) are the same
 * schemas and `[profile]` adds the identity, `[codes]` and `[checks]` add what the profile owns, and `[layout]` is
 * `okfit init`'s scaffolding.
 *
 * `[profile] contract` is any positive integer: a manifest written for a contract okfit does not support still
 * decodes, so the loader can name it in its finding. {@link Profile.supports} is that test.
 *
 * @public
 */
export const ProfileManifest = Schema.Struct({
	profile: Schema.Struct({
		name: Namespace,
		contract: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
			title: "Contract major",
			description: "The profile contract major this manifest was written for.",
			examples: [1],
		}),
		version: Schema.optionalKey(
			Schema.String.annotate({ description: "The profile's own version, informational; shown by okfit context." }),
		),
		description: Schema.optionalKey(
			Schema.String.annotate({ description: "One sentence on what the profile is for." }),
		),
		checks: Schema.optionalKey(
			Schema.String.annotate({
				description: "The profile's code module, a path relative to this file. Absent: the profile has no code.",
				examples: ["./checks.js"],
			}),
		),
	}).annotate({ title: "Profile", description: "The profile's identity." }),
	concepts: okfitConfigFields.fields.concepts,
	types: okfitConfigFields.fields.types,
	tags: okfitConfigFields.fields.tags,
	lint: okfitConfigFields.fields.lint,
	codes: Schema.optionalKey(
		Schema.Record(Schema.String, ProfileCodeDeclaration)
			.check(Schema.isPropertyNames(LocalName))
			.annotate({ title: "Codes", description: "The profile's own codes, keyed by name without the namespace." }),
	),
	checks: Schema.optionalKey(
		Schema.Record(Schema.String, ProfileCheckDeclaration).check(Schema.isPropertyNames(LocalName)).annotate({
			title: "Checks",
			description: "The checks the profile's code module provides, keyed by name without the namespace.",
		}),
	),
	layout: Schema.optionalKey(ProfileLayout),
})
	.annotate({ title: "Profile manifest", description: "An okfit-profile.toml." })
	.check(Schema.makeFilter((manifest) => manifestProblems(manifest)));

/**
 * The type of a decoded {@link (ProfileManifest:variable)}.
 *
 * @public
 */
export type ProfileManifest = typeof ProfileManifest.Type;

/**
 * The values of the running okfit that a profile's code module receives: `register(api)`. A profile builds its checks
 * and its Effects with these, not with its own copy of `@okfit/core` or `effect`, because a repository's dependencies
 * and a globally installed okfit resolve different copies and the runner cannot run an Effect from another.
 *
 * @public
 */
export interface ProfileApi {
	/** The contract major this okfit writes (`Profile.CONTRACT.current`). */
	readonly contract: number;
	readonly Check: typeof Check;
	readonly Facts: typeof Facts;
	readonly Diagnostic: typeof Diagnostic;
	readonly DiagnosticRange: typeof DiagnosticRange;
	readonly Effect: typeof Effect;
}

/**
 * What a profile's code module returns from `register`: the checks the manifest declares, each under its qualified id.
 *
 * @public
 */
export interface ProfileModule {
	readonly checks: ReadonlyArray<AnyCheck>;
}

/**
 * A profile's code module's default export.
 *
 * @public
 */
export type ProfileRegister = (api: ProfileApi) => ProfileModule;

const CONTRACT: ProfileContract = Object.freeze({ current: 1, supported: Object.freeze([1, 1] as const) });

/**
 * The profile contract: the manifest schema, the contract version, the frozen legacy-code table and the helpers that
 * read a code.
 *
 * @public
 */
export const Profile = {
	/** The decoder of `okfit-profile.toml`: {@link (ProfileManifest:variable)}. */
	Manifest: ProfileManifest,
	/** The contract majors: the one this okfit writes and the inclusive range it loads. */
	CONTRACT,
	/** The five legacy profile codes and what each reports today. Frozen; it names no profile and gains no entry. */
	LEGACY_CODES,
	/** The shape of a local name, after the namespace, in a code or check id. */
	LOCAL_NAME_PATTERN,
	/** Whether `value` is one of the five legacy profile codes. */
	isLegacyCode,
	/** Whether `value` is a `<namespace>/<name>` name. */
	isNamespacedName,
	/** The shape of a profile's namespace: the pattern of `Reference.NAME_PATTERN`. */
	NAMESPACE_PATTERN: Reference.NAME_PATTERN,
	/** Whether this okfit loads a profile written for contract major `contract`. */
	supports: (contract: number): boolean =>
		Number.isInteger(contract) && contract >= CONTRACT.supported[0] && contract <= CONTRACT.supported[1],
	/** Whether `value` is a profile code: a namespaced `<namespace>/<name>` or a legacy code. */
	isProfileCode: (value: unknown): value is ProfileCode => isLegacyCode(value) || isNamespacedName(value),
	/** A code or check id under a namespace: `qualify("recipes", "photos")` is `recipes/photos`. */
	qualify: (namespace: string, name: string): NamespacedName => `${namespace}/${name}`,
	/**
	 * A check's declared codes as the diagnostics spell them: a code the manifest declares `legacy` stays bare, any other
	 * declared code takes the profile's namespace, and a core code stays as written.
	 */
	resolveCodes: (manifest: ProfileManifest, codes: ReadonlyArray<string>): ReadonlyArray<string> =>
		codes.map((code) => {
			const declaration = manifest.codes?.[code];
			if (declaration === undefined || declaration.legacy === true) return code;
			return `${manifest.profile.name}/${code}`;
		}),
	/** Where a finding with `code` renders in the JSON report: its `source`. */
	reportSource: (code: DiagnosticCode): "core.conformance" | "core.lint" | "profile" => {
		if (isLegacyCode(code)) return LEGACY_CODES[code].source;
		if ((ConformanceCode.literals as ReadonlyArray<string>).includes(code)) return "core.conformance";
		return isLintCode(code) ? "core.lint" : "profile";
	},
};
