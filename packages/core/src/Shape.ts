import { Schema } from "effect";

/** `^[a-z0-9]+(-[a-z0-9]+)*$`: lower-case kebab. The `u` flag is load-bearing: `isPattern` exports a `pattern` only for a Unicode-mode RegExp. */
const SECTION_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

// Annotations go on the bare string BEFORE the check, as `OkfitConfig`'s name schemas do.
const SectionId = Schema.String.annotate({
	title: "Section id",
	description: "A section's id: lower-case words joined by hyphens. `order` and `sections` name a section by it.",
	examples: ["context", "alternatives-rejected"],
}).check(Schema.isPattern(SECTION_ID_RE, { message: "expected a lower-case kebab-case section id" }));

/**
 * The kinds of block a section may be required to hold. `list` is either kind of list.
 *
 * @public
 */
export const ShapeContentKind = Schema.Literals(["ordered_list", "unordered_list", "list", "table", "code_fence"]);

/**
 * The type of `ShapeContentKind`.
 * @public
 */
export type ShapeContentKind = typeof ShapeContentKind.Type;

/**
 * One declared section, `[types.<Name>.shape.sections.<id>]`.
 *
 * @remarks
 * Every key is optional in the schema: a layer may relax a section a profile declared (`required = false`) without
 * restating its heading, and the layers merge key by key. `heading` is required once the layers are merged; a section
 * that never gets one is set aside by `Shape.resolve` and noted.
 *
 * @public
 */
export const ShapeSection = Schema.Struct({
	heading: Schema.optionalKey(
		Schema.String.annotate({
			title: "Heading",
			description:
				"The heading text: matched (by slug, so case and punctuation do not matter), quoted in messages and inserted by the fix. Required once the layers are merged.",
			examples: ["Alternatives rejected"],
		}),
	),
	aliases: Schema.optionalKey(
		Schema.Array(Schema.String).annotate({
			title: "Aliases",
			description: "Other heading texts that count as this section.",
			default: [],
			examples: [["Rejected", "Alternatives considered"]],
		}),
	),
	required: Schema.optionalKey(
		Schema.Boolean.annotate({
			title: "Required",
			description: "Whether the section must be present.",
			default: true,
		}),
	),
	allow_empty: Schema.optionalKey(
		Schema.Boolean.annotate({
			title: "Allow empty",
			description: "Whether a present section may hold nothing. Its subsections count as its content.",
			default: false,
		}),
	),
	contains: Schema.optionalKey(
		Schema.Array(ShapeContentKind).annotate({
			title: "Must contain",
			description:
				"Kinds of block the section must hold, itself or in a subsection: ordered_list, unordered_list, list (either kind), table, code_fence.",
			default: [],
			examples: [["ordered_list"]],
		}),
	),
	min_links: Schema.optionalKey(
		Schema.Int.annotate({
			title: "Minimum links",
			description: "How many links the section must hold, itself or in its subsections.",
			default: 0,
		}).check(Schema.isGreaterThanOrEqualTo(0)),
	),
	min_words: Schema.optionalKey(
		Schema.Int.annotate({
			title: "Minimum words",
			description:
				"How many words the section must hold. Declared now; nothing checks it until the prose view of the kit lands.",
		}).check(Schema.isGreaterThanOrEqualTo(1)),
	),
	role: Schema.optionalKey(
		Schema.Literals(["procedure", "explanation"]).annotate({
			title: "Role",
			description:
				"Data for the style rules: whether the section's text is a procedure or an explanation. Nothing checks it.",
		}),
	),
}).annotate({ title: "Section", description: "One `[types.<Name>.shape.sections.<id>]` table." });

/**
 * The type of `ShapeSection`.
 * @public
 */
export type ShapeSection = typeof ShapeSection.Type;

/**
 * The table `[types.<Name>.shape]`: the sections a concept body holds, their relative order and what each must hold.
 *
 * @public
 */
export const ShapeTable = Schema.Struct({
	order: Schema.optionalKey(
		Schema.Array(SectionId).annotate({
			title: "Section order",
			description:
				"The relative order of the listed sections when they are present. A list replaces the one a lower layer wrote.",
			default: [],
			examples: [["context", "decision", "consequences"]],
		}),
	),
	lead: Schema.optionalKey(
		Schema.Literals(["optional", "required"]).annotate({
			title: "Lead",
			description: "Whether text must sit under the title before the first section.",
			default: "optional",
		}),
	),
	extra_sections: Schema.optionalKey(
		Schema.Literals(["allow", "forbid"]).annotate({
			title: "Extra sections",
			description: "Whether a section the shape does not declare is reported.",
			default: "allow",
		}),
	),
	sections: Schema.optionalKey(
		Schema.Record(Schema.String, ShapeSection).check(Schema.isPropertyNames(SectionId)).annotate({
			title: "Sections",
			description: "The declared sections, keyed by id. A layer adds to the table and may change one key of a section.",
		}),
	),
}).annotate({
	title: "Document shape",
	description: "One `[types.<Name>.shape]` table: the structure a concept body of this type holds.",
});

/**
 * The type of `ShapeTable`.
 * @public
 */
export type ShapeTable = typeof ShapeTable.Type;

/**
 * `[types.<Name>.shape]`: a shape table, or `false` to turn the shape off at that layer. A later layer that writes a
 * table starts from nothing, because the merge replaces a scalar with a table whole.
 *
 * @public
 */
export const ShapeDeclaration = Schema.Union([
	Schema.Literal(false).annotate({ description: "false turns the type's shape off." }),
	ShapeTable,
]).annotate({
	title: "Document shape",
	description:
		"The structure a concept body of this type holds: a table of sections, or false to turn the shape off at this layer.",
});

/**
 * The type of `ShapeDeclaration`.
 * @public
 */
export type ShapeDeclaration = typeof ShapeDeclaration.Type;

/**
 * Document shapes: the declaration of a type's body structure.
 *
 * @public
 */
export const Shape = {
	/** The schema of `[types.<Name>.shape]`: a table, or `false`. */
	Declaration: ShapeDeclaration,
	/** The schema of the shape table: `order`, `lead`, `extra_sections` and `sections`. */
	Table: ShapeTable,
	/** The schema of one declared section. */
	Section: ShapeSection,
	/** The kinds of block a section may be required to hold. */
	ContentKind: ShapeContentKind,
};
