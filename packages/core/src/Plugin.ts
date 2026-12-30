import type { Effect, Path } from "effect";
import { Result, Schema } from "effect";
import type { Digest } from "effect/crypto";
import type { AnyCheck, Check } from "./Check.js";
import type { Diagnostic, DiagnosticRange } from "./Diagnostic.js";
import { ConformanceCode, isLintCode } from "./Diagnostic.js";
import type { DiagnosticFix } from "./DiagnosticFix.js";
import type { ProfileFacts } from "./Facts.js";
import { unknownFamilyKeys } from "./FamilyConfig.js";
import { problemsOfIssue, thrownText } from "./internal/schemaProblems.js";
import { shown, unsafeBodyProblem, unsafePathProblem, unsafeTextProblem } from "./internal/unsafeText.js";
import type { LintKey } from "./LintTable.js";
import { LintLevel, PROFILE_MAY_DEFAULT, isTable } from "./LintTable.js";
import type { NamespacedCode } from "./Namespace.js";
import {
	BUILTIN_NAMESPACE,
	LOCAL_NAME_PATTERN,
	RESERVED_LOCAL_NAMES,
	isNamespacedCode,
	reservedNamespaceReason,
} from "./Namespace.js";
import type { OkfitConfig } from "./OkfitConfig.js";
import { MarkdownTable, okfitConfigFields } from "./OkfitConfig.js";
import { PluginNameShape } from "./PluginTable.js";
import type { StyleSource } from "./StyleBook.js";
import { styleNameProblem } from "./StyleBook.js";
import { StyleDefinition, StyleGroup, StyleRule } from "./StyleRule.js";

/**
 * The plugin contract's versions: the major this okfit writes and the inclusive range of majors it loads. A definition
 * declares the major it was written for in `contract`, which `definePlugin` writes.
 *
 * @public
 */
export interface PluginContract {
	readonly current: number;
	/** The lowest and the highest major okfit loads, both inclusive. */
	readonly supported: readonly [number, number];
}

const CONTRACT: PluginContract = Object.freeze({ current: 1, supported: Object.freeze([1, 1] as const) });

/** Whether this okfit loads what was written for contract major `contract`. */
const supportsContract = (contract: number): boolean =>
	Number.isInteger(contract) && contract >= CONTRACT.supported[0] && contract <= CONTRACT.supported[1];

/**
 * The values of the running okfit that a plugin's `checks` receives. A plugin builds its checks and its Effects with
 * these, not with its own copy of `@okfit/core` or `effect`, because a repository's dependencies and a globally installed
 * okfit resolve different copies and the runner cannot run an Effect from another.
 *
 * @public
 */
export interface PluginApi {
	/** The contract major this okfit writes (`Plugin.CONTRACT.current`). */
	readonly contract: number;
	readonly Check: typeof Check;
	/** The facts a plugin may read, not every fact core has. */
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

/** What a check of a definition's tables found: where, and what to say. A {@link Schema.FilterIssue} in one form. */
interface TableProblem {
	readonly path: ReadonlyArray<string | number>;
	readonly issue: string;
}

const isConformanceCode = (code: string): boolean => (ConformanceCode.literals as ReadonlyArray<string>).includes(code);

/** A code's or a check's name, without its namespace. */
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

/**
 * One entry of `codes`. `description` is a plugin's own prose; `okfit context` and `describe_vocabulary`
 * print it (`codes`), cleaned with the engine's `untrustedLine` as a type's or a tag's description is, and whatever else
 * prints it must clean it the same way.
 */
const CodeDeclaration = Schema.Struct({
	description: Schema.String.annotate({ description: "What a finding with this code means." }),
	default: LintLevel.annotate({
		title: "Default severity",
		description: "The severity this code has when `[lint]` does not set one.",
	}),
}).annotate({ title: "Code", description: "One entry of `codes`." });

/** `codes`: every code by its name without the namespace. */
const CodeTables = Schema.Record(Schema.String, CodeDeclaration)
	.check(Schema.isPropertyNames(LocalName))
	.annotate({ title: "Codes", description: "The codes the definition owns, keyed by name without the namespace." });

/** What a profile gives to `[bundle]`. */
const ProfileBundle = Schema.Struct({
	non_concepts: okfitConfigFields.fields.bundle.schema.fields.non_concepts,
}).annotate({
	title: "Bundle",
	description:
		"What the profile contributes to `[bundle]`: only `non_concepts`. The bundle's `name`, `path` and `profile` belong to the project.",
});

/**
 * Why `value` is no path inside a bundle, or `undefined`. `okfit init` and `docs --preset` write what a profile names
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

/** A path field of a profile: a {@link bundlePathProblem}-free string, the value shown (never echoed) in the problem. */
const BundlePath = (description: string) =>
	Schema.String.annotate({ description }).check(
		Schema.makeFilter((value: string) => {
			const problem = bundlePathProblem(value);
			return problem === undefined || `${shown(value)} ${problem}`;
		}),
	);

/** A profile's `layout`: what `okfit init` scaffolds. */
const LayoutTable = Schema.Struct({
	directories: Schema.Array(
		Schema.Struct({
			directory: BundlePath("A directory of the bundle, relative to its root."),
			type: Schema.String.annotate({ description: "The `[types.<Name>]` key of the concepts held there." }),
		}),
	).annotate({ description: "The concept directories the bundle starts with, each with its own index.md." }),
}).annotate({ title: "Profile layout", description: "What `okfit init` scaffolds." });

/**
 * One entry of `docs_presets`: a docs-surface preset, as data. `name` and `description` are a profile's own prose: a printer
 * cleans them (`describe_vocabulary` does, with `untrustedLine`), so a new one must too.
 */
const DocsPresetTable = Schema.Struct({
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
}).annotate({ title: "Docs preset", description: "One entry of `docs_presets`." });

/** The names of `codes` that core has taken. */
const coreCodeProblems = (codes: object): ReadonlyArray<TableProblem> =>
	Object.keys(codes)
		.filter((name) => isLintCode(name) || isConformanceCode(name))
		.map((name) => ({
			path: ["codes", name],
			issue: `"${name}" is a core code; choose another name (codes are written with no namespace and okfit adds yours)`,
		}));

/**
 * The keys of one `[lint]`-shaped table (`at` is its path) that a profile may not set. A profile defaults its own codes and
 * the core codes about a bundle's content, never a trust, provenance, confinement or config code (PROFILE_MAY_DEFAULT is
 * the one list). A namespace table is a profile's own codes.
 */
const deniedLintProblems = (
	lint: Readonly<Record<string, unknown>> | undefined,
	at: ReadonlyArray<string>,
): ReadonlyArray<TableProblem> =>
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

const tableOf = (value: unknown): Readonly<Record<string, unknown>> => (isTable(value) ? value : {});

/**
 * What the `lint` and the `overrides` of one profile may not say, each problem's path under `at`. The tables may be ones
 * no schema has judged: what has the wrong form is left to the schema.
 */
const profileTableProblems = (
	tables: { readonly lint?: unknown; readonly overrides?: unknown },
	at: ReadonlyArray<string>,
): ReadonlyArray<TableProblem> => [
	...deniedLintProblems(tableOf(tables.lint), [...at, "lint"]),
	...Object.entries(tableOf(tables.overrides)).flatMap(([id, value]) => {
		const override = tableOf(value);
		const path = [...at, "overrides", id];
		return [
			...deniedLintProblems(tableOf(override.lint), [...path, "lint"]),
			...(override.files === undefined && override.kinds === undefined
				? [{ path, issue: `override "${id}" selects nothing: set files, kinds or both` }]
				: []),
		];
	}),
];

/**
 * One entry of a plugin's `codes`: what a finding with the code means, and the severity it has when `[lint]` sets none.
 *
 * @public
 */
export interface PluginCode {
	readonly description: string;
	readonly default: LintLevel;
}

/**
 * A profile: what a bundle gets when it chooses it. `types` and `tags` are names of the plugin's own, and either left out
 * takes all the plugin has.
 *
 * @public
 */
export interface ProfileDefinition {
	readonly description?: string;
	readonly types?: ReadonlyArray<string>;
	readonly tags?: ReadonlyArray<string>;
	readonly concepts?: NonNullable<OkfitConfig["concepts"]>;
	/** The one key of `[bundle]` a profile gives; the rest belong to the project. */
	readonly bundle?: Pick<NonNullable<OkfitConfig["bundle"]>, "non_concepts">;
	/** Severities of the plugin's own codes and of core's codes about content ({@link PROFILE_MAY_DEFAULT}). */
	readonly lint?: NonNullable<OkfitConfig["lint"]>;
	readonly markdown?: Pick<NonNullable<OkfitConfig["markdown"]>, "rules">;
	readonly overrides?: NonNullable<OkfitConfig["overrides"]>;
	/** What `okfit init` scaffolds. */
	readonly layout?: ProfileLayout;
	/** The docs-surface presets the profile offers, one per repository shape. */
	readonly docs_presets?: ReadonlyArray<ProfileDocsPreset>;
}

/**
 * What `okfit init` scaffolds: the concept directories a bundle starts with, each with its own index.md. A directory is
 * relative to the bundle root, and `type` is the concept type held there.
 *
 * @public
 */
export interface ProfileLayout {
	readonly directories: ReadonlyArray<{ readonly directory: string; readonly type: string }>;
}

/**
 * One docs-surface preset: the Surface concepts it writes for one repository shape. `additive` says that it layers on
 * another preset instead of replacing a repository's surfaces.
 *
 * @public
 */
export interface ProfileDocsPreset {
	readonly name: string;
	readonly description: string;
	readonly additive: boolean;
	readonly surfaces: ReadonlyArray<{
		readonly file: string;
		readonly frontmatter: Readonly<Record<string, string>>;
		readonly body: string;
	}>;
}

/**
 * A plugin: the default export of its module. The top level is what the plugin defines; a {@link ProfileDefinition} is
 * what a bundle gets when it chooses it. Write one with `definePlugin` from `@okfit/sdk`, which sets `contract`, and read
 * an untrusted one with {@link Plugin.decode}. Its texts are the plugin's own prose: what prints one must clean it.
 *
 * @public
 */
export interface PluginDefinition {
	/** The contract major the plugin was written for. */
	readonly contract: 1;
	/** The plugin's name, which is also the namespace of its codes, checks, styles and profiles. */
	readonly name: string;
	readonly description?: string;
	readonly types?: NonNullable<OkfitConfig["types"]>;
	readonly tags?: NonNullable<OkfitConfig["tags"]>;
	/** The groups its writing-style rules are shown under, by name. */
	readonly style_groups?: Readonly<Record<string, StyleGroup>>;
	/** Its writing-style rules, by name. A rule does nothing until a style includes it. */
	readonly style_rules?: Readonly<Record<string, StyleRule>>;
	/** Its writing styles, by name. A bundle selects one with `[bundle] style`. */
	readonly styles?: Readonly<Record<string, StyleDefinition>>;
	/**
	 * Adds to the graph of rules by hand what the three tables cannot say. It gets okfit's own `Graph` and `Option`, and the
	 * graph of the plugins declared before this one and of its own tables; it returns that graph, changed, or a new one.
	 */
	readonly style_graph?: NonNullable<StyleSource["style_graph"]>;
	/** The codes the plugin's checks emit, keyed by name without the namespace. */
	readonly codes?: Readonly<Record<string, PluginCode>>;
	readonly profiles?: Readonly<Record<string, ProfileDefinition>>;
	/** The plugin's checks, built with what okfit passes in and never with a copy of Effect the plugin imports. */
	readonly checks?: (okfit: PluginApi) => ReadonlyArray<AnyCheck>;
}

/**
 * One thing wrong with a definition: where (`path` runs from its root, `["codes", "missing-photo", "legacey"]`) and what.
 * `contract-unsupported` is a definition for a contract this okfit does not load: it is then the only problem, because
 * nothing else of it was judged.
 *
 * @public
 */
export interface PluginProblem {
	readonly kind: "invalid" | "contract-unsupported";
	readonly path: ReadonlyArray<string | number>;
	readonly message: string;
}

const NO_PROFILE = "none";

const ProfileName = Schema.String.annotate({
	title: "Profile name",
	description:
		"The profile's name in the plugin: a lower-case letter, then lower-case letters, digits or hyphens, up to 64 characters in all.",
	examples: ["cookbook"],
}).check(
	Schema.isPattern(LOCAL_NAME_PATTERN),
	Schema.makeFilter(
		(name: string) => name !== NO_PROFILE || '"none" is reserved: `[bundle] profile = "none"` means no profile at all',
	),
);

const names = (what: string) =>
	Schema.optionalKey(
		Schema.Array(Schema.String).annotate({
			description: `The names of the plugin's ${what} the profile brings. Absent: all of them.`,
		}),
	);

const ProfileFields = Schema.Struct({
	description: Schema.optionalKey(Schema.String),
	types: names("types"),
	tags: names("tags"),
	concepts: okfitConfigFields.fields.concepts,
	bundle: Schema.optionalKey(ProfileBundle),
	lint: okfitConfigFields.fields.lint,
	markdown: Schema.optionalKey(MarkdownTable),
	overrides: okfitConfigFields.fields.overrides,
	layout: Schema.optionalKey(LayoutTable),
	docs_presets: Schema.optionalKey(Schema.Array(DocsPresetTable)),
} satisfies Readonly<Record<keyof ProfileDefinition, unknown>>);

const NOT_MADE = "a plugin's definition has `contract: 1`, which `definePlugin` of @okfit/sdk adds";

/** A function of the plugin, kept as it is and not called. */
const functionThat = <F>(does: string) =>
	Schema.declare((value: unknown): value is F => typeof value === "function", {
		message: `Expected a function that ${does}`,
	});

const PluginFields = Schema.Struct({
	contract: Schema.Literal(1)
		.annotate({ message: NOT_MADE })
		.pipe(Schema.annotateKey({ messageMissingKey: NOT_MADE })),
	name: PluginNameShape,
	description: Schema.optionalKey(Schema.String),
	types: okfitConfigFields.fields.types,
	tags: okfitConfigFields.fields.tags,
	style_groups: Schema.optionalKey(Schema.Record(Schema.String, StyleGroup)),
	style_rules: Schema.optionalKey(Schema.Record(Schema.String, StyleRule)),
	styles: Schema.optionalKey(Schema.Record(Schema.String, StyleDefinition)),
	style_graph: Schema.optionalKey(
		functionThat<NonNullable<PluginDefinition["style_graph"]>>("takes the graph of style rules and returns a graph"),
	),
	codes: Schema.optionalKey(CodeTables),
	profiles: Schema.optionalKey(Schema.Record(Schema.String, ProfileFields)),
	checks: Schema.optionalKey(
		functionThat<NonNullable<PluginDefinition["checks"]>>("takes what okfit passes in and returns the checks"),
	),
} satisfies Readonly<Record<keyof PluginDefinition, unknown>>);

const decodeFields = Schema.decodeUnknownResult(PluginFields, { onExcessProperty: "error", errors: "all" });

/** The names `listed` holds that `defined` does not define, as own keys. */
const undefinedNames = (
	kind: "type" | "tag",
	listed: unknown,
	defined: object,
	at: ReadonlyArray<string>,
): ReadonlyArray<TableProblem> =>
	(Array.isArray(listed) ? listed : []).flatMap((name: unknown, index) =>
		typeof name !== "string" || Object.hasOwn(defined, name)
			? []
			: [
					{
						path: [...at, index],
						issue: `the profile lists the ${kind} ${shown(name)}, which the plugin does not define`,
					},
				],
	);

const decodeCodeName = Schema.decodeUnknownResult(LocalName, { errors: "all" });
const decodeProfileName = Schema.decodeUnknownResult(ProfileName, { errors: "all" });

/** The keys of the table `key` that `decode` refuses. A record's own check of its keys is silent while a value is wrong. */
const nameProblems = (key: string, table: object, decode: typeof decodeCodeName): ReadonlyArray<TableProblem> =>
	Object.keys(table).flatMap((name) => {
		const named = decode(name);
		return Result.isSuccess(named)
			? []
			: problemsOfIssue(named.failure.issue).map(({ message }) => ({ path: [key, name], issue: message }));
	});

/** The names of the three style tables that are none. */
const styleNameProblems = (plugin: Readonly<Record<string, unknown>>): ReadonlyArray<TableProblem> =>
	(
		[
			["style_groups", "group"],
			["style_rules", "rule"],
			["styles", "style"],
		] as const
	).flatMap(([key, kind]) =>
		Object.keys(tableOf(plugin[key])).flatMap((name) => {
			const issue = styleNameProblem(kind, name);
			return issue === undefined ? [] : [{ path: [key, name], issue }];
		}),
	);

/**
 * What the fields' schema cannot say of a definition, read from the raw value so that a mistake the schema finds elsewhere
 * hides none of these. Whatever has the wrong form is the schema's to report.
 */
const tableProblems = (plugin: Readonly<Record<string, unknown>>, builtin: boolean): ReadonlyArray<TableProblem> => {
	const { name } = plugin;
	const reserved =
		typeof name === "string" && !(builtin && name === BUILTIN_NAMESPACE) ? reservedNamespaceReason(name) : undefined;
	const codes = tableOf(plugin.codes);
	const profiles = tableOf(plugin.profiles);
	const own = { name: String(name), codes: Object.keys(codes), profiles: Object.keys(profiles) };
	return [
		...(reserved === undefined ? [] : [{ path: ["name"], issue: reserved }]),
		...Object.keys(ProfileFields.fields)
			.filter((key) => !Object.hasOwn(PluginFields.fields, key) && Object.hasOwn(plugin, key))
			.map((key) => ({ path: [key], issue: `\`${key}\` belongs to a profile: write it as profiles.<name>.${key}` })),
		...nameProblems("codes", codes, decodeCodeName),
		...coreCodeProblems(codes),
		...nameProblems("profiles", profiles, decodeProfileName),
		...styleNameProblems(plugin),
		...Object.entries(profiles).flatMap(([id, value]) => {
			const profile = tableOf(value);
			const at = ["profiles", id];
			const lint = {
				lint: tableOf(profile.lint),
				overrides: Object.fromEntries(
					Object.entries(tableOf(profile.overrides)).map(([key, override]) => [
						key,
						{ lint: tableOf(tableOf(override).lint) },
					]),
				),
			} as Pick<OkfitConfig, "lint" | "overrides">;
			return [
				...undefinedNames("type", profile.types, tableOf(plugin.types), [...at, "types"]),
				...undefinedNames("tag", profile.tags, tableOf(plugin.tags), [...at, "tags"]),
				...profileTableProblems(profile, at),
				...unknownFamilyKeys(lint, [own]).map(({ path, message }) => ({
					path: [...at, ...path],
					issue: message,
				})),
			];
		}),
	];
};

const invalid = (path: PluginProblem["path"], message: string): PluginProblem => ({ kind: "invalid", path, message });

/** {@link Plugin.decode} over a value whose own code may still throw while it is read. */
const judge = (input: unknown, builtin: boolean): Result.Result<PluginDefinition, ReadonlyArray<PluginProblem>> => {
	const plugin = tableOf(input);
	const { contract } = plugin;
	// Another contract may have another shape, so nothing else of it is judged.
	if (typeof contract === "number" && Number.isInteger(contract) && contract >= 1 && !supportsContract(contract)) {
		const [lowest, highest] = CONTRACT.supported;
		const supported = lowest === highest ? `${lowest}` : `${lowest} to ${highest}`;
		return Result.fail([
			{
				kind: "contract-unsupported",
				path: ["contract"],
				message: `the plugin was written for contract ${contract}; this okfit supports ${supported}`,
			},
		]);
	}
	const decoded = decodeFields(input);
	const ours = tableProblems(plugin, builtin);
	if (Result.isSuccess(decoded) && ours.length === 0) return Result.succeed(decoded.success);
	// A key may have several problems, each told once. Where okfit judges a key itself, its words say more than the schema's do.
	const byPath = new Map<string, ReadonlyArray<PluginProblem>>();
	for (const { path, message } of Result.isFailure(decoded) ? problemsOfIssue(decoded.failure.issue) : []) {
		const at = JSON.stringify(path);
		const told = byPath.get(at) ?? [];
		if (!told.some((problem) => problem.message === message)) byPath.set(at, [...told, invalid(path, message)]);
	}
	for (const { path, issue } of ours) byPath.set(JSON.stringify(path), [invalid(path, issue)]);
	return Result.fail([...byPath.values()].flat());
};

/**
 * The plugin contract: the one way to read a plugin's definition, and the contract's versions.
 *
 * @public
 */
export const Plugin: {
	/**
	 * Decodes a plugin's definition strictly: a key it does not know is a problem, and it reports every problem at once, each
	 * with its key path. It calls nothing the plugin gives, `checks` and `style_graph` included, and it never throws: a definition that
	 * throws while it is read is one problem. A message may quote the plugin's own text, so what prints one must clean it.
	 *
	 * `builtin` is for the plugins okfit ships, the only ones that may be named `okfit`.
	 */
	readonly decode: (
		input: unknown,
		options?: { readonly builtin?: boolean },
	) => Result.Result<PluginDefinition, ReadonlyArray<PluginProblem>>;
	/** The contract majors: the one this okfit writes and the inclusive range it loads. */
	readonly CONTRACT: PluginContract;
	/** The shape of the name after the namespace, in a code or a check id. */
	readonly LOCAL_NAME_PATTERN: RegExp;
	/** The code or the check id `name` of the plugin `plugin`: `qualify("recipes", "photos")` is `recipes/photos`. */
	readonly qualify: (plugin: string, name: string) => NamespacedCode;
	/** Whether `value` has the form of a plugin's code, `<plugin>/<name>`; a code of a family core owns does not. */
	readonly isCode: (value: unknown) => value is NamespacedCode;
	/**
	 * Why `value` is no place inside a bundle, or `undefined`: the rule a profile's `layout` and preset paths are held to. A
	 * path must be relative, with `/` separators and no empty, `.` or `..` segment, and hold no control, bidi or other hidden
	 * character; the empty string is refused here too, so a caller that allows it (a finding with no file) tests for it first.
	 */
	readonly bundlePathProblem: (value: string) => string | undefined;
} = Object.freeze({
	decode: (input: unknown, options?: { readonly builtin?: boolean }) => {
		try {
			return judge(input, options?.builtin === true);
		} catch (thrown) {
			return Result.fail([invalid([], `the definition could not be read: ${thrownText(thrown)}`)]);
		}
	},
	CONTRACT,
	LOCAL_NAME_PATTERN,
	qualify: (plugin: string, name: string): NamespacedCode => `${plugin}/${name}`,
	isCode: isNamespacedCode,
	bundlePathProblem,
});
