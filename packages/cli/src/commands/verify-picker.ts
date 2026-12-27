import { Cancelled, CliInteractive } from "@effected/cli-kit";
import type { MultiSelectSection, PinnedFit } from "@effected/cli-kit/ui";
import { CliUi, Confirm, MultiSelect } from "@effected/cli-kit/ui";
import type {
	BundleEntry,
	BundleSet,
	PickerCandidate,
	RowPreview,
	VerifyBundlePlan,
	VerifySetPlan,
} from "@okfit/engine";
import { loadPreviews, repositoryTrustFor } from "@okfit/engine";
import { Console, Effect } from "effect";
import { bundleHeading } from "../internal/bundle-set.js";
import { oneLine } from "../render/text.js";
import { notCurrentReason, refusalLine } from "../render/verify.js";
import type { PickerRow } from "./verify-layout.js";

export type { PickerRow } from "./verify-layout.js";

/** One bundle's part of what the picker decided: attest exactly these ids in `entry`, as `by`. */
export interface PickedBundle {
	readonly entry: BundleEntry;
	readonly by: string;
	readonly ids: ReadonlyArray<string>;
	/** The digests of the cited files the rows were previewed with, by concept id; absent when no row cites code that is recorded. */
	readonly shownCited?: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

/**
 * What the picker decided: the bundles with a selection, in set order, each with its picked ids, and whether to
 * settle drafts (one choice for the whole selection).
 */
export interface PickedConcepts {
	readonly bundles: ReadonlyArray<PickedBundle>;
	readonly promote: boolean;
}

/**
 * Where {@link pickConcepts} gets its rows, and what it says about them.
 *
 * @remarks
 * `plan` is what the run would do in each bundle: a bundle that accepts the user offers rows, a bundle that refuses
 * them is drawn as one line with its reason and offers none. `E` and `R` are what planning may fail with and require;
 * the engine's `planVerifySet` fails with nothing.
 *
 * @internal
 */
export interface PickerSource<E = never, R = never> {
	readonly plan: Effect.Effect<VerifySetPlan, E, R>;
	/** The line printed for a bundle when its plan yields no rows. */
	readonly empty: (by: string) => string;
	/** The list screen's title. */
	readonly message: string;
}

/** A bundle of a plan that accepts the user. */
type ReadyPlan = Extract<VerifyBundlePlan, { readonly _tag: "Ready" }>;

/** One compact row: id, status, how many other actors already attested it, then `drifted` (its verification no longer binds), `code changed` (a file it cites did) and `stale` markers. */
export const pickerLabel = (candidate: PickerCandidate): string => {
	const id = oneLine(candidate.id);
	const base =
		candidate.otherAttestations === 0
			? `${id}  ${candidate.status}`
			: `${id}  ${candidate.status}  ${candidate.otherAttestations} other attestation(s)`;
	const markers = [
		...(candidate.integrity === "drifted" ? ["drifted"] : []),
		...(candidate.cited === "changed" ? ["code changed"] : []),
		...(candidate.stale ? ["stale"] : []),
	];
	return markers.length === 0 ? base : `${base}  ${markers.join("  ")}`;
};

const detailOf = (candidate: PickerCandidate): string | undefined => {
	const { title, description } = candidate;
	if (title !== null && description !== null) return oneLine(`${title} — ${description}`);
	const one = title ?? description;
	return one === null ? undefined : oneLine(one);
};

/**
 * A bundle's candidates grouped into one section per type, in candidate order, each titled by its type and scoped to
 * its bundle by `id` (the bundle's name), so the same concept id in two bundles is two rows. With `headings` each
 * section also names its bundle as its `group`: the kit draws the heading once above that bundle's sections and again
 * when it scrolls off the top. Without them (the one-bundle picker) a section is its type alone.
 */
export const pickerSections = (
	ready: ReadonlyArray<ReadyPlan>,
	headings?: ReadonlyArray<string>,
): ReadonlyArray<MultiSelectSection<PickerRow>> =>
	ready.flatMap((bundle, index) => {
		const byType = new Map<string, Array<PickerCandidate>>();
		for (const candidate of bundle.candidates) {
			const rows = byType.get(candidate.type);
			if (rows === undefined) byType.set(candidate.type, [candidate]);
			else rows.push(candidate);
		}
		return [...byType].map(([type, rows]) => ({
			title: oneLine(type),
			id: bundle.entry.name,
			...(headings === undefined ? {} : { group: oneLine(headings[index] ?? "") }),
			items: rows.map((candidate) => {
				const detail = detailOf(candidate);
				return {
					key: candidate.id,
					label: pickerLabel(candidate),
					value: { bundle: index, id: candidate.id },
					...(detail === undefined ? {} : { detail }),
				};
			}),
		}));
	});

/**
 * The list screen over `sections`. A list with no line to pin and no diff to preview is the kit's stock
 * `MultiSelect.screen`, exactly as before there were several bundles. Any other list is the same screen with the
 * footer lines pinned, the list filling the terminal and, when a row drifted or cites code that changed, the highlighted row's diff in its
 * `aside` (`verify-preview.tsx`).
 *
 * @remarks
 * The previews of every `Ready` bundle are read before the first frame, each under its own bundle's repository trust,
 * and only when the run is interactive, since otherwise the prompt fails `NotInteractive` without mounting. They are
 * not loaded as the highlight moves: git runs no process while a frame is drawn, and loading on demand needs live
 * plumbing this screen does not have. The screen's module, and with it React and Ink, loads only when it mounts.
 */
const screenPrompt = (input: {
	readonly message: string;
	readonly sections: ReadonlyArray<MultiSelectSection<PickerRow>>;
	readonly ready: ReadonlyArray<ReadyPlan>;
	readonly footer: ReadonlyArray<string>;
	readonly pane: boolean;
	readonly onFooterDrawn: (fit: PinnedFit) => void;
	/** Told the previews of each `Ready` bundle, in order, before the first frame. */
	readonly onPreviews: (previews: ReadonlyMap<string, RowPreview>) => void;
}) =>
	Effect.gen(function* () {
		if (input.footer.length === 0 && !input.pane) {
			return yield* CliUi.prompt(MultiSelect.screen({ message: input.message, sections: input.sections }));
		}
		const interactive = yield* CliInteractive;
		const candidates = input.ready.map(
			(bundle) => new Map(bundle.candidates.map((candidate) => [candidate.id, candidate] as const)),
		);
		const previews: Array<ReadonlyMap<string, RowPreview>> = [];
		for (const bundle of input.ready) {
			const read =
				input.pane && interactive
					? yield* loadPreviews(bundle.candidates, bundle.entry).pipe(repositoryTrustFor(bundle.entry))
					: new Map<string, RowPreview>();
			input.onPreviews(read);
			previews.push(read);
		}
		return yield* CliUi.prompt(
			CliUi.lazy(() =>
				import("./verify-preview.js").then((module) => ({
					default: module.previewScreen({
						message: input.message,
						sections: input.sections,
						candidates,
						previews,
						footer: input.footer,
						pane: input.pane,
						onFooterDrawn: input.onFooterDrawn,
					}),
				})),
			),
		);
	});

/**
 * The picker over a plan: list what each bundle that accepts the user offers, let the person pick, confirm.
 *
 * @remarks
 * With one `Ready` bundle and no `Refused` one this is the one-bundle picker: sections by type, no bundle heading.
 * Otherwise each section is titled by its type and carries its bundle as the kit's `group` (the bundle's heading and the
 * identity it will attest as), which the kit draws above that bundle's sections; and a bundle
 * that refuses the user, or has nothing to offer, is one line pinned under the list (refusals first): it has no rows,
 * so it cannot be focused or selected. When the terminal is too short for every pinned line, the cut refusal lines
 * (read from the kit's `onFooterDrawn`) are printed to stderr once the list closes, whether it was confirmed or
 * cancelled. The confirm's summary of each bundle that will be written is printed nowhere: on a short terminal the kit
 * scrolls it (`requireDetail`) and yes is unavailable until its last line has been drawn; enter before that answers
 * no. A row's key is its bundle's name
 * and its id, so the same id in two bundles is two rows; a plan that repeats a bundle is a defect and dies before
 * anything mounts. When a row drifted or cites code that changed the list gains a preview pane showing the highlighted row's diffs
 * since its verification was bound. Text that came from a bundle is cleaned where this module builds a string from it and again
 * where the screen draws it; cleaning is idempotent, so the second pass changes nothing.
 *
 * Resolves to `undefined` (after printing why) when there is nothing to do, with no screen mounted: each `Ready`
 * bundle's `source.empty` line (under its heading when there are several) on stdout and each refusal on stderr. Fails
 * `Cancelled` on Esc, `q`, Ctrl-C or a "no" answer, and `NotInteractive` when no screen can mount. Writes nothing.
 */
export const pickConcepts = <E, R>(input: { readonly set: BundleSet }, source: PickerSource<E, R>) =>
	Effect.gen(function* () {
		const plan = yield* source.plan;
		const ready = plan.bundles.filter((bundle): bundle is ReadyPlan => bundle._tag === "Ready");
		const refused = plan.bundles.filter(
			(bundle): bundle is Extract<VerifyBundlePlan, { readonly _tag: "Refused" }> => bundle._tag === "Refused",
		);
		const grouped = ready.length > 1 || refused.length > 0;
		const headings = ready.map(
			(bundle) => `${bundleHeading(input.set, bundle.entry)}  (verifying as ${oneLine(bundle.by)})`,
		);

		for (const bundle of ready) {
			for (const entry of bundle.leftOut) {
				const why = entry.notCurrent === undefined ? entry.reason : notCurrentReason(entry.notCurrent);
				const where = grouped ? ` (${oneLine(bundle.entry.name)})` : "";
				yield* Console.log(oneLine(`left out ${entry.id}${where}: ${why}`));
			}
		}

		const keys = new Set<string>();
		for (const bundle of ready) {
			for (const candidate of bundle.candidates) {
				const key = JSON.stringify([bundle.entry.name, candidate.id]);
				if (keys.has(key)) {
					return yield* Effect.die(
						new Error(
							`verify picker: two rows share a key: concept "${oneLine(candidate.id)}" of bundle "${oneLine(bundle.entry.name)}" appears twice in the plan, so the plan names that bundle more than once`,
						),
					);
				}
				keys.add(key);
			}
		}

		const offering = ready.filter((bundle) => bundle.candidates.length > 0);
		if (offering.length === 0) {
			for (const bundle of ready) {
				if (grouped) yield* Console.log(bundleHeading(input.set, bundle.entry));
				// Rows that exist but were all left out: the source's "nothing to do" wording would be false.
				yield* Console.log(
					oneLine(
						bundle.leftOut.length > 0
							? "nothing to verify now: every candidate was left out, for the reason on its line above"
							: source.empty(oneLine(bundle.by)),
					),
				);
			}
			for (const bundle of refused) yield* Console.error(refusalLine(input.set, bundle));
			return undefined;
		}

		const sections = pickerSections(ready, grouped ? headings : undefined);
		// Refusals come first: a short terminal cuts the footer from its end, and a refusal matters more than an empty bundle.
		const refusals = refused.map((bundle) => refusalLine(input.set, bundle));
		const footer = [
			...refusals,
			...ready.flatMap((bundle, index) =>
				bundle.candidates.length === 0 && grouped ? [`${headings[index] ?? ""}: nothing to verify`] : [],
			),
		];
		const changed = ready.some((bundle) =>
			bundle.candidates.some(({ integrity, cited }) => integrity === "drifted" || cited === "changed"),
		);
		// The digests of the cited files each bundle's rows were previewed with, for the write to compare.
		const shownCited: Array<ReadonlyMap<string, ReadonlyMap<string, string>>> = [];
		// How many footer lines the kit drew on the frame the screen closed on. Until its first frame is committed it has
		// drawn none (a prompt that fails `NotInteractive` never mounts), so every refusal is then said below.
		const drawn = { footer: 0 };
		// Whatever the screen could not draw of the refusals is said on stderr once it closes, however it closes.
		const picks = yield* screenPrompt({
			message: source.message,
			sections,
			ready,
			footer,
			pane: changed,
			onPreviews: (previews) => {
				shownCited.push(
					new Map([...previews].flatMap(([id, { cited }]) => (cited.digests.size === 0 ? [] : [[id, cited.digests]]))),
				);
			},
			onFooterDrawn: (fit) => {
				drawn.footer = fit.shown;
			},
		}).pipe(
			Effect.ensuring(
				Effect.suspend(() =>
					Effect.forEach(refusals.slice(drawn.footer), (text) => Console.error(text), { discard: true }),
				),
			),
		);
		if (picks.length === 0) {
			yield* Console.log("nothing selected; nothing written");
			return undefined;
		}

		const chosen = ready.flatMap((bundle, index) => {
			const ids = picks.filter((pick) => pick.bundle === index).map((pick) => pick.id);
			return ids.length === 0 ? [] : [{ bundle, ids, shownCited: shownCited[index] ?? new Map() }];
		});
		const drafts = chosen.reduce(
			(count, { bundle, ids }) =>
				count +
				bundle.candidates.filter((candidate) => ids.includes(candidate.id) && candidate.status === "draft").length,
			0,
		);
		const total = picks.length;
		// The confirm question is one line the terminal may cut: the screen's detail lines name every bundle that will be
		// written, in full.
		const detail = grouped
			? chosen.map(({ bundle, ids }) =>
					oneLine(`${bundleHeading(input.set, bundle.entry)}: ${ids.length} concept(s) as ${bundle.by}`),
				)
			: [];
		const answer = yield* CliUi.prompt(
			Confirm.screen({
				message: grouped
					? `Attest ${total} concept(s) in ${chosen.length} bundle(s)?`
					: `Attest ${total} concept(s) as ${oneLine(chosen[0]?.bundle.by ?? "")}?`,
				initial: true,
				// A short terminal cuts the summary of what is about to be written. The kit then scrolls it and makes yes
				// unavailable until its last line has been drawn, so nothing is written without having been shown.
				...(detail.length === 0 ? {} : { detail, requireDetail: true }),
				toggles: drafts > 0 ? [{ key: "promote", label: `promote ${drafts} draft(s) to stable`, value: true }] : [],
			}),
		);
		if (!answer.confirmed) return yield* new Cancelled({ reason: "escape" });
		return {
			bundles: chosen.map((each) => ({
				entry: each.bundle.entry,
				by: each.bundle.by,
				ids: each.ids,
				...(each.shownCited.size === 0 ? {} : { shownCited: each.shownCited }),
			})),
			promote: answer.toggles.promote ?? false,
		} satisfies PickedConcepts;
	});
