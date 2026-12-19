import { MarkdownDocument } from "@effected/markdown";
import { YamlFrontmatter } from "@effected/markdown/yaml";
import type { DateTime } from "effect";
import { Result, Schema } from "effect";
import type { Actor } from "./Actor.js";
import { ConceptId } from "./ConceptId.js";
import { controlCharacterProblem } from "./internal/controlCharacter.js";
import { PLACEHOLDER_NAME_PATTERN, parseTemplate, placeholdersOf } from "./internal/placeholders.js";
import type { OkfitConfig, TypeDeclaration } from "./OkfitConfig.js";
import { ScaffoldFrontmatterValue, ScaffoldOption } from "./OkfitConfig.js";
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
 * A required option has no value (absent or empty).
 * @public
 */
export class ScaffoldOptionMissing extends Schema.TaggedError<ScaffoldOptionMissing>()("ScaffoldOptionMissing", {
	type: Schema.String,
	option: Schema.String,
}) {
	override get message(): string {
		return `Cannot make a ${this.type}: the option "${this.option}" is required`;
	}
}

/**
 * An option, or a template's `{placeholder}`, names an option the scaffold does not take. `where` says which.
 * @public
 */
export class ScaffoldOptionUnknown extends Schema.TaggedError<ScaffoldOptionUnknown>()("ScaffoldOptionUnknown", {
	type: Schema.String,
	option: Schema.String,
	where: Schema.Literals(["options", "template"]),
	known: Schema.Array(Schema.String),
}) {
	override get message(): string {
		const known = this.known.length === 0 ? "none" : this.known.join(", ");
		return this.where === "options"
			? `Cannot make a ${this.type}: it takes no option "${this.option}" (it takes: ${known})`
			: `Cannot make a ${this.type}: its template uses {${this.option}}, which is no option it takes (it takes: ${known})`;
	}
}

/**
 * An option's value is refused: outside its enum, holding a control character, or (for `title`) with no slug.
 * `allowed` is the enum when `problem` is `not-in-values`, else empty.
 * @public
 */
export class ScaffoldOptionInvalid extends Schema.TaggedError<ScaffoldOptionInvalid>()("ScaffoldOptionInvalid", {
	type: Schema.String,
	option: Schema.String,
	value: Schema.String,
	problem: Schema.Literals(["not-in-values", "control-character", "empty-slug"]),
	allowed: Schema.Array(Schema.String),
}) {
	override get message(): string {
		const head = `Cannot make a ${this.type}: the option "${this.option}"`;
		switch (this.problem) {
			case "not-in-values":
				return `${head} is ${JSON.stringify(this.value)}, which is not one of ${this.allowed.map((value) => JSON.stringify(value)).join(", ")}`;
			case "control-character":
				return `${head} holds a control character (a newline included); a value is one line of text`;
			default:
				return `${head} is ${JSON.stringify(this.value)}, which has no letters or digits to make a file name from`;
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
		"control-character",
	]),
}) {
	override get message(): string {
		const why = {
			empty: "is empty",
			"not-relative": "is not a path relative to the bundle root",
			"bad-segment": 'has an empty, "." or ".." segment or a backslash',
			"not-markdown": "does not end in .md",
			"reserved-name": "is index.md or log.md, which are not concepts",
			"control-character": "holds a control character",
		}[this.problem];
		return `Cannot make a ${this.type}: the file ${JSON.stringify(this.file)} ${why}`;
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
		return `Cannot make a ${this.type}: its frontmatter could not be written`;
	}
}

/**
 * Why `Scaffold.render` failed.
 * @public
 */
export type ScaffoldError =
	| ScaffoldOptionMissing
	| ScaffoldOptionUnknown
	| ScaffoldOptionInvalid
	| ScaffoldFileInvalid
	| ScaffoldEncodeFailed;

/** Frontmatter keys okfit writes itself, so a scaffold never takes them as options. */
const WRITTEN_BY_OKFIT = new Set(["type", "title", "description", "status", "generated"]);
/** Keys whose value is not a string in the spec, so a string option cannot carry them. */
const STRUCTURED_KEYS = new Set(["tags", "sources", "verified", "parameters"]);

/**
 * The slug of a title for a file name: the kit's heading slugger (`github-slugger` rules: lower case, punctuation
 * dropped, each space a hyphen) with the hyphens at both ends trimmed. Empty when the title holds no letter or digit.
 */
const slugOf = (title: string): string => MarkdownDocument.slug(title).replace(/^-+|-+$/gu, "");

/** The `[types.<Name>]` declaration of `typeName`, read as an own key (a type named `scaffold` is no inherited one). */
const declarationOf = (config: OkfitConfig, typeName: string): typeof TypeDeclaration.Type | undefined =>
	config.types !== undefined && Object.hasOwn(config.types, typeName) ? config.types[typeName] : undefined;

/**
 * The scaffold a type gets with none declared: options for `title`, `description` and every key `concepts.required`
 * and the type's `required` name (an extension field's own description, values and kind carry over), frontmatter
 * `type`, `status = "draft"` and the bundle's required tags, body `# {title}` and file `{slug}.md` under `directory`.
 * A required key whose value is not a string (`tags`, `sources`, `verified`, `parameters`) or whose name is no valid
 * placeholder takes no option: the author adds it by hand.
 */
const derive = (typeName: string, config: OkfitConfig, directory: string | undefined): ScaffoldDefinition => {
	const declaration = declarationOf(config, typeName);
	const extraKeys = [...new Set([...(config.concepts?.required ?? []), ...(declaration?.required ?? [])])].filter(
		(key) => !WRITTEN_BY_OKFIT.has(key) && !STRUCTURED_KEYS.has(key) && PLACEHOLDER_NAME_PATTERN.test(key),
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
		const field =
			declaration?.fields !== undefined && Object.hasOwn(declaration.fields, key) ? declaration.fields[key] : undefined;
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
		body: "# {title}\n",
		file: directory === undefined ? "{slug}.md" : `${directory}/{slug}.md`,
	};
};

/**
 * The scaffold of `typeName`: its `[types.<Name>.scaffold]` where the config declares one, each piece it leaves
 * out taken from the derived scaffold. `directory` is where the derived file pattern puts a new concept (the
 * profile layout's directory for the type); a declared `file` wins over it.
 */
const scaffoldOf = (
	typeName: string,
	config: OkfitConfig,
	options: { readonly directory?: string } = {},
): ScaffoldDefinition => {
	const base = derive(typeName, config, options.directory);
	const declared = declarationOf(config, typeName)?.scaffold;
	if (declared === undefined) return base;
	return {
		type: typeName,
		options: declared.options ?? base.options,
		frontmatter: declared.frontmatter ?? base.frontmatter,
		body: declared.body ?? base.body,
		file: declared.file ?? base.file,
	};
};

const fileProblem = (file: string): typeof ScaffoldFileInvalid.Type.problem | undefined => {
	if (file === "") return "empty";
	if (controlCharacterProblem(file) !== undefined) return "control-character";
	if (file.startsWith("/") || /^[A-Za-z]:/u.test(file)) return "not-relative";
	if (file.includes("\\") || file.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
		return "bad-segment";
	}
	if (!file.endsWith(".md")) return "not-markdown";
	return ConceptId.isReservedFile(file) ? "reserved-name" : undefined;
};

const renderConcept = (
	definition: ScaffoldDefinition,
	options: Readonly<Record<string, string>>,
	context: RenderContext,
): Result.Result<RenderedConcept, ScaffoldError> => {
	const { type } = definition;
	const known = Object.keys(definition.options);
	const templates: ReadonlyArray<string> = [
		definition.file,
		definition.body,
		...Object.values(definition.frontmatter).flatMap((value) =>
			typeof value === "string" ? [value] : Array.isArray(value) ? value : [],
		),
	];
	const used = new Set(templates.flatMap(placeholdersOf));

	// A template naming an option the definition does not declare is the definition's fault: report it first.
	for (const name of used) {
		if (name !== "slug" && !Object.hasOwn(definition.options, name)) {
			return Result.fail(new ScaffoldOptionUnknown({ type, option: name, where: "template", known }));
		}
	}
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
		if (controlCharacterProblem(value) !== undefined) {
			return Result.fail(
				new ScaffoldOptionInvalid({ type, option: name, value, problem: "control-character", allowed: [] }),
			);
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

	const lookup = (name: string): string | undefined => (name === "slug" ? slug : values[name]);
	const expand = (template: string): string =>
		parseTemplate(template)
			.map((segment) => ("text" in segment ? segment.text : (lookup(segment.placeholder) ?? "")))
			.join("");
	/** A template that is only an option left unset has no value at all: its key (or list item) is left out. */
	const isUnset = (template: string): boolean => {
		const segments = parseTemplate(template);
		const only = segments.length === 1 ? segments[0] : undefined;
		return only !== undefined && "placeholder" in only && lookup(only.placeholder) === undefined;
	};

	const file = expand(definition.file);
	const problem = fileProblem(file);
	if (problem !== undefined) return Result.fail(new ScaffoldFileInvalid({ type, file, problem }));

	const frontmatter: Record<string, unknown> = { type };
	for (const [key, value] of Object.entries(definition.frontmatter)) {
		if (key === "type" || key === "generated") continue;
		if (typeof value === "string") {
			if (!isUnset(value)) frontmatter[key] = expand(value);
		} else if (Array.isArray(value)) {
			const items = value.filter((item) => !isUnset(item)).map(expand);
			if (items.length > 0 || value.length === 0) frontmatter[key] = items;
		} else {
			frontmatter[key] = value;
		}
	}
	if (context.actor !== undefined) {
		frontmatter.generated = { by: context.actor, at: Schema.encodeSync(Timestamp)(context.now) };
	}

	const yaml = YamlFrontmatter.encodeResult(frontmatter);
	if (Result.isFailure(yaml)) return Result.fail(new ScaffoldEncodeFailed({ type, error: yaml.failure }));

	const body = expand(definition.body);
	const closedBody = body === "" || body.endsWith("\n") ? body : `${body}\n`;
	return Result.succeed({ file, text: `---\n${yaml.success}---\n${closedBody === "" ? "" : `\n${closedBody}`}` });
};

/**
 * Concept scaffolds: what `okfit new` and `okfit init` make a new concept with, as data. A scaffold is the
 * `[types.<Name>.scaffold]` table of the registry (options, frontmatter, body and file templates); `of` resolves
 * it with the derived scaffold every type gets, and `render` is the pure function that fills it in.
 *
 * Rendering writes nothing and reads nothing. It does not know whether the target file exists: the caller checks that
 * `file` is free in the bundle before it writes (and refuses to overwrite). Time and the actor are arguments, never read
 * from a clock or the config.
 *
 * @public
 */
export const Scaffold = {
	/** The scaffold of a type: the declared one over the derived one. */
	of: (typeName: string, config: OkfitConfig, options: { readonly directory?: string } = {}) =>
		scaffoldOf(typeName, config, options),
	/**
	 * Fill a scaffold in. Returns the new file's path (relative to the bundle root, `/`-separated, ending in `.md`,
	 * never `index.md` or `log.md`, never leaving the bundle) and its text, or the first problem: a template naming an
	 * option the scaffold does not take, an option it does not take, a required option left out, a value refused, or
	 * a file name that cannot be written. `generated.by` and `generated.at` are the context's actor and clock.
	 */
	render: (definition: ScaffoldDefinition, options: Readonly<Record<string, string>>, context: RenderContext) =>
		renderConcept(definition, options, context),
	/** The file-name slug of a title: lower case, punctuation dropped, spaces as hyphens, trimmed; `""` for none. */
	slug: (title: string): string => slugOf(title),
};
