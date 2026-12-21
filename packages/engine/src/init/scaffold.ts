import type { FrontmatterWriteError, MarkdownParseError } from "@effected/markdown";
import { MarkdownDocument, MarkdownFrontmatter, MarkdownParseOptions } from "@effected/markdown";
import { YamlFrontmatter } from "@effected/markdown/yaml";
import type { OkfitConfig, ProfileManifest, ScaffoldError } from "@okfit/core";
import { Bundle, Concept, ConceptId, Derive, LoadedConcept, OkfVersion, SCHEMA_DIRECTIVE, Scaffold } from "@okfit/core";
import type { DateTime } from "effect";
import { Effect, Option, Result, Schema } from "effect";

/** `.config/okfit.toml`, relative to the project root (C-10). @public */
export const CONFIG_RELATIVE_PATH = ".config/okfit.toml";

/**
 * C-1's three project-level names, in precedence order. `init` refuses when
 * ANY of them already exists in the target directory (C-9), so a fresh
 * `okfit init` beside a hand-written `.okfit.toml` cannot silently write a
 * second config the discovery order then shadows.
 *
 * Scope is `projectRoot` only, never the upward chain: an ancestor's config
 * is a legitimate discovery hit, not a collision.
 *
 * @public
 */
export const PROJECT_CONFIG_NAMES = [".okfit.toml", "okfit.toml", ".config/okfit.toml"] as const;

/**
 * What `init` scaffolds from a profile: the manifest's `[layout]`, the concept directories the bundle starts with, each
 * with its own `index.md`.
 *
 * @public
 */
export type ScaffoldLayout = NonNullable<ProfileManifest["layout"]>;

/** The three files at a bundle's root that `init` writes: the same for every profile (OKF 0.3 reserves `index.md` and `log.md`). */
const ROOT_FILES = { index: "index.md", log: "log.md", project: "project.md" } as const;

/** @public */
export interface ScaffoldOptions {
	/** Absolute. */
	readonly projectRoot: string;
	/** Absolute; `<projectRoot>/<bundle.path>`. */
	readonly bundleRoot: string;
	/** The resolved profile's `[layout]`. */
	readonly layout: ScaffoldLayout;
	/** The name written into the config and the log entry. */
	readonly profileName: string;
	/** `basename(projectRoot)` — `project.md`'s `title` (K-26). */
	readonly projectTitle: string;
	/** The `okf_version` written into the root `index.md`. */
	readonly okfVersion: string;
	/** `YYYY-MM-DD`, derived from the CLI's `now` (K-25, K-47). */
	readonly today: string;
	/**
	 * The text of `project.md`, as the resolved config's `Project` scaffold rendered it ({@link projectFrom}). Absent: the
	 * built-in template, the text `init` wrote before a profile could declare one. It is written as given, at the bundle root
	 * whatever file name the scaffold's own pattern says, and the root `index.md` lists it by what it says.
	 */
	readonly project?: string;
}

/** One file `init` will write. Pure data; this module imports no `FileSystem`. @public */
export interface ScaffoldFile {
	/** Absolute. */
	readonly path: string;
	readonly contents: string;
}

/**
 * K-23: the THIN override only — never the merged config. `bundle.path` is
 * the bundle root relative to the project root; `extensions: {}` satisfies
 * `OkfitConfig`'s one non-optional field (`CORE/OkfitConfig.ts:164`).
 * Everything else resolves from `DEFAULTS` and the profile at load time.
 * `actors.agent` is deliberately absent (K-24, P-17).
 *
 * @public
 */
export const configValue = (options: ScaffoldOptions & { readonly bundlePath: string }): OkfitConfig => ({
	bundle: { path: options.bundlePath, profile: options.profileName },
	extensions: {},
});

/**
 * Every path `init` will create, absolute, in write order, for the K-28
 * pre-flight: the three project-level config names, the bundle root's
 * `index.md`/`log.md`/`project.md`, then one `index.md` per layout directory
 * in `layout`'s own declared order — never re-sorted here. `Derive.renderIndex`
 * sorts its own `Subdirectories` section independently (C13), so this
 * function's order has no bearing on the rendered index text.
 *
 * @public
 */
export const targetPaths = (options: ScaffoldOptions): ReadonlyArray<string> => [
	...PROJECT_CONFIG_NAMES.map((name) => `${options.projectRoot}/${name}`),
	`${options.bundleRoot}/${ROOT_FILES.index}`,
	`${options.bundleRoot}/${ROOT_FILES.log}`,
	`${options.bundleRoot}/${ROOT_FILES.project}`,
	...options.layout.directories.map((directory) => `${options.bundleRoot}/${directory.directory}/${ROOT_FILES.index}`),
];

/**
 * The root config `okfit init --knowledge-repo` writes: `bundle_set.discover` names the `okfit.toml` of each
 * top-level bundle directory, there is no `[bundle]` table (the repository holds no bundle of its own), and the
 * `[contribute]` policy is a commented block with one realistic value per key, so uncommenting it decodes.
 * Written verbatim, because a commented block cannot ride the config writer.
 *
 * @public
 */
export const KNOWLEDGE_REPO_CONFIG: string = [
	SCHEMA_DIRECTIVE.trimEnd(),
	"",
	"[bundle_set]",
	'discover = ["*/okfit.toml"]',
	"",
	"# How to contribute to this knowledge repository. Uncomment to set a policy.",
	"# [contribute]",
	'# flow = "pull-request"',
	'# branch = "okf/{topic}"',
	'# merge = "auto-squash"',
	"# signed = true",
	'# needs_approval = [".github/**", "**/okfit.toml"]',
	"",
].join("\n");

/**
 * `okfit init --knowledge-repo`'s one file, `okfit.toml` at the project root, plus the three config names the
 * overwrite pre-flight must see (C-9), in `PROJECT_CONFIG_NAMES` order.
 *
 * @public
 */
export const knowledgeRepoTargets = (
	projectRoot: string,
): { readonly file: ScaffoldFile; readonly paths: ReadonlyArray<string> } => ({
	file: { path: `${projectRoot}/okfit.toml`, contents: KNOWLEDGE_REPO_CONFIG },
	paths: PROJECT_CONFIG_NAMES.map((name) => `${projectRoot}/${name}`),
});

/**
 * `project.md` through the `Project` scaffold of `config`: the declared `[types.Project.scaffold]` rendered with the
 * project's title as its one option, no actor and no `generated` block, so the file is what a profile's own `Project`
 * scaffold says. `None` when the config declares no `Project` scaffold (the derived scaffold every type has is not
 * the built-in template, so a profile with none keeps today's text); `Some(failure)` when the declared scaffold cannot
 * make the file (a required option other than `title`, a template naming an option it does not take, a title the scaffold
 * refuses), which the caller reports before it falls back to the template. Pure.
 *
 * @public
 */
export const projectFrom = (
	config: OkfitConfig,
	projectTitle: string,
	now: DateTime.Utc,
): Option.Option<Result.Result<string, ScaffoldError>> => {
	const types = config.types;
	if (types === undefined || !Object.hasOwn(types, "Project") || types.Project?.scaffold === undefined) {
		return Option.none();
	}
	return Option.some(
		Scaffold.of("Project", config).pipe(
			Result.flatMap((definition) => Scaffold.render(definition, { title: projectTitle }, { now })),
			Result.map((rendered) => rendered.text),
		),
	);
};

/** Frontmatter capture on — the write seam's own precondition (`MD/index.d.ts:1907-1920`; `CORE/internal/reserved.ts:15` precedent). */
const PARSE_OPTIONS = MarkdownParseOptions.make({ frontmatter: true });

/**
 * The four keys `project.md` actually carries (contract section 3.4's
 * worked transcript) — deliberately NOT the full `Concept` class. `Concept`'s
 * `extensions` and `raw` fields are required, not `optionalKey`
 * (`CORE/Concept.ts:39-40`), so encoding a `Concept.make` value through
 * `Concept` itself would serialize `extensions: {}` and `raw: {}` into the
 * frontmatter block too (verified: `Schema.encodeSync(Concept)` against a
 * `Concept.make` value with empty `extensions`/`raw` includes both keys,
 * this session). `Bundle.load` re-decodes a file written with this narrower
 * schema exactly as it would one written with the full class —
 * `internal/conceptDecode.ts` derives `extensions`/`raw` from whatever keys
 * the frontmatter block actually carries, never from what wrote it (verified
 * with a `Bundle.load` round trip, this session) — so the narrower schema
 * costs nothing at read time and matches the transcript byte-for-byte.
 */
const ProjectFrontmatter = Schema.Struct({
	type: Schema.Literal("Project"),
	title: Schema.String,
	description: Schema.String,
	status: Schema.Literals(["draft", "stable", "deprecated"]),
});

const BUNDLE_DESCRIPTION = "What this project is, how it is built, and why it is built that way.";

const PROJECT_DESCRIPTION = "What this project is, its boundaries, and its non-goals.";

const capitalize = (name: string): string => `${name.charAt(0).toUpperCase()}${name.slice(1)}`;

const projectBody = (title: string): string =>
	[
		`# ${title}`,
		"",
		"## Purpose",
		"",
		"Describe what this project is for in one paragraph.",
		"",
		"## Boundaries",
		"",
		"Describe what this project owns and what it deliberately leaves to others.",
		"",
		"## Non-goals",
		"",
		"List what this project will not do, so a reader never infers it from silence.",
		"",
	].join("\n");

/**
 * The three root markdown files and the per-directory indexes (K-25 to
 * K-27, K-59). `project.md`'s frontmatter is written with
 * `MarkdownFrontmatter.setToString` — the INSERT path, since the body below
 * carries no frontmatter block of its own (`MD/index.d.ts:1959`,
 * `FrontmatterWriteError`'s own doc comment: "a document with no frontmatter
 * capture is the insert path, not an error"). The root `index.md` is
 * `Derive.renderIndex` over a `LoadedConcept` this function synthesizes from
 * the just-rendered `project.md` text, re-parsed with `MarkdownDocument.parse`
 * (K-59; `renderIndex` reads only `frontmatter.type`/`title`/`description`
 * and `path`, never `document`, `CORE/Derive.ts:75-101`, so the synthesized
 * value is faithful). Each per-directory `index.md` is the literal
 * `# <Directory>` — NOT `Derive.renderIndex`, which returns the empty string
 * for an empty concept list with no options (contract Judge notes item 2).
 *
 * @public
 */
export const files = (
	options: ScaffoldOptions,
): Effect.Effect<ReadonlyArray<ScaffoldFile>, MarkdownParseError | FrontmatterWriteError> =>
	Effect.gen(function* () {
		const { bundleRoot, layout, profileName, projectTitle, today } = options;

		const frontmatterData = {
			type: "Project" as const,
			title: projectTitle,
			description: PROJECT_DESCRIPTION,
			status: "draft" as const,
		};

		// The root index lists the file by what it says (`renderIndex` reads its type, title and description, never its
		// document). A scaffold's text is read as the loader reads it, and a text that does not load as a concept lists
		// nothing; the built-in template's concept is built from the values it was written with.
		const [projectText, projectConcept] =
			options.project === undefined
				? yield* Effect.gen(function* () {
						const text = yield* MarkdownFrontmatter.setToString(ProjectFrontmatter, YamlFrontmatter)(
							yield* MarkdownDocument.parse(projectBody(projectTitle), PARSE_OPTIONS),
							frontmatterData,
						);
						return [
							text,
							LoadedConcept.make({
								id: Option.getOrThrow(ConceptId.fromPath("project.md")),
								path: "project.md",
								frontmatter: Concept.make({ ...frontmatterData, extensions: {}, raw: frontmatterData }),
								document: yield* MarkdownDocument.parse(text, PARSE_OPTIONS),
								computationBody: Option.none(),
							}),
						] as const;
					})
				: ([options.project, Bundle.parseFile(ROOT_FILES.project, options.project).concept] as const);

		const subdirectories = layout.directories.map((directory) => directory.directory);
		// Root `title` and `description` are OKF 0.3 (§8.1); a strict 0.2 reader rejects any root index key
		// but `okf_version`, so a bundle that declares 0.2 or earlier gets none (#468). An unparsable version
		// reads as current, as everywhere else.
		const writesRootMetadata = !OkfVersion.allowsLegacyFallbacks(Option.some(options.okfVersion));
		const rootIndexText = Derive.renderIndex("", projectConcept === undefined ? [] : [projectConcept], {
			okfVersion: options.okfVersion,
			...(writesRootMetadata ? { metadata: { title: projectTitle, description: BUNDLE_DESCRIPTION } } : {}),
			subdirectories,
		});

		// `Derive.renderLog`, not the bare entry: the `# Log` title is what `okfit
		// sync` writes on every log rewrite, and a first line that is not an H1
		// fails markdownlint's MD041 in any repo that lints the bundle (issue #30).
		const logText = Derive.renderLog([
			{ date: today, items: [`Initialized the bundle with the ${profileName} profile`] },
		]);

		const directoryFiles: ReadonlyArray<ScaffoldFile> = layout.directories.map((directory) => ({
			path: `${bundleRoot}/${directory.directory}/${ROOT_FILES.index}`,
			contents: `# ${capitalize(directory.directory)}\n`,
		}));

		return [
			{ path: `${bundleRoot}/${ROOT_FILES.index}`, contents: rootIndexText },
			{ path: `${bundleRoot}/${ROOT_FILES.log}`, contents: logText },
			{ path: `${bundleRoot}/${ROOT_FILES.project}`, contents: projectText },
			...directoryFiles,
		];
	});
