import type {
	MarkdownEdit,
	MarkdownOutline,
	MarkdownRange,
	OutlineInsertion,
	OutlineInsertionReason,
	OutlinePlace,
	OutlineSection,
} from "@effected/markdown";
import { MarkdownDocument } from "@effected/markdown";
import { Option, Result, Schema } from "effect";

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
 * table starts from nothing, whatever the grouping of the layers: the project file and the local file merge before the
 * profile does, and the table still replaces the profile's shape.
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

// ---------------------------------------------------------------------------------------------------------------------
// Keys the schema does not know
// ---------------------------------------------------------------------------------------------------------------------

const isTable = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const PLAIN_KEY_RE = /^[A-Za-z0-9_-]+$/u;

/** One key of a dotted path: a plain word as it is, anything else quoted, so `types."A.B".shape` stays one path. */
const pathKey = (key: string): string => (PLAIN_KEY_RE.test(key) ? key : JSON.stringify(key));

const SHAPE_KEYS: ReadonlySet<string> = new Set(Object.keys(ShapeTable.fields));
const SECTION_KEYS: ReadonlySet<string> = new Set(Object.keys(ShapeSection.fields));

const unknownKeys = (raw: unknown): ReadonlyArray<string> => {
	if (!isTable(raw) || !isTable(raw.types)) return [];
	const found: Array<string> = [];
	for (const [type, declaration] of Object.entries(raw.types)) {
		if (!isTable(declaration) || !isTable(declaration.shape)) continue;
		const at = `types.${pathKey(type)}.shape`;
		for (const [key, value] of Object.entries(declaration.shape)) {
			if (!SHAPE_KEYS.has(key)) found.push(`${at}.${pathKey(key)}`);
			else if (key === "sections" && isTable(value)) {
				for (const [id, section] of Object.entries(value)) {
					if (!isTable(section)) continue;
					for (const sectionKey of Object.keys(section)) {
						if (!SECTION_KEYS.has(sectionKey)) found.push(`${at}.sections.${pathKey(id)}.${pathKey(sectionKey)}`);
					}
				}
			}
		}
	}
	return found;
};

// ---------------------------------------------------------------------------------------------------------------------
// Resolving a declaration
// ---------------------------------------------------------------------------------------------------------------------

/**
 * One section of a {@link ResolvedShape}: defaults filled and the slugs it matches by computed. Plain data.
 *
 * @public
 */
export interface ResolvedShapeSection {
	/** The id the section is declared under. */
	readonly id: string;
	/** The declared heading text: quoted in messages for a missing section and inserted by the fix. */
	readonly heading: string;
	/** The slugs a document heading may have to count as this section: the heading's own, then each alias's. */
	readonly slugs: ReadonlyArray<string>;
	readonly required: boolean;
	readonly allowEmpty: boolean;
	readonly contains: ReadonlyArray<ShapeContentKind>;
	readonly minLinks: number;
	readonly minWords?: number;
	readonly role?: "procedure" | "explanation";
}

/**
 * Something `Shape.resolve` set aside, so that `context` can show why a declaration does not do what it says.
 *
 * - `section-heading-missing`: no layer gave the section a heading, or its heading has no slug.
 * - `slug-collision`: the section's heading slug (the whole section is set aside) or an alias slug (the alias is dropped)
 *   is already held by `holder`. Every heading is claimed before any alias, so a heading is never lost to an alias.
 * - `alias-empty`: an alias has no slug (nothing but punctuation); it is dropped.
 * - `order-entry-unknown`: an `order` entry names no declared section; it is dropped. (An entry for a section that was
 *   set aside is not noted again: the note for why it was set aside stands.)
 * - `order-entry-repeated`: an `order` entry appears again; the repeat is dropped.
 *
 * @public
 */
export type ShapeNote =
	| { readonly _tag: "section-heading-missing"; readonly id: string }
	| { readonly _tag: "slug-collision"; readonly id: string; readonly slug: string; readonly holder: string }
	| { readonly _tag: "alias-empty"; readonly id: string; readonly alias: string }
	| { readonly _tag: "order-entry-unknown"; readonly id: string }
	| { readonly _tag: "order-entry-repeated"; readonly id: string };

/**
 * A declared shape with its defaults filled and its slugs computed: plain data, what `compare` reads.
 *
 * @public
 */
export interface ResolvedShape {
	/** The concept type the shape belongs to. */
	readonly type: string;
	readonly lead: "optional" | "required";
	readonly extraSections: "allow" | "forbid";
	/** The kept section ids the shape orders, in order. */
	readonly order: ReadonlyArray<string>;
	/** The kept sections: those in `order` first, in that order, then the others by id. This is also the claim order. */
	readonly sections: ReadonlyArray<ResolvedShapeSection>;
	/** What was set aside, in the order it was found. */
	readonly notes: ReadonlyArray<ShapeNote>;
}

const slugOf = (text: string): string => MarkdownDocument.slug(text);

/**
 * The key a heading is matched by (S3): the kit's slug with each run of hyphens collapsed to one, since the kit's slug
 * turns every space into a hyphen and `Alternatives  rejected` is the same heading as `Alternatives rejected`. Only
 * matching uses it: `insertion` names a neighbour by the outline's own slug.
 */
const matchKey = (text: string): string => slugOf(text).replace(/-{2,}/gu, "-");

const resolve = (type: string, declaration: ShapeDeclaration | undefined): Option.Option<ResolvedShape> => {
	if (declaration === undefined || declaration === false) return Option.none();
	const notes: Array<ShapeNote> = [];
	const declared = declaration.sections ?? {};
	// The order list without repeats; a repeat is noted once and dropped.
	const listed: Array<string> = [];
	for (const id of declaration.order ?? []) {
		if (listed.includes(id)) notes.push({ _tag: "order-entry-repeated", id });
		else listed.push(id);
	}
	// Claim order: the listed sections that are declared, in `order`, then the rest by id.
	const ids = [
		...listed.filter((id) => Object.hasOwn(declared, id)),
		...Object.keys(declared)
			.filter((id) => !listed.includes(id))
			.sort(),
	];
	// Every heading is claimed before any alias, so a section's own heading always beats another section's alias.
	const holders = new Map<string, string>();
	const heads: Array<{
		readonly id: string;
		readonly section: ShapeSection;
		readonly heading: string;
		readonly slug: string;
	}> = [];
	// The ids set aside, each noted once for why: an `order` entry for one of them is not noted again.
	const setAside = new Set<string>();
	for (const id of ids) {
		const section = declared[id] as ShapeSection;
		const slug = section.heading === undefined ? "" : matchKey(section.heading);
		if (section.heading === undefined || slug === "") {
			notes.push({ _tag: "section-heading-missing", id });
			setAside.add(id);
			continue;
		}
		const holder = holders.get(slug);
		if (holder !== undefined) {
			notes.push({ _tag: "slug-collision", id, slug, holder: holder });
			setAside.add(id);
			continue;
		}
		holders.set(slug, id);
		heads.push({ id, section, heading: section.heading, slug });
	}
	const kept: Array<ResolvedShapeSection> = heads.map(({ id, section, heading, slug }) => {
		const slugs = [slug];
		for (const alias of section.aliases ?? []) {
			const aliasSlug = matchKey(alias);
			if (aliasSlug === "") {
				notes.push({ _tag: "alias-empty", id, alias });
				continue;
			}
			if (slugs.includes(aliasSlug)) continue;
			const aliasHolder = holders.get(aliasSlug);
			if (aliasHolder !== undefined) {
				notes.push({ _tag: "slug-collision", id, slug: aliasSlug, holder: aliasHolder });
				continue;
			}
			holders.set(aliasSlug, id);
			slugs.push(aliasSlug);
		}
		return {
			id,
			heading,
			slugs,
			required: section.required ?? true,
			allowEmpty: section.allow_empty ?? false,
			contains: section.contains ?? [],
			minLinks: section.min_links ?? 0,
			...(section.min_words === undefined ? {} : { minWords: section.min_words }),
			...(section.role === undefined ? {} : { role: section.role }),
		};
	});
	const keptIds = new Set(kept.map((section) => section.id));
	const order: Array<string> = [];
	for (const id of listed) {
		if (keptIds.has(id)) order.push(id);
		else if (!setAside.has(id)) notes.push({ _tag: "order-entry-unknown", id });
	}
	return Option.some({
		type,
		lead: declaration.lead ?? "optional",
		extraSections: declaration.extra_sections ?? "allow",
		order,
		sections: kept,
		notes,
	});
};

// ---------------------------------------------------------------------------------------------------------------------
// Comparing a resolved shape with an outline
// ---------------------------------------------------------------------------------------------------------------------

/**
 * One thing a section's content lacks.
 *
 * @public
 */
export type ShapeUnmet =
	| { readonly _tag: "empty" }
	| { readonly _tag: "contains"; readonly kind: ShapeContentKind }
	| { readonly _tag: "links"; readonly required: number; readonly actual: number };

/**
 * A departure of a body from its type's shape. Each carries its lint code and the range it reports on, taken from the
 * outline: `range` is absent only for `missing` and `lead-missing` of a document with no title heading.
 *
 * - `missing`: a required section has no heading at depth 2. `range` is the title's heading. `foundAtDepth` is present
 *   when a heading that would count sits at another depth (the first one in the document), so a message can say where.
 * - `order`: a section sits out of order; `relation` says whether it belongs `"after"` or `"before"` the kept section
 *   `target` (whose document heading is `targetHeading`). `range` is the section's heading. Of the sections of
 *   `order` the longest run that follows it stays; when several longest runs tie, the earliest in document order is
 *   kept, so the later heading is the one flagged: a swap of two sections flags the second.
 * - `content`: a section lacks what the shape requires of its own content or its subsections'; `unmet` lists all of it.
 * - `unexpected`: a section the shape does not declare, where it forbids extras. It has no declared id.
 * - `duplicate`: a second heading of a declared section. `range` is the second heading.
 * - `lead-missing`: the shape requires text under the title and there is none. `range` is the title's heading.
 *
 * `heading` is the document's own heading text for a present section and the declared heading for a missing one;
 * `slug` is the outline's own (deduplicated) slug of a present section's heading.
 *
 * @public
 */
export type ShapeFinding =
	| {
			readonly _tag: "missing";
			readonly code: "shape-section-missing";
			readonly section: string;
			readonly heading: string;
			readonly foundAtDepth?: number;
			readonly range?: MarkdownRange;
	  }
	| {
			readonly _tag: "order";
			readonly code: "shape-section-order";
			readonly section: string;
			readonly heading: string;
			readonly slug: string;
			readonly relation: "after" | "before";
			readonly target: string;
			readonly targetHeading: string;
			readonly range: MarkdownRange;
	  }
	| {
			readonly _tag: "content";
			readonly code: "shape-section-content";
			readonly section: string;
			readonly heading: string;
			readonly slug: string;
			readonly unmet: ReadonlyArray<ShapeUnmet>;
			readonly range: MarkdownRange;
	  }
	| {
			readonly _tag: "unexpected";
			readonly code: "shape-section-unexpected";
			readonly heading: string;
			readonly slug: string;
			readonly range: MarkdownRange;
	  }
	| {
			readonly _tag: "duplicate";
			readonly code: "shape-section-duplicate";
			readonly section: string;
			readonly heading: string;
			readonly slug: string;
			readonly range: MarkdownRange;
	  }
	| {
			readonly _tag: "lead-missing";
			readonly code: "shape-lead-missing";
			readonly range?: MarkdownRange;
	  };

/** The depth-2 sections of a body in document order, wherever they sit in the tree (S4). */
const bodySections = (outline: MarkdownOutline): ReadonlyArray<OutlineSection> => {
	const found: Array<OutlineSection> = [];
	const walk = (sections: ReadonlyArray<OutlineSection>): void => {
		for (const section of sections) {
			if (section.depth === 2) found.push(section);
			else if (section.depth < 2) walk(section.children);
		}
	};
	walk(outline.sections);
	return found;
};

/** What a section's subtree holds: its own content and its subsections', flags OR-ed and links summed. */
interface Held {
	readonly empty: boolean;
	readonly orderedList: boolean;
	readonly unorderedList: boolean;
	readonly table: boolean;
	readonly codeFence: boolean;
	readonly links: number;
}

const subtreeHeld = (section: OutlineSection): Held => {
	let held: Held = {
		empty: section.content.empty,
		orderedList: section.content.orderedList,
		unorderedList: section.content.unorderedList,
		table: section.content.table,
		codeFence: section.content.codeFence,
		links: section.counts.links,
	};
	for (const child of section.children) {
		const below = subtreeHeld(child);
		held = {
			empty: held.empty && below.empty,
			orderedList: held.orderedList || below.orderedList,
			unorderedList: held.unorderedList || below.unorderedList,
			table: held.table || below.table,
			codeFence: held.codeFence || below.codeFence,
			links: held.links + below.links,
		};
	}
	return held;
};

const holds = (held: Held, kind: ShapeContentKind): boolean => {
	switch (kind) {
		case "ordered_list":
			return held.orderedList;
		case "unordered_list":
			return held.unorderedList;
		case "list":
			return held.orderedList || held.unorderedList;
		case "table":
			return held.table;
		case "code_fence":
			return held.codeFence;
	}
};

/**
 * The indices (into `values`) of the longest strictly increasing subsequence, the earliest in document order among
 * the longest: the one whose positions are smallest, element by element.
 */
const keptRun = (values: ReadonlyArray<number>): ReadonlySet<number> => {
	const n = values.length;
	// `from[i]`: the length of the longest increasing run that starts at i.
	const from: Array<number> = new Array(n).fill(1);
	for (let i = n - 1; i >= 0; i--) {
		for (let j = i + 1; j < n; j++) {
			if ((values[j] as number) > (values[i] as number)) from[i] = Math.max(from[i] as number, 1 + (from[j] as number));
		}
	}
	const longest = Math.max(0, ...from);
	const kept = new Set<number>();
	let need = longest;
	let last = -1;
	for (let i = 0; i < n && need > 0; i++) {
		if (from[i] === need && (last < 0 || (values[i] as number) > (values[last] as number))) {
			kept.add(i);
			last = i;
			need--;
		}
	}
	return kept;
};

interface Claimed {
	readonly section: OutlineSection;
	/** The declared section the heading's slug matches, the first in claim order; none for an undeclared section. */
	readonly declared: ResolvedShapeSection | undefined;
}

/**
 * Claim each body section by the slug of its text (S3): the first declared section whose slugs match owns it. `first` holds
 * the first heading of each declared section the body has, by id; `duplicates` the later ones.
 */
const claimSections = (
	shape: ResolvedShape,
	outline: MarkdownOutline,
): {
	readonly claims: ReadonlyArray<Claimed>;
	readonly first: ReadonlyMap<string, Claimed>;
	readonly duplicates: ReadonlySet<Claimed>;
} => {
	const claims: Array<Claimed> = bodySections(outline).map((section) => {
		const slug = matchKey(section.text);
		return { section, declared: shape.sections.find((candidate) => candidate.slugs.includes(slug)) };
	});
	const first = new Map<string, Claimed>();
	const duplicates = new Set<Claimed>();
	for (const claim of claims) {
		if (claim.declared === undefined) continue;
		if (first.has(claim.declared.id)) duplicates.add(claim);
		else first.set(claim.declared.id, claim);
	}
	return { claims, first, duplicates };
};

/** For each declared section the body lacks at depth 2, the depth of its first heading anywhere else in the outline. */
const headingsElsewhere = (shape: ResolvedShape, outline: MarkdownOutline): ReadonlyMap<string, number> => {
	const found = new Map<string, number>();
	const walk = (sections: ReadonlyArray<OutlineSection>): void => {
		for (const section of sections) {
			if (section.depth !== 2) {
				const key = matchKey(section.text);
				const owner = shape.sections.find((candidate) => candidate.slugs.includes(key));
				if (owner !== undefined && !found.has(owner.id)) found.set(owner.id, section.depth);
			}
			walk(section.children);
		}
	};
	walk(outline.sections);
	return found;
};

const compare = (shape: ResolvedShape, outline: MarkdownOutline): ReadonlyArray<ShapeFinding> => {
	const title = outline.sections.find((section) => section.depth === 1);
	const titleRange = title?.headingRange;
	const rangeOf = (range: MarkdownRange | undefined) => (range === undefined ? {} : { range });
	const findings: Array<ShapeFinding> = [];

	// Step 5, listed first: the lead sits on the title, as `Missing` does.
	const leadEmpty = title === undefined ? outline.preamble.content.empty : title.content.empty;
	if (shape.lead === "required" && leadEmpty) {
		findings.push({ _tag: "lead-missing", code: "shape-lead-missing", ...rangeOf(titleRange) });
	}

	// Step 1: claim each body section by the slug of its text.
	const { claims, first, duplicates } = claimSections(shape, outline);

	// Step 2: a required section with no heading is missing.
	const elsewhere = headingsElsewhere(shape, outline);
	for (const declared of shape.sections) {
		if (declared.required && !first.has(declared.id)) {
			const foundAt = elsewhere.get(declared.id);
			findings.push({
				_tag: "missing",
				code: "shape-section-missing",
				section: declared.id,
				heading: declared.heading,
				...(foundAt === undefined ? {} : { foundAtDepth: foundAt }),
				...rangeOf(titleRange),
			});
		}
	}

	// Step 3: the first heading of each ordered section, in document order, keeps its longest run in `order`.
	const sequence = claims.filter(
		(claim) =>
			claim.declared !== undefined && first.get(claim.declared.id) === claim && shape.order.includes(claim.declared.id),
	);
	const positions = sequence.map((claim) => shape.order.indexOf((claim.declared as ResolvedShapeSection).id));
	const keptIndices = keptRun(positions);
	const keptByPosition = [...keptIndices].map((index) => ({
		position: positions[index] as number,
		claim: sequence[index] as Claimed,
	}));
	const misplaced = new Map<Claimed, Extract<ShapeFinding, { _tag: "order" }>>();
	sequence.forEach((claim, index) => {
		if (keptIndices.has(index)) return;
		const position = positions[index] as number;
		const before = keptByPosition.filter((entry) => entry.position < position).at(-1);
		const after = keptByPosition.find((entry) => entry.position > position);
		const anchor = before ?? after;
		if (anchor === undefined) return;
		misplaced.set(claim, {
			_tag: "order",
			code: "shape-section-order",
			section: (claim.declared as ResolvedShapeSection).id,
			heading: claim.section.text,
			slug: claim.section.slug,
			relation: before === undefined ? "before" : "after",
			target: (anchor.claim.declared as ResolvedShapeSection).id,
			targetHeading: anchor.claim.section.text,
			range: claim.section.headingRange,
		});
	});

	// The rest, in document order of the heading each is about.
	for (const claim of claims) {
		const declared = claim.declared;
		if (declared === undefined) {
			if (shape.extraSections === "forbid") {
				findings.push({
					_tag: "unexpected",
					code: "shape-section-unexpected",
					heading: claim.section.text,
					slug: claim.section.slug,
					range: claim.section.headingRange,
				});
			}
			continue;
		}
		if (duplicates.has(claim)) {
			findings.push({
				_tag: "duplicate",
				code: "shape-section-duplicate",
				section: declared.id,
				heading: claim.section.text,
				slug: claim.section.slug,
				range: claim.section.headingRange,
			});
			continue;
		}
		const order = misplaced.get(claim);
		if (order !== undefined) findings.push(order);
		// Step 4: content, over the section's subtree.
		const held = subtreeHeld(claim.section);
		const unmet: Array<ShapeUnmet> = [];
		if (!declared.allowEmpty && held.empty) unmet.push({ _tag: "empty" });
		for (const kind of declared.contains) {
			if (!holds(held, kind)) unmet.push({ _tag: "contains", kind });
		}
		if (held.links < declared.minLinks) unmet.push({ _tag: "links", required: declared.minLinks, actual: held.links });
		if (unmet.length > 0) {
			findings.push({
				_tag: "content",
				code: "shape-section-content",
				section: declared.id,
				heading: claim.section.text,
				slug: claim.section.slug,
				unmet,
				range: claim.section.headingRange,
			});
		}
	}
	return findings;
};

// ---------------------------------------------------------------------------------------------------------------------
// Inserting a missing section
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Why a missing section gets no fix: one of the kit's refusals (`section-not-found`, `takes-over-section`,
 * `unclosed-html-block`), or `not-missing` (the shape declares no such section, or the document already has a heading
 * for it). `message` is for a person.
 *
 * @public
 */
export interface ShapeFixRefusal {
	readonly reason: OutlineInsertionReason | "unknown-section" | "not-missing";
	readonly message: string;
}

const insertion = (
	shape: ResolvedShape,
	outline: MarkdownOutline,
	sectionId: string,
): Option.Option<OutlineInsertion> => {
	const declared = shape.sections.find((section) => section.id === sectionId);
	if (declared === undefined) return Option.none();
	const { first } = claimSections(shape, outline);
	if (first.has(sectionId)) return Option.none();
	/** The outline's own (deduplicated) slug of the first heading of a declared section the body has. */
	const present = (id: string): string | undefined => first.get(id)?.section.slug;
	const index = shape.order.indexOf(sectionId);
	const place = (): OutlinePlace => {
		if (index < 0) return "end";
		for (let i = index - 1; i >= 0; i--) {
			const slug = present(shape.order[i] as string);
			if (slug !== undefined) return { after: slug };
		}
		for (let i = index + 1; i < shape.order.length; i++) {
			const slug = present(shape.order[i] as string);
			if (slug !== undefined) return { before: slug };
		}
		return "end";
	};
	return Option.some({ heading: declared.heading, depth: 2, at: place() });
};

const fix = (
	shape: ResolvedShape,
	outline: MarkdownOutline,
	sectionId: string,
): Result.Result<MarkdownEdit, ShapeFixRefusal> => {
	const placed = insertion(shape, outline, sectionId);
	if (Option.isNone(placed)) {
		return shape.sections.some((section) => section.id === sectionId)
			? Result.fail({ reason: "not-missing", message: `Section "${sectionId}" is already in the document` })
			: Result.fail({ reason: "unknown-section", message: `Type "${shape.type}" declares no section "${sectionId}"` });
	}
	return Result.mapError(outline.insertSection(placed.value), (error) => ({
		reason: error.reason,
		message: error.message,
	}));
};

/**
 * Document shapes: the declaration of a type's body structure.
 *
 * @public
 */
export const Shape: {
	/** The schema of `[types.<Name>.shape]`: a table, or `false`. */
	readonly Declaration: typeof ShapeDeclaration;
	/** The schema of the shape table: `order`, `lead`, `extra_sections` and `sections`. */
	readonly Table: typeof ShapeTable;
	/** The schema of one declared section. */
	readonly Section: typeof ShapeSection;
	/** The kinds of block a section may be required to hold. */
	readonly ContentKind: typeof ShapeContentKind;
	/**
	 * The keys of the `types.*.shape` tables of a raw config table that the schema does not know, as dotted paths
	 * (`types.Decision.shape.sections.context.requried`): what a decode drops without a word. A misspelt table
	 * (`section` for `sections`) is reported as the table. Pure; input that is not a table names nothing.
	 */
	readonly unknownKeys: (raw: unknown) => ReadonlyArray<string>;
	/**
	 * The declared shape with its defaults filled and its slugs computed. None for no declaration or `false`. Never
	 * fails: an `order` entry naming no section, a section with no heading and a second section holding a taken slug
	 * are set aside and noted.
	 */
	readonly resolve: (type: string, declaration: ShapeDeclaration | undefined) => Option.Option<ResolvedShape>;
	/**
	 * How a body departs from its type's shape. Pure and synchronous; each finding carries its lint code and a range
	 * taken from the outline. The sections of `order` keep their longest run in order and each other one is an `order`
	 * finding; when several longest runs tie the earliest in document order is kept, so the later heading is the one
	 * flagged (a swap of two sections flags the second).
	 */
	readonly compare: (shape: ResolvedShape, outline: MarkdownOutline) => ReadonlyArray<ShapeFinding>;
	/**
	 * The insertion for a missing section, placed where `order` says: after the nearest earlier ordered section that is
	 * present, else before the nearest later one, else at the end. None when the shape declares no such section or the
	 * body already has it.
	 */
	readonly insertion: (
		shape: ResolvedShape,
		outline: MarkdownOutline,
		sectionId: string,
	) => Option.Option<OutlineInsertion>;
	/**
	 * `insertion`, then the outline's `insertSection`: the edit that adds a missing section. A refusal keeps the reason:
	 * no fix is offered and the finding stays.
	 */
	readonly fix: (
		shape: ResolvedShape,
		outline: MarkdownOutline,
		sectionId: string,
	) => Result.Result<MarkdownEdit, ShapeFixRefusal>;
} = {
	Declaration: ShapeDeclaration,
	Table: ShapeTable,
	Section: ShapeSection,
	ContentKind: ShapeContentKind,
	unknownKeys,
	resolve,
	compare,
	insertion,
	fix,
};
