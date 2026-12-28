import { Result, Schema } from "effect";
import type { AnyCheck } from "./Check.js";
import type { CodeSource } from "./CoreCode.js";
import type { DiagnosticCode } from "./Diagnostic.js";
import { codeSourceOf, isLintCode } from "./Diagnostic.js";
import { unknownFamilyKeys } from "./FamilyConfig.js";
import { MarkdownTable, okfitConfigFields } from "./OkfitConfig.js";
import type { PluginApi, PluginContract } from "./Plugin.js";
import {
	CONTRACT,
	CodeTables,
	DocsPresetTable,
	LayoutTable,
	LocalName,
	ProfileBundle,
	bundlePathProblem,
	coreCodeProblems,
	problemsOfIssue,
	profileTableProblems,
	supportsContract,
} from "./Plugin.js";
import { PluginName } from "./PluginTable.js";
import type { NamespacedName, ProfileCode } from "./ProfileCode.js";
import { LOCAL_NAME_PATTERN, isNamespacedName, isReservedNamespace } from "./ProfileCode.js";
import { Reference } from "./Reference.js";

/**
 * The profile contract's versions, which are the plugin contract's.
 *
 * @public
 */
export type ProfileContract = PluginContract;

const OUTSIDE_STATE = Schema.Literals(["git", "disk"]);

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

interface ManifestShape {
	readonly lint?: unknown;
	readonly overrides?: unknown;
	readonly codes?: object;
	readonly checks?: Readonly<Record<string, typeof ProfileCheckDeclaration.Type>>;
}

/** The cross-table rules the field schemas cannot hold: what a manifest may not say about its own codes and checks. */
const manifestProblems = (manifest: ManifestShape): ReadonlyArray<Schema.FilterIssue> => {
	const codes = manifest.codes ?? {};
	const problems: Array<Schema.FilterIssue> = [...coreCodeProblems(codes), ...profileTableProblems(manifest)];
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
		name: PluginName,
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
	bundle: Schema.optionalKey(ProfileBundle),
	types: okfitConfigFields.fields.types,
	tags: okfitConfigFields.fields.tags,
	styles: okfitConfigFields.fields.styles,
	lint: okfitConfigFields.fields.lint,
	markdown: Schema.optionalKey(MarkdownTable),
	overrides: okfitConfigFields.fields.overrides,
	codes: Schema.optionalKey(CodeTables),
	checks: Schema.optionalKey(
		Schema.Record(Schema.String, ProfileCheckDeclaration).check(Schema.isPropertyNames(LocalName)).annotate({
			title: "Checks",
			description: "The checks the profile's code module provides, keyed by name without the namespace.",
		}),
	),
	docs_presets: Schema.optionalKey(
		Schema.Array(DocsPresetTable).annotate({
			title: "Docs presets",
			description: "The docs-surface presets the profile offers, one per repository shape.",
		}),
	),
	layout: Schema.optionalKey(LayoutTable),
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

const decodeStrict = Schema.decodeUnknownResult(ProfileManifest, { onExcessProperty: "error", errors: "all" });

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
		return Result.fail(problemsOfIssue(decoded.failure.issue));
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
 * What a profile's code module receives: `register(api)`. It is what a plugin's `checks` receives.
 *
 * @public
 */
export type ProfileApi = PluginApi;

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
	supports: supportsContract,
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
