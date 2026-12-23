/** @jsxRuntime automatic */
/** @jsxImportSource react */
// Run from source, tsx compiles this file with the tsconfig of the folder okfit is started in, which need not be this
// package's, so the file says itself how its JSX compiles.

import { Doc } from "@effected/cli-kit";
import type { MultiSelectItem, PinnedFit, Screen } from "@effected/cli-kit/ui";
import { DocView, MultiSelect, Styled } from "@effected/cli-kit/ui";
import type { ChangeSince, PickerCandidate } from "@okfit/engine";
import { Box, Text } from "ink";
import type { ReactElement, ReactNode } from "react";
import { useMemo } from "react";
import { oneLine } from "../render/text.js";
import type { PickerRow } from "./verify-layout.js";

/**
 * What the picker screen draws on top of the kit's `MultiSelect`: the rows' candidates and the drifted rows' previews
 * (both by bundle, then concept id), the lines pinned under the list, and whether the diff pane is drawn at all.
 */
export interface PreviewScreenOptions {
	readonly message: string;
	readonly sections: Parameters<typeof MultiSelect.screen<PickerRow>>[0]["sections"];
	/** The candidate behind each row, by the row's bundle (its place among the plan's `Ready` bundles), then id. */
	readonly candidates: ReadonlyArray<ReadonlyMap<string, PickerCandidate>>;
	/** The diff of each drifted row, by the same two keys. */
	readonly previews: ReadonlyArray<ReadonlyMap<string, ChangeSince>>;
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

/**
 * The patch from its first hunk on: the `diff --git`, `index`, `---` and `+++`
 * lines name the one file the row already names, and `---`/`+++` would be
 * painted as a removal and an addition. The diff text is file content from a
 * repository that may belong to someone else, and a diff exists to show what
 * changed, so it is drawn revealing: the kit's `Doc.diffText` writes each bidi, invisible, TAG, line-separator and
 * control character, each non-ASCII space look-alike (an NBSP) and, with `escapes: "reveal"`, the control character of
 * an escape sequence as a `<U+XXXX>` marker (painted as a warning), where removing it would draw a tampered line and
 * the original alike. The patch is split here at LF only and every CR stays where it was, so the kit reads the same
 * line ends this count does (a CR directly before an LF is the end of a CRLF line, any other CR is marked), and the
 * line count and the cap see the lines the screen draws. The patch's final break is stripped as `\n` alone: stripping
 * `\r?\n` would take the CR of a CRLF line end and leave the last line's own CR at the very end of the text, where the
 * kit drops one trailing CR unseen. The `+`, `-` and space prefix and the indentation stay.
 */
const hunksOf = (patch: string): ReadonlyArray<string> => {
	const lines = patch.replace(/\n$/, "").split("\n");
	const first = lines.findIndex((line) => line.startsWith("@@"));
	return first === -1 ? (patch.length === 0 ? [] : lines) : lines.slice(first);
};

const REASON_TEXT = {
	unbound: "no integrity binding records what was verified",
	"no-commit-before": "no commit at or before the verification",
	"not-a-repository": "not in a git repository (or its history could not be read)",
} as const;

/** The highlighted row's preview, cut to `lines` rows: its id, then the patch or why there is none. */
const Preview = (props: {
	readonly id: string;
	readonly candidate: PickerCandidate | undefined;
	readonly preview: ChangeSince | undefined;
	readonly lines: number;
}): ReactElement => {
	const { candidate, preview } = props;
	const body = Math.max(1, props.lines - 1);
	// Memoised on the patch and the budget, so moving the highlight away and back does not re-render the diff.
	const doc = useMemo(() => {
		if (preview?._tag !== "diff") return undefined;
		const hunks = hunksOf(preview.patch);
		if (hunks.length === 0) return undefined;
		const budget = Math.max(1, body - 1);
		return [
			Doc.diffText(hunks.join("\n"), {
				escapes: "reveal",
				...(hunks.length > budget ? { cap: Math.max(1, budget - 1) } : {}),
			}),
		];
	}, [preview, body]);
	let content: ReactElement;
	if (candidate === undefined) content = <Text> </Text>;
	else if (candidate.integrity !== "drifted") content = <Styled token="muted">not drifted</Styled>;
	else if (preview === undefined) content = <Styled token="muted">no preview</Styled>;
	else if (preview._tag === "no-baseline")
		content = <Styled token="muted">{`no baseline to compare: ${REASON_TEXT[preview.reason]}`}</Styled>;
	else
		content = (
			<Box flexDirection="column">
				<Styled token="muted">{`changed since ${oneLine(preview.baseline)}:`}</Styled>
				{doc === undefined ? <Styled token="muted">(no textual difference)</Styled> : <DocView doc={doc} />}
			</Box>
		);
	return (
		<Box flexDirection="column" flexGrow={1} overflow="hidden">
			<Text wrap="truncate-end">
				<Styled token="emphasis">{oneLine(props.id)}</Styled>
			</Text>
			{content}
		</Box>
	);
};

/**
 * The picker screen for `CliUi.run`: the kit's `MultiSelect` with the footer pinned, the list taking every line the
 * terminal has left (`height: "fill"`) and, when a row is drifted, the highlighted row's preview in its `aside` (the
 * patch since its verification was bound, why there is no baseline, or `not drifted`). Resolves the selected rows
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
