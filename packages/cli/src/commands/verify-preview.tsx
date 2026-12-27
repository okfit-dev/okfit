/** @jsxRuntime automatic */
/** @jsxImportSource react */
// Run from source, tsx compiles this file with the tsconfig of the folder okfit is started in, which need not be this
// package's, so the file says itself how its JSX compiles.

import type { MultiSelectItem, PinnedFit, Screen } from "@effected/cli-kit/ui";
import { DocView, MultiSelect, Styled } from "@effected/cli-kit/ui";
import type { ChangeSince, PickerCandidate, RowPreview } from "@okfit/engine";
import { Box, Text } from "ink";
import type { ReactElement, ReactNode } from "react";
import { useMemo } from "react";
import { hunksDoc, hunksOf, sinceText } from "../render/patch.js";
import { oneLine } from "../render/text.js";
import type { PickerRow } from "./verify-layout.js";

/**
 * What the picker screen draws on top of the kit's `MultiSelect`: the rows' candidates and the changed rows' previews
 * (both by bundle, then concept id), the lines pinned under the list, and whether the diff pane is drawn at all.
 */
export interface PreviewScreenOptions {
	readonly message: string;
	readonly sections: Parameters<typeof MultiSelect.screen<PickerRow>>[0]["sections"];
	/** The candidate behind each row, by the row's bundle (its place among the plan's `Ready` bundles), then id. */
	readonly candidates: ReadonlyArray<ReadonlyMap<string, PickerCandidate>>;
	/** The diffs of each row that drifted or cites code that changed, by the same two keys. */
	readonly previews: ReadonlyArray<ReadonlyMap<string, RowPreview>>;
	/**
	 * Lines drawn under the list, outside its scrolling window: a bundle that refused the user, or one with nothing to
	 * offer. The kit draws them and reports what it cut through `onFooterDrawn`.
	 */
	readonly footer: ReadonlyArray<string>;
	/** Draw the highlighted row's diff beside (or under) the list; without it the list uses the whole screen. */
	readonly pane: boolean;
	/** Told how many of `footer`'s lines the kit drew and how many it left out, at mount and when a resize changes either. */
	readonly onFooterDrawn?: (fit: PinnedFit) => void;
}

const REASON_TEXT = {
	unbound: "no integrity binding records what was verified",
	"no-commit-before": "no commit at or before the verification",
	"not-a-repository": "not in a git repository (or its history could not be read)",
} as const;

/** One patch of a row's preview: what it is of, and its hunks or why there are none. */
interface PreviewPart {
	readonly title: string;
	readonly hunks: ReadonlyArray<string>;
}

const partOf = (change: ChangeSince, of?: string): PreviewPart => {
	const prefix = of === undefined ? "" : `${oneLine(of)}: `;
	if (change._tag === "no-baseline") {
		return { title: `${prefix}no baseline to compare: ${REASON_TEXT[change.reason]}`, hunks: [] };
	}
	const hunks = hunksOf(change.patch);
	return { title: `${prefix}${sinceText(change)}${hunks.length === 0 ? " (no textual difference)" : ""}`, hunks };
};

/** One part drawn: its title line and as much of its hunks as `lines` holds, with what was cut said on the last. */
interface DrawnPart extends PreviewPart {
	readonly lines: number;
}

/**
 * As many parts as `lines` holds, in order, each with the lines its hunks get. A part that does not fit whole is cut and
 * is the last one drawn; the parts after it are counted in `more`, for which a line is kept.
 */
const fitParts = (
	parts: ReadonlyArray<PreviewPart>,
	lines: number,
): { readonly drawn: ReadonlyArray<DrawnPart>; readonly more: number } => {
	const drawn: Array<DrawnPart> = [];
	let left = lines;
	for (const [index, part] of parts.entries()) {
		const rest = parts.length - index - 1;
		const room = left - 1 - (rest > 0 ? 1 : 0);
		if (room < 0) return { drawn, more: rest + 1 };
		const used = Math.min(room, part.hunks.length);
		drawn.push({ ...part, lines: used });
		left -= 1 + used;
	}
	return { drawn, more: 0 };
};

const Part = (props: { readonly part: DrawnPart }): ReactElement => {
	const { title, hunks, lines } = props.part;
	// Memoised on the hunks and the budget, so moving the highlight away and back does not re-render the diff.
	const doc = useMemo(
		() =>
			hunks.length === 0 || lines === 0
				? undefined
				: [hunksDoc(hunks, hunks.length > lines ? Math.max(1, lines - 1) : undefined)],
		[hunks, lines],
	);
	return (
		<Box flexDirection="column">
			{/* One line above a patch, which the line budget counts on; a reason with no patch below it may wrap. */}
			<Text wrap={hunks.length === 0 ? "wrap" : "truncate-end"}>
				<Styled token="muted">{title}</Styled>
			</Text>
			{doc === undefined ? null : <DocView doc={doc} />}
		</Box>
	);
};

/** The highlighted row's preview, cut to `lines` rows: its id, then its own patch and those of the code it cites, or why there is none. */
const Preview = (props: {
	readonly id: string;
	readonly candidate: PickerCandidate | undefined;
	readonly preview: RowPreview | undefined;
	readonly lines: number;
}): ReactElement => {
	const { candidate, preview } = props;
	const { drawn, more } = useMemo(
		() =>
			fitParts(
				preview === undefined
					? []
					: [
							...(preview.own === undefined ? [] : [partOf(preview.own)]),
							...preview.cited.changes.map(({ value, change }) => partOf(change, value)),
						],
				Math.max(1, props.lines - 1),
			),
		[preview, props.lines],
	);
	const wanted = candidate?.integrity === "drifted" || candidate?.cited === "changed";
	return (
		<Box flexDirection="column" flexGrow={1} overflow="hidden">
			<Text wrap="truncate-end">
				<Styled token="emphasis">{oneLine(props.id)}</Styled>
			</Text>
			{candidate === undefined ? (
				<Text> </Text>
			) : drawn.length > 0 || more > 0 ? (
				drawn.map((part) => <Part key={part.title} part={part} />)
			) : (
				<Styled token="muted">{wanted ? "no preview" : "not drifted"}</Styled>
			)}
			{more > 0 ? (
				<Styled token="muted">{`${more} more changed file(s); okfit verify <id> shows them all`}</Styled>
			) : null}
		</Box>
	);
};

/**
 * The picker screen for `CliUi.run`: the kit's `MultiSelect` with the footer pinned, the list taking every line the
 * terminal has left (`height: "fill"`) and, when a row drifted or cites code that changed, the highlighted row's preview
 * in its `aside` (the patches since its verification was bound, why there is no baseline, or `not drifted`). Resolves the selected rows
 * exactly as `MultiSelect.screen` does. Load this module through `CliUi.lazy` so React and Ink load only when the
 * screen mounts.
 */
export const previewScreen = (options: PreviewScreenOptions): Screen<ReadonlyArray<PickerRow>> => {
	const aside = (item: MultiSelectItem<PickerRow>, size: { readonly rows: number }): ReactNode => (
		<Preview
			id={item.value.id}
			candidate={options.candidates[item.value.bundle]?.get(item.value.id)}
			preview={options.previews[item.value.bundle]?.get(item.value.id)}
			lines={size.rows}
		/>
	);
	return MultiSelect.screen<PickerRow>({
		message: options.message,
		sections: options.sections,
		footer: options.footer,
		height: "fill",
		...(options.pane ? { aside } : {}),
		...(options.onFooterDrawn === undefined ? {} : { onFooterDrawn: options.onFooterDrawn }),
	});
};
