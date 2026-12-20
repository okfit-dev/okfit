import type { Effect, Path } from "effect";
import { Result, Schema, SchemaIssue } from "effect";
import type { Digest } from "effect/crypto";
import type { AnyCheck, Check } from "./Check.js";
import type { Diagnostic, DiagnosticCode, DiagnosticRange } from "./Diagnostic.js";
import { ConformanceCode, isLintCode } from "./Diagnostic.js";
import type { Facts } from "./Facts.js";
import type { LintKey } from "./LintTable.js";
import { LintLevel, PROFILE_MAY_DEFAULT, unknownLintKeys } from "./LintTable.js";
import { OkfitConfig, okfitConfigFields } from "./OkfitConfig.js";
import type { LegacyCode, LegacyCodeEntry, NamespacedName, ProfileCode } from "./ProfileCode.js";
import {
	LEGACY_CODES,
	LOCAL_NAME_PATTERN,
	RESERVED_LOCAL_NAMES,
	isLegacyCode,
	isNamespacedName,
	isReservedNamespace,
	reservedNamespaceReason,
} from "./ProfileCode.js";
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

const isConformanceCode = (code: string): boolean => (ConformanceCode.literals as ReadonlyArray<string>).includes(code);

const LocalName = Schema.String.annotate({
	title: "Local name",
	description:
		"A code or check name, written without its namespace: a lower-case letter, then lower-case letters, digits or hyphens, up to 64 characters in all.",
	examples: ["missing-photo", "photos"],
}).check(
	Schema.isPattern(LOCAL_NAME_PATTERN),
	Schema.makeFilter(
		(name: string) =>
			!(name in Object.prototype) ||
			`"${name}" is a name every object already has (constructor, toString, ...); choose another`,
	),
	Schema.makeFilter(
		(name: string) =>
			!RESERVED_LOCAL_NAMES.includes(name) ||
			`"${name}" is reserved: it names the group key of a [lint.<namespace>] table, so no code or check may take it`,
	),
);

const Namespace = Schema.String.annotate({
	title: "Profile name",
	description:
		"The profile's name, which is also the namespace of its codes and check ids: a lower-case letter, then lower-case letters, digits or hyphens, two to 32 characters in all.",
	examples: ["recipes", "software-project"],
}).check(
	Schema.isPattern(Reference.NAME_PATTERN),
	Schema.makeFilter((name: string) => reservedNamespaceReason(name) ?? true),
);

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
	readonly lint?: Readonly<Record<string, unknown>>;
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
		if (declaration.legacy === true && isLegacyCode(name)) {
			const key = LEGACY_CODES[name].lintKey;
			const expected = key === null ? "error" : OkfitConfig.DEFAULTS.lint?.[key];
			if (declaration.default !== expected) {
				problems.push({
					path: ["codes", name, "default"],
					issue: `legacy code "${name}" must declare default = "${String(expected)}", the severity it has today`,
				});
			}
		}
		if (declaration.legacy !== true && (isLintCode(name) || isConformanceCode(name))) {
			problems.push({
				path: ["codes", name],
				issue: `"${name}" is a core code; to keep a legacy spelling set legacy = true, otherwise choose another name`,
			});
		}
	}
	// A profile defaults its own codes and the core codes about a bundle's content, never a trust, provenance,
	// confinement or config code (PROFILE_MAY_DEFAULT is the one list). A namespace table is a profile's own codes.
	for (const [key, level] of Object.entries(manifest.lint ?? {})) {
		if (typeof level !== "string") continue;
		if (Object.hasOwn(PROFILE_MAY_DEFAULT, key) && PROFILE_MAY_DEFAULT[key as LintKey] === false) {
			problems.push({
				path: ["lint", key],
				issue: `a profile may not set a default for the core code "${key.replaceAll("_", "-")}" ([lint] ${key}): it guards trust, provenance, confinement or the config, so only the project's own config sets it`,
			});
		}
	}
	for (const [name, check] of Object.entries(manifest.checks ?? {})) {
		check.codes.forEach((code, index) => {
			if (!Object.hasOwn(codes, code) && !isLintCode(code)) {
				problems.push({
					path: ["checks", name, "codes", index],
					issue: `check "${name}" names code "${code}", which [codes] does not declare and is not a core lint code`,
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

/** `[[docs_presets]]`: one docs-surface preset, as data. */
const ProfileDocsPreset = Schema.Struct({
	name: Schema.String.annotate({
		description: "The preset's name, unique within the profile.",
		examples: ["npm-package"],
	}),
	description: Schema.String.annotate({ description: "What repository shape the preset is for." }),
	additive: Schema.Boolean.annotate({
		description: "True when the preset layers on another preset instead of replacing a repository's surfaces.",
	}),
	surfaces: Schema.Array(
		Schema.Struct({
			file: Schema.String.annotate({ description: "The bundle-relative file the surface is written to." }),
			frontmatter: Schema.Record(Schema.String, Schema.String).annotate({
				description:
					"The frontmatter to write, key by key (type, status, title, description and the profile's own keys).",
			}),
			body: Schema.String.annotate({ description: "The Markdown body to write." }),
		}),
	).annotate({ description: "The Surface concepts the preset writes." }),
}).annotate({ title: "Docs preset", description: "One `[[docs_presets]]` entry." });

/**
 * The `[profile]` table alone: the profile's identity and the contract major it was written for. Decode a parsed
 * manifest with it first, to read `contract` and answer "this okfit supports contract 1; the profile asks for 2" for a
 * manifest whose body it cannot decode: keys beyond `[profile]` are ignored here. It is the document restricted to
 * `[profile]`, so a whole parsed manifest decodes through it. The schema is reached as `Profile.Header`; this name is
 * its type.
 *
 * @public
 */
export const ProfileHeader = Schema.Struct({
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
}).annotate({ title: "Profile header", description: "The `[profile]` table of an okfit-profile.toml." });

/**
 * The type of a decoded {@link (ProfileHeader:variable)}.
 *
 * @public
 */
export type ProfileHeader = typeof ProfileHeader.Type;

/**
 * The schema of `okfit-profile.toml`, over an already-parsed TOML value (core parses no file). Built from
 * `OkfitConfig`'s own pieces, so the definition tables (`[concepts]`, `[types]`, `[tags]`, `[lint]`) and
 * `[bundle] non_concepts` are the same schemas, `[profile]` adds the identity, `[codes]` and `[checks]` add what the
 * profile owns, `[[docs_presets]]` is the docs presets as data, and `[layout]` is `okfit init`'s scaffolding.
 *
 * Decode a manifest with {@link Profile.decodeManifest}, the one documented way: this schema alone ignores a key it
 * does not know, which would let a typo pass in silence. The schema is reached as `Profile.Manifest`; this name is
 * its type.
 *
 * `[profile] contract` is any positive integer: a manifest written for a contract okfit does not support still
 * decodes, so the loader can name it in its finding. {@link Profile.supports} is that test.
 *
 * @public
 */
export const ProfileManifest = Schema.Struct({
	...ProfileHeader.fields,
	concepts: okfitConfigFields.fields.concepts,
	bundle: Schema.optionalKey(
		Schema.Struct({ non_concepts: okfitConfigFields.fields.bundle.schema.fields.non_concepts }).annotate({
			title: "Bundle",
			description:
				"What the profile contributes to `[bundle]`: only `non_concepts`. The bundle's `name`, `path` and `profile` belong to the project.",
		}),
	),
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
	docs_presets: Schema.optionalKey(
		Schema.Array(ProfileDocsPreset).annotate({
			title: "Docs presets",
			description: "The docs-surface presets the profile offers, one per repository shape.",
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
 * One thing wrong with a manifest: where (`path` runs from the document root, `["codes", "missing-photo", "legacey"]`)
 * and what. The loader makes one finding of each.
 *
 * @public
 */
export interface ManifestProblem {
	readonly path: ReadonlyArray<string | number>;
	readonly message: string;
}

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();
const decodeStrict = Schema.decodeUnknownResult(ProfileManifest, { onExcessProperty: "error", errors: "all" });

/** A formatter path segment as a plain key or index. */
const segmentOf = (segment: PropertyKey | { readonly key: PropertyKey }): string | number => {
	const key = typeof segment === "object" ? segment.key : segment;
	return typeof key === "number" ? key : String(key);
};

/**
 * Decodes a parsed manifest strictly: a key the manifest does not know is a problem, not silence. It reports every
 * problem at once, each with its key path, in the order found: the schema's (an unknown key such as `[type.Recipe]`,
 * `[tag.x]` or `legacey = true` on a code, a bad value, a rule across tables) and, once the schema accepts the
 * manifest, the `[lint]` keys that set nothing (`[lint.recpes]`, from `unknownLintKeys`).
 */
const decodeManifest = (input: unknown): Result.Result<ProfileManifest, ReadonlyArray<ManifestProblem>> => {
	const decoded = decodeStrict(input);
	if (Result.isFailure(decoded)) {
		return Result.fail(
			formatIssues(decoded.failure.issue).issues.map((issue) => ({
				path: (issue.path ?? []).map(segmentOf),
				message: issue.message,
			})),
		);
	}
	const manifest = decoded.success;
	const owned = Object.entries(manifest.codes ?? {}).filter(([, declaration]) => declaration.legacy !== true);
	const unknown = unknownLintKeys(manifest.lint, {
		namespace: manifest.profile.name,
		codes: owned.map(([name]) => name),
	});
	return unknown.length === 0
		? Result.succeed(manifest)
		: Result.fail(unknown.map(({ path, message }) => ({ path, message })));
};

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
	/** The path service a memoized check may require: `yield* okfit.Path`. */
	readonly Path: typeof Path.Path;
	/** The digest service a memoized check may require: `yield* okfit.Digest`. */
	readonly Digest: typeof Digest.Digest;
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
 * read a code. Frozen: a member cannot be reassigned.
 *
 * @public
 */
export const Profile: {
	/** The schema of `okfit-profile.toml`; decode with {@link Profile.decodeManifest}. Its type is {@link (ProfileManifest:type)}. */
	readonly Manifest: typeof ProfileManifest;
	/** The `[profile]` table alone, to read `contract` from a manifest whose body this okfit cannot decode. */
	readonly Header: typeof ProfileHeader;
	/**
	 * The one documented way to decode a parsed manifest: strict, so an unknown key is a problem, and it reports every
	 * problem with its key path. Read the header first with {@link Profile.Header} to answer an unsupported contract.
	 */
	readonly decodeManifest: (input: unknown) => Result.Result<ProfileManifest, ReadonlyArray<ManifestProblem>>;
	/** The contract majors: the one this okfit writes and the inclusive range it loads. */
	readonly CONTRACT: ProfileContract;
	/**
	 * The five legacy profile codes and what each reports today. Frozen; it names no profile and gains no entry. A
	 * manifest's `default` for one must agree with it (the schema enforces that); the loader must also reject two
	 * profiles of one set that both lend the same bare code.
	 */
	readonly LEGACY_CODES: Readonly<Record<LegacyCode, LegacyCodeEntry>>;
	/** The shape of a local name, after the namespace, in a code or check id. */
	readonly LOCAL_NAME_PATTERN: RegExp;
	/** The shape of a profile's namespace: the pattern of `Reference.NAME_PATTERN`. */
	readonly NAMESPACE_PATTERN: RegExp;
	/** Whether `value` is one of the five legacy profile codes. */
	readonly isLegacyCode: (value: unknown) => value is LegacyCode;
	/** Whether `value` is a `<namespace>/<name>` name. */
	readonly isNamespacedName: (value: unknown) => value is NamespacedName;
	/**
	 * Whether `name` is a namespace no profile may take: `none`, a bare core `[lint]` key (today `stale`) or one of
	 * `core`, `okf`, `okfit`, `markdown`, `markdownlint`, `shape`, `style`, `security`, `profile`, `migrate`. Compared by lower
	 * casing, so it assumes a name that already fits the namespace pattern (decode refuses upper case and non-ASCII letters
	 * before it asks). The bare lint keys grow with `LintTable`: a one-word key added there reserves that namespace, and a
	 * published profile that used it then fails to decode.
	 */
	readonly isReservedNamespace: (name: string) => boolean;
	/** Whether `value` is a profile code: a namespaced `<namespace>/<name>` or a legacy code. */
	readonly isProfileCode: (value: unknown) => value is ProfileCode;
	/** Whether this okfit loads a profile written for contract major `contract`. */
	readonly supports: (contract: number) => boolean;
	/** A code or check id under a namespace: `qualify("recipes", "photos")` is `recipes/photos`. */
	readonly qualify: (namespace: string, name: string) => NamespacedName;
	/**
	 * A check's declared codes as the diagnostics spell them: a code the manifest declares `legacy` stays bare, any other
	 * declared code takes the profile's namespace, and a core code stays as written.
	 */
	readonly resolveCodes: (manifest: ProfileManifest, codes: ReadonlyArray<string>) => ReadonlyArray<string>;
	/** Where a finding with `code` renders in the JSON report: its `source`. */
	readonly reportSource: (code: DiagnosticCode) => "core.conformance" | "core.lint" | "profile";
} = Object.freeze({
	Manifest: ProfileManifest,
	Header: ProfileHeader,
	decodeManifest,
	CONTRACT,
	LEGACY_CODES,
	LOCAL_NAME_PATTERN,
	NAMESPACE_PATTERN: Reference.NAME_PATTERN,
	isLegacyCode,
	isNamespacedName,
	isReservedNamespace,
	isProfileCode: (value: unknown): value is ProfileCode => isLegacyCode(value) || isNamespacedName(value),
	supports: (contract: number): boolean =>
		Number.isInteger(contract) && contract >= CONTRACT.supported[0] && contract <= CONTRACT.supported[1],
	qualify: (namespace: string, name: string): NamespacedName => `${namespace}/${name}`,
	resolveCodes: (manifest: ProfileManifest, codes: ReadonlyArray<string>): ReadonlyArray<string> =>
		codes.map((code) => {
			const declared = manifest.codes !== undefined && Object.hasOwn(manifest.codes, code);
			if (!declared || manifest.codes?.[code]?.legacy === true) return code;
			return `${manifest.profile.name}/${code}`;
		}),
	reportSource: (code: DiagnosticCode): "core.conformance" | "core.lint" | "profile" => {
		if (isLegacyCode(code)) return LEGACY_CODES[code].source;
		if (isConformanceCode(code)) return "core.conformance";
		return isLintCode(code) ? "core.lint" : "profile";
	},
});
