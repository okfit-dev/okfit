import type { MarkdownEdit } from "@effected/markdown";
import { MarkdownOutline } from "@effected/markdown";
import type { OkfitConfig, ResolvedShape, ShapeFixRefusal } from "@okfit/core";
import { Bundle, Shape } from "@okfit/core";
import type { Result } from "effect";
import { Option } from "effect";

/**
 * A required section a document lacks, and the edit that inserts it.
 *
 * @public
 */
export interface MissingSection {
	/** The id the section is declared under. */
	readonly section: string;
	/** The declared heading, the one the edit writes. */
	readonly heading: string;
	/** The message `shape-section-missing` reports for it: how a front end tells which section a diagnostic is about. */
	readonly message: string;
	/**
	 * The edit, over the text that was asked about, that inserts an empty section where the shape's `order` puts it, or
	 * why there is no place for it. Each edit stands alone: after one is applied, ask again for the next.
	 */
	readonly edit: Result.Result<MarkdownEdit, ShapeFixRefusal>;
}

/**
 * The shape a document's type declares, and what the document lacks of it.
 *
 * @public
 */
export interface DocumentShape {
	readonly shape: ResolvedShape;
	/** The missing required sections, in the order `shape` lists its sections. */
	readonly missing: ReadonlyArray<MissingSection>;
}

/**
 * The {@link DocumentShape} of `text`, read as the bundle file `file`, under `types`. `None` for a text that is no
 * concept and for a type that declares no shape.
 *
 * @internal
 */
export const documentShapeOf = (
	types: OkfitConfig["types"],
	file: string,
	text: string,
): Option.Option<DocumentShape> => {
	const { concept } = Bundle.parseFile(file, text);
	if (concept === undefined) return Option.none();
	const { type } = concept.frontmatter;
	// An own key: a document's type may be `constructor`.
	const declaration = types !== undefined && Object.hasOwn(types, type) ? types[type]?.shape : undefined;
	return Option.map(Shape.resolve(type, declaration), (shape) => {
		const outline = MarkdownOutline.of(concept.document);
		return {
			shape,
			missing: Shape.compare(shape, outline).flatMap((finding) =>
				finding._tag === "missing"
					? [
							{
								section: finding.section,
								heading: finding.heading,
								message: Shape.message(shape, finding),
								edit: Shape.fix(shape, outline, finding.section),
							},
						]
					: [],
			),
		};
	});
};
