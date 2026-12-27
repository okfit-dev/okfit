import { Heading, Markdown, MarkdownDocument, Root, Text } from "@effected/markdown";
import { YamlFrontmatter } from "@effected/markdown/yaml";
import type { DateTime } from "effect";
import { Option, Result, Schema } from "effect";
import type { Actor } from "./Actor.js";
import { Concept } from "./Concept.js";
import { PLACEHOLDER_NAME_PATTERN, parseTemplate, placeholdersIn, placeholdersOf } from "./internal/placeholders.js";
import { SCAFFOLD_RESERVED_KEYS } from "./internal/scaffoldKeys.js";
import { named, shown, unsafePathProblem, unsafeTextProblem } from "./internal/unsafeText.js";
import type { OkfitConfig, TypeDeclaration } from "./OkfitConfig.js";
import { ScaffoldFrontmatterValue, ScaffoldOption } from "./OkfitConfig.js";
import type { ShapeDeclaration } from "./Shape.js";
import { Shape } from "./Shape.js";
import { Timestamp } from "./Timestamp.js";

/**
 * A concept scaffold in full: the declared pieces of `[types.<Name>.scaffold]` laid over the type's derived ones,
 * so every piece is present. Plain data, equal by structure, so a fact holding it reruns a check only when it changed.
 *
 * @public
 */
export const ScaffoldDefinition = Schema.Struct({
	type: Schema.String.annotate({ description: "The concept type the scaffold makes." }),
	options: Schema.Record(Schema.String, ScaffoldOption),
	frontmatter: Schema.Record(Schema.String, ScaffoldFrontmatterValue),
	body: Schema.String,
	file: Schema.String,
	required: Schema.Array(Schema.String).annotate({
		description:
			"The frontmatter keys the type requires. `Scaffold.render` lists those the new concept lacks as `pending`.",
	}),
}).annotate({ title: "Scaffold definition" });

/**
 * The type of a {@link (ScaffoldDefinition:variable)}.
 * @public
 */
export type ScaffoldDefinition = typeof ScaffoldDefinition.Type;

/**
 * A new concept: the path relative to the bundle root and the full file text. Nothing is written.
 *
 * @public
 */
export interface RenderedConcept {
	readonly file: string;
	readonly text: string;
	/**
	 * The keys the type requires that the concept does not carry, for the author to add by hand (a front end tells the
	 * user): a required field marked `list`, a structured key (`tags`, `sources`, `verified`, `parameters`), or a key a
	 * declared scaffold leaves out. In the type's order, empty when the concept is complete.
	 */
	readonly pending: ReadonlyArray<string>;
}

/**
 * What `Scaffold.render` needs beside the options: the clock and the actor. `generated.by` and `generated.at` come
 * from here and never from options; with no `actor` the concept carries no `generated` block.
 *
 * @public
 */
export interface RenderContext {
	readonly now: DateTime.Utc;
	readonly actor?: Actor;
}

/**
 * A required option the scaffold takes has no value (absent or empty). A front end asks the user for `option`.
 * @public
 */
export class ScaffoldOptionMissing extends Schema.TaggedError<ScaffoldOptionMissing>()("ScaffoldOptionMissing", {
	type: Schema.String,
	option: Schema.String,
}) {
	override get message(): string {
		return `Cannot make a ${named(this.type)}: the option ${shown(this.option)} is required`;
	}
}

/**
 * An option, or a template's `{placeholder}`, names an option the scaffold does not take. `where` says which. A `{slug}`
 * in a template with no `title` option is this too (`option` is `slug`): the scaffold takes no option to prompt for.
 * @public
 */
export class ScaffoldOptionUnknown extends Schema.TaggedError<ScaffoldOptionUnknown>()("ScaffoldOptionUnknown", {
	type: Schema.String,
	option: Schema.String,
	where: Schema.Literals(["options", "template"]),
	known: Schema.Array(Schema.String),
}) {
	override get message(): string {
		const known = this.known.length === 0 ? "none" : this.known.map((option) => named(option)).join(", ");
		if (this.where === "options") {
			return `Cannot make a ${named(this.type)}: it takes no option ${shown(this.option)} (it takes: ${known})`;
		}
		// `{slug}` is the slug of the `title` option, so a scaffold with none cannot fill it in.
		if (this.option === "slug") {
			return `Cannot make a ${named(this.type)}: its template uses {slug}, which is the slug of a \`title\` option, and it takes none (it takes: ${known})`;
		}
		return `Cannot make a ${named(this.type)}: its template uses {${named(this.option)}}, which is no option it takes (it takes: ${known})`;
	}
}

/**
 * An option's value is refused: outside its enum, holding a control character (a newline included) or a character a
 * reader cannot see or that reorders text (bidi controls, zero-width characters), or (for `title`) with no slug, or
 * holding a `/` where the file pattern places it, so it is more than one name (`path-separator`; an option of
 * `kind = "path"` may hold one). `allowed` is the enum when `problem` is `not-in-values`, else empty.
 * @public
 */
export class ScaffoldOptionInvalid extends Schema.TaggedError<ScaffoldOptionInvalid>()("ScaffoldOptionInvalid", {
	type: Schema.String,
	option: Schema.String,
	value: Schema.String,
	problem: Schema.Literals([
		"not-in-values",
		"control-character",
		"invisible-character",
		"empty-slug",
		"path-separator",
	]),
	allowed: Schema.Array(Schema.String),
}) {
	override get message(): string {
		const head = `Cannot make a ${named(this.type)}: the option ${shown(this.option)}`;
		switch (this.problem) {
			case "not-in-values":
				return `${head} is ${shown(this.value)}, which is not one of ${this.allowed.map((value) => shown(value)).join(", ")}`;
			case "control-character":
				return `${head} holds a control character (a newline included); a value is one line of text`;
			case "invisible-character":
				return `${head} is ${shown(this.value)}, which holds a bidi, zero-width or other invisible character`;
			case "path-separator":
				return `${head} is ${shown(this.value)}, which holds a "/" where the file name is made; a value there is one name`;
			default:
				return `${head} is ${shown(this.value)}, which has no letters or digits to make a file name from`;
		}
	}
}

/**
 * The file name the pattern produced cannot be written into a bundle.
 * @public
 */
export class ScaffoldFileInvalid extends Schema.TaggedError<ScaffoldFileInvalid>()("ScaffoldFileInvalid", {
	type: Schema.String,
	file: Schema.String,
	problem: Schema.Literals([
		"empty",
		"not-relative",
		"bad-segment",
		"not-markdown",
		"reserved-name",
		"segment-too-long",
		"control-character",
		"invisible-character",
	]),
}) {
	override get message(): string {
		const why = {
			empty: "is empty",
			"not-relative": "is not a path relative to the bundle root",
			"bad-segment":
				'has an empty, "." or ".." segment, a backslash, a segment that starts with a dot (a hidden name such as .git), ends in a space or a dot or holds ":", or a segment that is a Windows device name (con, prn, aux, nul, com1 to com9, lpt1 to lpt9)',
			"not-markdown": "does not end in .md",
			"reserved-name": "is index.md or log.md (in any letter case), which are not concepts",
			"segment-too-long": `has a name of more than ${MAX_SEGMENT_BYTES} bytes in UTF-8, which file systems refuse`,
			"control-character": "holds a control character",
			"invisible-character": "holds a bidi, zero-width or other invisible character",
		}[this.problem];
		return `Cannot make a ${named(this.type)}: the file ${shown(this.file)} ${why}`;
	}
}

/**
 * The frontmatter could not be written as YAML.
 * @public
 */
export class ScaffoldEncodeFailed extends Schema.TaggedError<ScaffoldEncodeFailed>()("ScaffoldEncodeFailed", {
	type: Schema.String,
	error: Schema.Defect(),
}) {
	override get message(): string {
		return `Cannot make a ${named(this.type)}: its frontmatter could not be written`;
	}
}

/**
 * Why `Scaffold.render` failed.
 * @public
 */
export type ScaffoldError =
	ScaffoldOptionMissing | ScaffoldOptionUnknown | ScaffoldOptionInvalid | ScaffoldFileInvalid | ScaffoldEncodeFailed;

/** Frontmatter keys okfit writes itself, so a scaffold never takes them as options. */
const WRITTEN_BY_OKFIT = new Set(["type", "title", "description", "status", "generated"]);
/** Keys whose value is not a string in the spec, so a string option cannot carry them. */
const STRUCTURED_KEYS = new Set(["tags", "sources", "verified", "parameters"]);

/**
 * The slug of a title for a file name: the kit's heading slugger (`github-slugger` rules: lower case, punctuation
 * dropped, each space a hyphen) with the hyphens at both ends trimmed. Empty when the title holds no letter or digit.
 */
const slugOf = (title: string): string => MarkdownDocument.slug(title).replace(/^-+|-+$/gu, "");

/** The `[types.<Name>]` declaration of `typeName`, read as an own key (a type named `constructor` is no inherited one). */
const declarationOf = (config: OkfitConfig, typeName: string): typeof TypeDeclaration.Type | undefined =>
	config.types !== undefined && Object.hasOwn(config.types, typeName) ? config.types[typeName] : undefined;

/**
 * `heading` as a depth-2 heading line of a body template: its runs of spaces collapsed as `Shape.fix` writes them, its
 * Markdown escaped by the kit, and each `{` doubled so it opens no placeholder.
 */
const headingTemplate = (heading: string): string =>
	Result.getOrThrow(
		Markdown.stringifyResult(
			Root.make({
				children: [Heading.make({ depth: 2, children: [Text.make({ value: heading.replace(/\s+/gu, " ").trim() })] })],
			}),
		),
	).replaceAll("{", "{{");

/**
 * The body template a type gets with none declared: the title, then the heading of each section its shape requires, in the
 * shape's order. Each section is left empty, so the `shape` check asks for its text until the author writes it. An
 * optional section is left out: an empty one would be reported too, and nobody asked for it.
 */
const deriveBody = (typeName: string, shape: ShapeDeclaration | undefined): string => {
	const sections = Option.match(Shape.resolve(typeName, shape), {
		onNone: () => [],
		onSome: (resolved) => resolved.sections.filter((section) => section.required),
	});
	return ["# {title}\n", ...sections.map((section) => headingTemplate(section.heading))].join("\n");
};

/**
 * The scaffold a type gets with none declared: options for `title`, `description` and every key `concepts.required`
 * and the type's `required` name (an extension field's own description, values and kind carry over), frontmatter
 * `type`, `status = "draft"` and the bundle's required tags, the body {@link deriveBody} makes and file `{slug}.md` under `directory`.
 * A required key whose value is not a string (`tags`, `sources`, `verified`, `parameters`, or a field declared
 * `list = true`) or whose name is no valid placeholder takes no option: the author adds it by hand, and `render` lists
 * it as pending.
 */
const derive = (typeName: string, config: OkfitConfig, directory: string | undefined): ScaffoldDefinition => {
	const declaration = declarationOf(config, typeName);
	const fieldOf = (key: string) =>
		declaration?.fields !== undefined && Object.hasOwn(declaration.fields, key) ? declaration.fields[key] : undefined;
	const required = [...new Set([...(config.concepts?.required ?? []), ...(declaration?.required ?? [])])];
	const extraKeys = required.filter(
		(key) =>
			!WRITTEN_BY_OKFIT.has(key) &&
			!STRUCTURED_KEYS.has(key) &&
			fieldOf(key)?.list !== true &&
			PLACEHOLDER_NAME_PATTERN.test(key),
	);
	const options: Record<string, typeof ScaffoldOption.Type> = {
		title: { description: "The concept's title.", required: true },
		description: { description: "One sentence on what the concept covers.", required: true },
	};
	const frontmatter: Record<string, typeof ScaffoldFrontmatterValue.Type> = {
		title: "{title}",
		description: "{description}",
		status: "draft",
	};
	for (const key of extraKeys) {
		const field = fieldOf(key);
		options[key] = {
			description: field?.description ?? `The \`${key}\` frontmatter value.`,
			required: true,
			...(field?.values === undefined ? {} : { values: field.values }),
			...(field?.kind === undefined ? {} : { kind: field.kind }),
		};
		frontmatter[key] = `{${key}}`;
	}
	const requiredTags = config.concepts?.tags?.required ?? [];
	if (requiredTags.length > 0) frontmatter.tags = [...requiredTags];
	return {
		type: typeName,
		options,
		frontmatter,
		body: deriveBody(typeName, declaration?.shape),
		file: directory === undefined ? "{slug}.md" : `${directory}/{slug}.md`,
		required,
	};
};

/**
 * The first fault in how a definition's templates meet its options, or `undefined`: a `{placeholder}` no option
 * answers (the definition's fault, found before any value is looked at), or `{slug}` with no `title` option to take
 * the slug of.
 */
const templateProblem = (definition: ScaffoldDefinition): ScaffoldOptionUnknown | undefined => {
	const { type } = definition;
	const used = new Set(placeholdersIn(definition));
	for (const name of used) {
		if (name !== "slug" && !Object.hasOwn(definition.options, name)) {
			return new ScaffoldOptionUnknown({
				type,
				option: name,
				where: "template",
				known: Object.keys(definition.options),
			});
		}
	}
	return used.has("slug") && !Object.hasOwn(definition.options, "title")
		? new ScaffoldOptionUnknown({ type, option: "slug", where: "template", known: Object.keys(definition.options) })
		: undefined;
};

/**
 * The scaffold of `typeName`: its `[types.<Name>.scaffold]` where the config declares one, each piece it leaves out
 * taken from the derived scaffold. `directory` is where the derived file pattern puts a new concept (the profile
 * layout's directory for the type); a declared `file` wins over it.
 *
 * The merged definition is checked here, so a declared piece that does not fit a derived one fails when the
 * definition is built, not at every render: `options = { title }` with no `frontmatter` leaves the derived
 * `{description}` with no option to fill it, and the failure names that option.
 */
const scaffoldOf = (
	typeName: string,
	config: OkfitConfig,
	options: { readonly directory?: string } = {},
): Result.Result<ScaffoldDefinition, ScaffoldOptionUnknown> => {
	const base = derive(typeName, config, options.directory);
	const declared = declarationOf(config, typeName)?.scaffold;
	const definition: ScaffoldDefinition =
		declared === undefined
			? base
			: {
					type: typeName,
					options: declared.options ?? base.options,
					frontmatter: declared.frontmatter ?? base.frontmatter,
					body: declared.body ?? base.body,
					file: declared.file ?? base.file,
					required: base.required,
				};
	const problem = declared === undefined ? undefined : templateProblem(definition);
	return problem === undefined ? Result.succeed(definition) : Result.fail(problem);
};

/** The device names Windows reserves in any directory, with or without an extension. */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9]|lpt[1-9])$/u;

/** Why one path segment cannot be a file or directory name on every platform a bundle is checked out on. */
const badSegment = (segment: string): boolean =>
	segment === "" ||
	// a hidden name (`.git/hooks`, `.hidden.md`): the walk never reads it, and a hook directory is no place for a concept
	segment.startsWith(".") ||
	segment.endsWith(" ") ||
	segment.endsWith(".") ||
	segment.includes(":") ||
	WINDOWS_DEVICE.test(segment.split(".")[0]?.trimEnd().toLowerCase() ?? "");

const RESERVED_NAMES = new Set(["index.md", "log.md"]);

/** The longest file or directory name, in UTF-8 bytes, that the common file systems (ext4, APFS, NTFS) accept. */
const MAX_SEGMENT_BYTES = 255;
const encoder = new TextEncoder();

const fileProblem = (file: string): typeof ScaffoldFileInvalid.Type.problem | undefined => {
	if (file === "") return "empty";
	const unsafe = unsafePathProblem(file);
	if (unsafe !== undefined) return unsafe;
	if (file.startsWith("/") || /^[A-Za-z]:/u.test(file)) return "not-relative";
	const segments = file.split("/");
	if (file.includes("\\") || segments.some(badSegment)) return "bad-segment";
	if (segments.some((segment) => encoder.encode(segment).length > MAX_SEGMENT_BYTES)) return "segment-too-long";
	// A letter-case variant is the reserved file on a case-insensitive file system (macOS, Windows).
	if (RESERVED_NAMES.has((segments.at(-1) ?? "").toLowerCase())) return "reserved-name";
	return file.endsWith(".md") ? undefined : "not-markdown";
};

/** `template` with each placeholder replaced by its value, one with none by nothing. */
const expandWith = (template: string, lookup: (name: string) => string | undefined): string =>
	parseTemplate(template)
		.map((segment) => ("text" in segment ? segment.text : (lookup(segment.placeholder) ?? "")))
		.join("");

/** The frontmatter of a concept `definition` makes, before it is written as YAML, with `generated` when there is one. */
const frontmatterOf = (
	definition: ScaffoldDefinition,
	lookup: (name: string) => string | undefined,
	generated: { readonly by: Actor; readonly at: string } | undefined,
): Readonly<Record<string, unknown>> => {
	/** A template that is only an option left unset has no value at all: its key (or list item) is left out. */
	const isUnset = (template: string): boolean => {
		const segments = parseTemplate(template);
		const only = segments.length === 1 ? segments[0] : undefined;
		return only !== undefined && "placeholder" in only && lookup(only.placeholder) === undefined;
	};
	// A null prototype: a key named `__proto__` is an ordinary key here, never the object's prototype.
	const frontmatter: Record<string, unknown> = Object.create(null);
	frontmatter.type = definition.type;
	for (const [key, value] of Object.entries(definition.frontmatter)) {
		if (SCAFFOLD_RESERVED_KEYS.includes(key)) continue;
		if (typeof value === "string") {
			if (!isUnset(value)) frontmatter[key] = expandWith(value, lookup);
		} else if (Array.isArray(value)) {
			const items = value.filter((item) => !isUnset(item)).map((item) => expandWith(item, lookup));
			if (items.length > 0 || value.length === 0) frontmatter[key] = items;
		} else {
			frontmatter[key] = value;
		}
	}
	if (generated !== undefined) frontmatter.generated = generated;
	return frontmatter;
};

/** The keys the type requires that `frontmatter` lacks: the one rule behind `RenderedConcept.pending` and `Scaffold.pending`. */
const lacking = (
	definition: ScaffoldDefinition,
	frontmatter: Readonly<Record<string, unknown>>,
): ReadonlyArray<string> => definition.required.filter((key) => Concept.isAbsent(frontmatter[key]));

/** What stands for a value or a time not yet known: that it is there is all `pendingOf` asks. */
const GIVEN = "given";

const pendingOf = (definition: ScaffoldDefinition, context: Pick<RenderContext, "actor">): ReadonlyArray<string> => {
	// `render` fails without a title when a template uses `{slug}`, so a concept that is made has one.
	const titled = placeholdersIn(definition).includes("slug");
	const lookup = (name: string): string | undefined =>
		name === "slug" ||
		(name === "title" && titled) ||
		(Object.hasOwn(definition.options, name) && definition.options[name]?.required === true)
			? GIVEN
			: undefined;
	const generated = context.actor === undefined ? undefined : { by: context.actor, at: GIVEN };
	return lacking(definition, frontmatterOf(definition, lookup, generated));
};

const renderConcept = (
	definition: ScaffoldDefinition,
	options: Readonly<Record<string, string>>,
	context: RenderContext,
): Result.Result<RenderedConcept, ScaffoldError> => {
	const { type } = definition;
	const known = Object.keys(definition.options);
	const used = new Set(placeholdersIn(definition));

	// A template naming an option the definition does not declare is the definition's fault: report it first.
	const defect = templateProblem(definition);
	if (defect !== undefined) return Result.fail(defect);
	for (const name of Object.keys(options)) {
		if (!Object.hasOwn(definition.options, name)) {
			return Result.fail(new ScaffoldOptionUnknown({ type, option: name, where: "options", known }));
		}
	}

	const values: Record<string, string> = Object.create(null);
	for (const [name, option] of Object.entries(definition.options)) {
		const value = Object.hasOwn(options, name) ? options[name] : undefined;
		if (value === undefined || value === "") {
			if (option.required === true) return Result.fail(new ScaffoldOptionMissing({ type, option: name }));
			continue;
		}
		const unsafe = unsafeTextProblem(value);
		if (unsafe !== undefined) {
			return Result.fail(new ScaffoldOptionInvalid({ type, option: name, value, problem: unsafe, allowed: [] }));
		}
		if (option.values !== undefined && !Object.hasOwn(option.values, value)) {
			return Result.fail(
				new ScaffoldOptionInvalid({
					type,
					option: name,
					value,
					problem: "not-in-values",
					allowed: Object.keys(option.values),
				}),
			);
		}
		values[name] = value;
	}

	let slug = "";
	if (used.has("slug")) {
		const title = values.title;
		if (title === undefined) return Result.fail(new ScaffoldOptionMissing({ type, option: "title" }));
		slug = slugOf(title);
		if (slug === "") {
			return Result.fail(
				new ScaffoldOptionInvalid({ type, option: "title", value: title, problem: "empty-slug", allowed: [] }),
			);
		}
	}

	// A value placed in the file name is one name: a `/` would add a directory (or, with `..`, climb out of one), so only an
	// option declared `kind = "path"` may hold one, and what it makes is held to the file name rules below all the same.
	for (const name of placeholdersOf(definition.file)) {
		const value = values[name];
		if (name !== "slug" && value !== undefined && value.includes("/") && definition.options[name]?.kind !== "path") {
			return Result.fail(
				new ScaffoldOptionInvalid({ type, option: name, value, problem: "path-separator", allowed: [] }),
			);
		}
	}

	const lookup = (name: string): string | undefined => (name === "slug" ? slug : values[name]);

	const file = expandWith(definition.file, lookup);
	const problem = fileProblem(file);
	if (problem !== undefined) return Result.fail(new ScaffoldFileInvalid({ type, file, problem }));

	const frontmatter = frontmatterOf(
		definition,
		lookup,
		context.actor === undefined ? undefined : { by: context.actor, at: Schema.encodeSync(Timestamp)(context.now) },
	);

	const yaml = YamlFrontmatter.encodeResult(frontmatter);
	if (Result.isFailure(yaml)) return Result.fail(new ScaffoldEncodeFailed({ type, error: yaml.failure }));

	const body = expandWith(definition.body, lookup);
	const closedBody = body === "" || body.endsWith("\n") ? body : `${body}\n`;
	return Result.succeed({
		file,
		text: `---\n${yaml.success}---\n${closedBody === "" ? "" : `\n${closedBody}`}`,
		pending: lacking(definition, frontmatter),
	});
};

/**
 * Concept scaffolds: what `okfit new` and `okfit init` make a new concept with, as data. A scaffold is the
 * `[types.<Name>.scaffold]` table of the registry (options, frontmatter, body and file templates); `of` resolves it with
 * the derived scaffold every type gets, and `render` is the pure function that fills it in.
 *
 * - `of(typeName, config, { directory? })`: the scaffold of a type, the declared pieces over the derived ones (the derived
 *   body is the title and the heading of each section the type's shape requires, in the shape's order), as a
 *   `Result`: it fails with `ScaffoldOptionUnknown` when the merged pieces do not fit (a template uses an option the
 *   scaffold does not take, or `{slug}` with no `title` option: `option` is `slug`), so the fault is found when the
 *   definition is built.
 * - `render(definition, options, context)`: fill a scaffold in. Returns the new file's path (relative to the bundle
 *   root, `/`-separated, ending in `.md`, never `index.md` or `log.md` in any letter case, never leaving the bundle, no
 *   segment a Windows device name) and its text, or the first problem: a template naming an option the scaffold does
 *   not take, an option it does not take, a required option left out, a value refused (outside its enum, holding a
 *   control, bidi or invisible character), or a file name that cannot be written. `pending` lists the required keys
 *   the concept lacks. `generated.by` and `generated.at` are the context's actor and clock.
 * - `pending(definition, { actor? })`: the `pending` a render gives for the required options alone, known without rendering:
 *   the required keys the author adds by hand, or fills with an option the scaffold does not require. `actor` is the
 *   render's, since `generated` is written only with one.
 * - `slug(title)`: the file-name slug of a title: lower case, punctuation dropped, spaces as hyphens, trimmed; `""` for
 *   none.
 *
 * Rendering writes nothing and reads nothing. It does not know whether the target file exists: the caller checks that
 * `file` is free in the bundle before it writes (and refuses to overwrite, in any letter case). Time and the actor are
 * arguments, never read from a clock or the config.
 *
 * @public
 */
export const Scaffold: {
	readonly of: (
		typeName: string,
		config: OkfitConfig,
		options?: { readonly directory?: string },
	) => Result.Result<ScaffoldDefinition, ScaffoldOptionUnknown>;
	readonly render: (
		definition: ScaffoldDefinition,
		options: Readonly<Record<string, string>>,
		context: RenderContext,
	) => Result.Result<RenderedConcept, ScaffoldError>;
	readonly pending: (definition: ScaffoldDefinition, context: Pick<RenderContext, "actor">) => ReadonlyArray<string>;
	readonly slug: (title: string) => string;
} = { of: scaffoldOf, render: renderConcept, pending: pendingOf, slug: slugOf };
