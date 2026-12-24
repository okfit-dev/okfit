import type { Effect, Path } from "effect";
import { Result, Schema, SchemaIssue } from "effect";
import type { Digest } from "effect/crypto";
import type { AnyCheck, Check } from "./Check.js";
import type { CodeSource } from "./CoreCode.js";
import type { Diagnostic, DiagnosticCode, DiagnosticRange } from "./Diagnostic.js";
import { ConformanceCode, codeSourceOf, isLintCode } from "./Diagnostic.js";
import type { DiagnosticFix } from "./DiagnosticFix.js";
import type { ProfileFacts } from "./Facts.js";
import { unknownFamilyKeys } from "./FamilyConfig.js";
import type { FileSelector } from "./FileScope.js";
import { shown, unsafeBodyProblem, unsafePathProblem, unsafeTextProblem } from "./internal/unsafeText.js";
import type { LintKey } from "./LintTable.js";
import { LintLevel, PROFILE_MAY_DEFAULT } from "./LintTable.js";
import { MarkdownTable, okfitConfigFields } from "./OkfitConfig.js";
import type { NamespacedName, ProfileCode } from "./ProfileCode.js";
import {
	LOCAL_NAME_PATTERN,
	RESERVED_LOCAL_NAMES,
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

/**
 * One `[codes.<name>]` declaration. `description` is a profile's own prose; `okfit context` and `describe_vocabulary`
 * print it (`codes`), cleaned with the engine's `untrustedLine` as a type's or a tag's description is, and whatever else
 * prints it must clean it the same way.
 */
const ProfileCodeDeclaration = Schema.Struct({
	description: Schema.String.annotate({ description: "What a finding with this code means." }),
	default: LintLevel.annotate({
		title: "Default severity",
		description: "The severity this code has when `[lint]` does not set one.",
	}),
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

/**
 * Why `value` is no path inside a bundle, or `undefined`. `okfit init` and `docs --preset` write what a manifest names
 * under the bundle root, so a path must be relative and stay inside it: no absolute path, no drive, no backslash, no
 * empty, `.` or `..` segment, and none of the hidden or control characters a file path is refused.
 */
const bundlePathProblem = (value: string): string | undefined => {
	if (value === "") return "is empty";
	const unsafe = unsafePathProblem(value);
	if (unsafe !== undefined) {
		return unsafe === "control-character"
			? "holds a control character (a newline included)"
			: "holds a bidi, zero-width or other invisible character";
	}
	if (value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:/u.test(value)) {
		return "is an absolute path; it must be relative to the bundle root";
	}
	if (value.includes("\\")) return "holds a backslash; a path is written with /";
	if (value.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
		return 'has an empty, "." or ".." segment, which could leave the bundle';
	}
	return undefined;
};

/** A path field of a manifest: a {@link bundlePathProblem}-free string, the value shown (never echoed) in the problem. */
const BundlePath = (description: string) =>
	Schema.String.annotate({ description }).check(
		Schema.makeFilter((value: string) => {
			const problem = bundlePathProblem(value);
			return problem === undefined || `${shown(value)} ${problem}`;
		}),
	);

/** `[layout]`: what `okfit init` scaffolds. */
const ProfileLayout = Schema.Struct({
	directories: Schema.Array(
		Schema.Struct({
			directory: BundlePath("A directory of the bundle, relative to its root."),
			type: Schema.String.annotate({ description: "The `[types.<Name>]` key of the concepts held there." }),
		}),
	).annotate({ description: "The concept directories the bundle starts with, each with its own index.md." }),
}).annotate({ title: "Profile layout", description: "What `okfit init` scaffolds." });

interface ManifestShape {
	readonly lint?: Readonly<Record<string, unknown>>;
	readonly overrides?: Readonly<
		Record<string, FileSelector & { readonly lint?: Readonly<Record<string, unknown>> | undefined }>
	>;
	readonly codes?: Readonly<Record<string, typeof ProfileCodeDeclaration.Type>>;
	readonly checks?: Readonly<Record<string, typeof ProfileCheckDeclaration.Type>>;
}

/**
 * The keys of one `[lint]`-shaped table (`at` is its path) that a profile may not set. A profile defaults its own codes and
 * the core codes about a bundle's content, never a trust, provenance, confinement or config code (PROFILE_MAY_DEFAULT is
 * the one list). A namespace table is a profile's own codes.
 */
const deniedLintProblems = (
	lint: Readonly<Record<string, unknown>> | undefined,
	at: ReadonlyArray<string>,
): ReadonlyArray<Schema.FilterIssue> =>
	Object.entries(lint ?? {}).flatMap(([key, level]) =>
		typeof level === "string" &&
		Object.hasOwn(PROFILE_MAY_DEFAULT, key) &&
		PROFILE_MAY_DEFAULT[key as LintKey] === false
			? [
					{
						path: [...at, key],
						issue: `a profile may not set a default for the core code "${key.replaceAll("_", "-")}" ([${at.join(".")}] ${key}): it guards trust, provenance, confinement or the config, so only the project's own config sets it`,
					},
				]
			: [],
	);

/** The cross-table rules the field schemas cannot hold: what a manifest may not say about its own codes and checks. */
const manifestProblems = (manifest: ManifestShape): ReadonlyArray<Schema.FilterIssue> => {
	const problems: Array<Schema.FilterIssue> = [];
	const codes = manifest.codes ?? {};
	for (const name of Object.keys(codes)) {
		if (isLintCode(name) || isConformanceCode(name)) {
			problems.push({
				path: ["codes", name],
				issue: `"${name}" is a core code; choose another name (a profile's codes are written with no namespace and okfit adds yours)`,
			});
		}
	}
	problems.push(...deniedLintProblems(manifest.lint, ["lint"]));
	for (const [id, override] of Object.entries(manifest.overrides ?? {})) {
		problems.push(...deniedLintProblems(override.lint, ["overrides", id, "lint"]));
		if (override.files === undefined && override.kinds === undefined) {
			problems.push({
				path: ["overrides", id],
				issue: `override "${id}" selects nothing: set files, kinds or both`,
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

/**
 * `[[docs_presets]]`: one docs-surface preset, as data. `name` and `description` are a profile's own prose: a printer
 * cleans them (`describe_vocabulary` does, with `untrustedLine`), so a new one must too.
 */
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
			file: BundlePath("The bundle-relative file the surface is written to."),
			frontmatter: Schema.Record(Schema.String, Schema.String)
				.annotate({
					description:
						"The frontmatter to write, key by key (type, status, title, description and the profile's own keys).",
				})
				.check(
					Schema.makeFilter((record: Readonly<Record<string, string>>) =>
						Object.entries(record).flatMap(([key, value]) => {
							const keyProblem = unsafePathProblem(key);
							const valueProblem = unsafeTextProblem(value);
							return [
								...(keyProblem === undefined
									? []
									: [{ path: [key], issue: `the key ${shown(key)} holds a hidden or control character` }]),
								...(valueProblem === undefined
									? []
									: [{ path: [key], issue: `the value ${shown(value)} holds a hidden or control character` }]),
							];
						}),
					),
				),
			body: Schema.String.annotate({ description: "The Markdown body to write." }).check(
				Schema.makeFilter((value: string) => {
					const problem = unsafeBodyProblem(value);
					return problem === undefined || `${shown(value)} holds a hidden or control character`;
				}),
			),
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
		// `version` and `description` are a profile's own prose; `okfit context` and `describe_vocabulary` print them
		// (`profile_source`), cleaned with the engine's `untrustedLine`, and whatever else prints one must clean it too.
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
 * `OkfitConfig`'s own pieces, so the definition tables (`[concepts]`, `[types]`, `[tags]`, `[lint]`,
 * `[markdown]`, `[overrides]`) and `[bundle] non_concepts` are the same schemas, `[profile]` adds the identity,
 * `[codes]` and `[checks]` add what the profile owns, `[[docs_presets]]` is the docs presets as data, and `[layout]` is
 * `okfit init`'s scaffolding.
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
	styles: okfitConfigFields.fields.styles,
	lint: okfitConfigFields.fields.lint,
	markdown: Schema.optionalKey(MarkdownTable),
	overrides: okfitConfigFields.fields.overrides,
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
 * manifest, the keys of `[lint]` and of each override's `lint` that set nothing (`[lint.recpes]`, from
 * `unknownFamilyKeys`).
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
	const unknown = unknownFamilyKeys(manifest, {
		namespace: manifest.profile.name,
		codes: Object.keys(manifest.codes ?? {}),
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
	/** The facts a profile may read, not every fact core has. */
	readonly Facts: typeof ProfileFacts;
	readonly Diagnostic: typeof Diagnostic;
	readonly DiagnosticRange: typeof DiagnosticRange;
	/** The change that settles a finding; its `edits` are `{ offset, length, content }` over the text its `range` is over. */
	readonly DiagnosticFix: typeof DiagnosticFix;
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
 * The profile contract: the manifest schema, the contract version and the helpers that read a code. Frozen: a member cannot be reassigned.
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
	/** The shape of a local name, after the namespace, in a code or check id. */
	readonly LOCAL_NAME_PATTERN: RegExp;
	/** The shape of a profile's namespace: the pattern of `Reference.NAME_PATTERN`. */
	readonly NAMESPACE_PATTERN: RegExp;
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
	/** Whether `value` is a profile code: a namespaced `<namespace>/<name>`. */
	readonly isProfileCode: (value: unknown) => value is ProfileCode;
	/** Whether this okfit loads a profile written for contract major `contract`. */
	readonly supports: (contract: number) => boolean;
	/** A code or check id under a namespace: `qualify("recipes", "photos")` is `recipes/photos`. */
	readonly qualify: (namespace: string, name: string) => NamespacedName;
	/**
	 * A check's declared codes as the diagnostics spell them: a code the manifest declares takes the profile's namespace,
	 * and a core code stays as written.
	 */
	readonly resolveCodes: (manifest: ProfileManifest, codes: ReadonlyArray<string>) => ReadonlyArray<string>;
	/**
	 * Why `value` is no place inside a bundle, or `undefined`: the rule the manifest's `[layout]` and preset paths are
	 * held to. A path must be relative, with `/` separators and no empty, `.` or `..` segment, and hold no control,
	 * bidi or other hidden character; the empty string is refused here too, so a caller that allows it (a finding with
	 * no file) tests for it first.
	 */
	readonly bundlePathProblem: (value: string) => string | undefined;
	/** Where a finding with `code` renders in the JSON report: its `source`. */
	readonly reportSource: (code: DiagnosticCode) => CodeSource;
} = Object.freeze({
	Manifest: ProfileManifest,
	Header: ProfileHeader,
	decodeManifest,
	CONTRACT,
	LOCAL_NAME_PATTERN,
	NAMESPACE_PATTERN: Reference.NAME_PATTERN,
	isNamespacedName,
	isReservedNamespace,
	isProfileCode: (value: unknown): value is ProfileCode => isNamespacedName(value),
	supports: (contract: number): boolean =>
		Number.isInteger(contract) && contract >= CONTRACT.supported[0] && contract <= CONTRACT.supported[1],
	qualify: (namespace: string, name: string): NamespacedName => `${namespace}/${name}`,
	resolveCodes: (manifest: ProfileManifest, codes: ReadonlyArray<string>): ReadonlyArray<string> =>
		codes.map((code) => {
			const declared = manifest.codes !== undefined && Object.hasOwn(manifest.codes, code);
			if (!declared) return code;
			return `${manifest.profile.name}/${code}`;
		}),
	bundlePathProblem,
	reportSource: codeSourceOf,
});
