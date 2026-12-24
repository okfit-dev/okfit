import type { Document } from "@effected/cli-kit";
import { Doc } from "@effected/cli-kit";
import type { LeftReason, LeftReference, OtherBundleEdits } from "@okfit/engine";
import { oneLine } from "./text.js";

/** `humanMoveDoc`'s input shape. @internal */
export interface MoveLines {
	readonly from: string;
	readonly to: string;
	readonly edits: ReadonlyArray<{ readonly path: string; readonly count: number }>;
	readonly drifts: ReadonlyArray<string>;
	readonly dryRun: boolean;
	/** The files rewritten in the other bundles of the project. */
	readonly others?: ReadonlyArray<OtherBundleEdits>;
	/** What the other bundles hold that was left as it was. */
	readonly left?: ReadonlyArray<LeftReference>;
}

const references = (count: number): string => `(${count} ${count === 1 ? "reference" : "references"})`;

const LEFT: Readonly<Record<LeftReason, string>> = {
	"read-only": "the bundle is read-only",
	unreadable: "it could not be read",
	"outside-root": "the new path is outside the reference's root",
	symlinked: "it is, or sits under, a link",
	unrewritable: "the new path cannot be written there",
};

/** `<reference> in <file> of bundle <name>: <why>`, without the parts that are not known. */
const leftLine = ({ bundle, path, reference, reason }: LeftReference): string => {
	const where = path === undefined ? `bundle ${oneLine(bundle)}` : `${oneLine(path)} of bundle ${oneLine(bundle)}`;
	const what = reference === undefined ? where : `${oneLine(reference)} in ${where}`;
	// It was not looked in or not followed, so whether it refers to the moved concept at all is not known.
	const unknown = reference === undefined || reason === "unreadable";
	return `${what}: ${LEFT[reason]}${unknown ? ", so it may still refer to the old path" : ""}`;
};

const fact = (text: string) => Doc.line(text, { wrap: false });

/**
 * `okfit mv`'s human output: a headline, one line per rewritten file, then the files rewritten in other bundles and what
 * was left there with the reason, the concepts the move
 * leaves drifted (a human re-verifies those that were verified; `sync` reports one whose integrity block it cannot edit),
 * and the next step.
 *
 * @internal
 */
export const humanMoveDoc = (input: MoveLines): Document => {
	const rewrote = input.dryRun ? "would rewrite" : "rewrote";
	const others = input.others ?? [];
	const drifts = [
		...input.drifts,
		...others.flatMap(({ bundle, drifts: ids }) => ids.map((id) => `${oneLine(bundle)}: ${oneLine(id)}`)),
	];
	const lines = [
		input.dryRun ? `would move ${input.from} -> ${input.to}; nothing written` : `moved ${input.from} -> ${input.to}`,
		...input.edits.map((edit) => `  ${rewrote} ${edit.path} ${references(edit.count)}`),
		...others.flatMap(({ bundle, edits }) =>
			edits.map((edit) => `  ${rewrote} ${oneLine(edit.path)} in bundle ${oneLine(bundle)} ${references(edit.count)}`),
		),
		...(input.left ?? []).map((left) => `  ${input.dryRun ? "would leave" : "left"} ${leftLine(left)}`),
		...(drifts.length > 0
			? [
					`will drift (a human re-verifies any that were verified; okfit sync reports any whose integrity block it cannot edit): ${drifts.join(", ")}`,
				]
			: []),
		"next: okfit sync",
	];
	return lines.map(fact);
};
