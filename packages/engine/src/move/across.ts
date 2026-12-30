import { MarkdownEdit } from "@effected/markdown";
import type { LoadedBundle } from "@okfit/core";
import { Graph } from "@okfit/core";
import type { DateTime, PlatformError } from "effect";
import { Effect, FileSystem, Option, Path, Result } from "effect";
import type { Digest } from "effect/crypto";
import { changedFiles } from "../changedDuringLoad.js";
import type { BundleEntry, BundleSet } from "../config/set.js";
import { classifyLink } from "../confinement.js";
import { MoveError } from "../errors.js";
import type { SiblingTarget } from "../graph/runSet.js";
import { siblingTarget } from "../graph/runSet.js";
import { Trust } from "../provenance/Trust.js";
import { readConfined } from "../sync/write.js";
import type { LoadedSet } from "../validate/references.js";
import { loadEach, referenceContextFor, resolveReference } from "../validate/references.js";
import { realOrAbsent, stripSuffix, withinRoot } from "../validate/repository.js";
import { stripBom } from "../verify/locate.js";
import type { LoadedText, MoveEdit } from "./edits.js";
import { editText } from "./edits.js";
import type { LocatedValue } from "./references.js";
import { locatedValues } from "./references.js";
import { readMarkdownSources } from "./sources.js";
import { fitsAt, respellNamed, respellSibling } from "./spelling.js";

/**
 * Why a reference in another bundle was left as it was: its bundle is `read-only`; the bundle, a file or a path the
 * reference names cannot be read (`unreadable`); no path under the reference's root names the new place
 * (`outside-root`); a link stands at the file, or on the reference's way to the moved concept (`symlinked`); or its text
 * could not be replaced without changing how the file reads (`unrewritable`).
 *
 * @public
 */
export type LeftReason = "read-only" | "unreadable" | "outside-root" | "symlinked" | "unrewritable";

/**
 * A reference in another bundle a move leaves as it was, or a file or bundle it could not look in.
 *
 * @public
 */
export interface LeftReference {
	readonly bundle: string;
	readonly reason: LeftReason;
	/** The file, or the directory that could not be listed; absent when the whole bundle could not be read. */
	readonly path?: string;
	/** The reference as written; absent when the file could not be read, so what it refers to is not known. */
	readonly reference?: string;
}

/**
 * The files a move rewrites in one other bundle.
 *
 * @public
 */
export interface OtherBundleEdits {
	readonly bundle: string;
	readonly root: string;
	readonly edits: ReadonlyArray<MoveEdit>;
	/** Ids, by the rule of `MovePlan.drifts`. */
	readonly drifts: ReadonlyArray<string>;
}

/** What {@link planAcross} plans over. */
interface AcrossOptions {
	readonly set: BundleSet;
	/** The bundle the concept moves in, as loaded: the entry of `set` at its root is not an "other". */
	readonly own: LoadedBundle;
	/** The moved file, before and after: bundle-relative `.md` paths. */
	readonly from: string;
	readonly to: string;
	readonly now: DateTime.Utc;
}

/** @internal */
export interface AcrossPlan {
	/** The bundles with edits, in set order. */
	readonly others: ReadonlyArray<OtherBundleEdits>;
	/** In set order, then by file and position; equal rows once. */
	readonly left: ReadonlyArray<LeftReference>;
	readonly notMounted: ReadonlyArray<string>;
	/** Every Markdown file the plan read in those bundles, for the comparison before the first write. */
	readonly sources: ReadonlyArray<LoadedText>;
}

/** What a value of another bundle is to the moved concept; `undefined` when it is nothing to it. */
type Hit =
	| { readonly _tag: "named"; readonly absolute: string }
	| { readonly _tag: "sibling"; readonly target: SiblingTarget }
	/** It names the moved file through a link inside the bundle, so no concept answers to the path it has. */
	| { readonly _tag: "linked" }
	| undefined;

type Asking<A> = Effect.Effect<A, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path>;

/** A row for {@link LeftReference} with the place it is ordered by. */
interface Row {
	readonly reason: LeftReason;
	readonly path?: string;
	readonly reference?: string;
	readonly at: number;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * How a refusal or a failure names a file of a bundle other than the moved concept's.
 *
 * @internal
 */
export const labelOf = (file: string, entry: BundleEntry): string => `${file} (bundle ${entry.name})`;

/** The questions a value of one other bundle is asked about the moved concept. */
const asking = (
	entry: BundleEntry,
	bundle: LoadedBundle,
	options: AcrossOptions,
	/** The moved file's real path. */
	movedReal: Asking<string>,
) => {
	const { own, from, to } = options;
	const movedId = from.slice(0, -3);
	// Only the bundle the concept moves in can answer, so only it is asked. The name is not read: there is one bundle.
	const loaded: LoadedSet = { loaded: new Map([[own.root, { name: "", bundle: own }]]), localOnly: new Set() };
	const context = referenceContextFor(entry, loaded);

	const hitOf = (file: string, value: LocatedValue): Asking<Hit> =>
		Effect.gen(function* () {
			const kind = value.body ? Graph.resolve(bundle, file, value.raw)._tag : undefined;
			if (value.body && kind !== "url" && kind !== "external") return undefined;
			if (entry.references.size > 0) {
				const resolution = yield* resolveReference(context, value.raw);
				if (resolution._tag === "concept" && resolution.id === movedId)
					return { _tag: "named", absolute: resolution.absolute } as const;
				if (resolution._tag === "file") {
					const fs = yield* FileSystem.FileSystem;
					if ((yield* fs.realPath(resolution.absolute)) === (yield* movedReal)) return { _tag: "linked" } as const;
				}
				// `missing` also stands for a path whose real place could not be read: that one may still be the moved file.
				if (resolution._tag === "missing" && Option.isSome(resolution.root.local)) {
					const path = yield* Path.Path;
					const absolute = path.resolve(resolution.root.local.value, resolution.path);
					if (withinRoot(resolution.root.local.value, absolute, path)) yield* realOrAbsent(absolute);
				}
			}
			if (kind !== "external") return undefined;
			const target = yield* siblingTarget(entry, file, value.raw, loaded);
			return target?.ref.id === movedId ? ({ _tag: "sibling", target } as const) : undefined;
		});

	/** The new text of a hit, or why there is none. */
	const respell = (
		file: string,
		value: LocatedValue,
		hit: Extract<Hit, { _tag: "named" | "sibling" }>,
	): Asking<{ readonly text: string } | { readonly reason: LeftReason }> =>
		Effect.gen(function* () {
			const path = yield* Path.Path;
			let text: string;
			if (hit._tag === "sibling") {
				const { root, from: linking } = hit.target;
				text = respellSibling(
					value.raw,
					{
						from: linking,
						file,
						target: path.join(root, to),
						id: to.slice(0, -3),
						angle: value.reference?.angle === true,
					},
					path,
				);
			} else {
				const fs = yield* FileSystem.FileSystem;
				const written = value.raw.trim();
				const root = entry.references.get(written.slice(0, written.indexOf(":")));
				if (root === undefined || Option.isNone(root.local)) return { reason: "unrewritable" } as const;
				// One spelling for both ends: as written when the reference reached the bundle by its own path, else both real.
				const lexical = withinRoot(own.root, hit.absolute, path);
				const base = lexical ? root.local.value : yield* fs.realPath(root.local.value);
				const target = path.join(lexical ? own.root : yield* fs.realPath(own.root), to);
				const next = respellNamed(value.raw, { base, target }, path);
				if (next === undefined) return { reason: "outside-root" } as const;
				// A named path is never decoded, so a `#` or `?` in it would be read as the start of its suffix.
				const suffix = written.length - stripSuffix(written).length;
				if (stripSuffix(next).length + suffix !== next.length) return { reason: "unrewritable" } as const;
				text = next;
			}
			if (value.reference === undefined || !fitsAt(text, value.reference, value.body))
				return { reason: "unrewritable" } as const;
			return { text };
		});

	return { hitOf, respell };
};

/** What one other bundle, loaded, has for the move. `changed` names the files saved again, or gone, since the load. */
const planBundle = Effect.fn("Move.otherBundle")(function* (
	entry: BundleEntry,
	bundle: LoadedBundle,
	options: AcrossOptions,
	movedReal: Asking<string>,
) {
	const path = yield* Path.Path;
	const read = yield* Effect.result(readMarkdownSources(bundle, { reserved: false, gone: "changed" }));
	if (Result.isFailure(read)) {
		const rows: ReadonlyArray<Row> = [{ reason: "unreadable", at: 0 }];
		return { rows, edits: [], drifts: [], changed: [], sources: [] };
	}
	const { sources: nonConcepts, unreadable, escaped } = read.success;
	const rows: Array<Row> = [
		// The load leaves out a directory it cannot list and still succeeds.
		...bundle.diagnostics
			.filter((diagnostic) => diagnostic.code === "walk-unreadable")
			.map((diagnostic): Row => ({ reason: "unreadable", path: diagnostic.file, at: 0 })),
		...unreadable.map((file): Row => ({ reason: "unreadable", path: file, at: 0 })),
		...escaped.map((file): Row => ({ reason: "symlinked", path: file, at: 0 })),
	];
	const files = [
		...[...bundle.concepts.values()].map((concept) => ({ concept, isConcept: true as const })),
		...nonConcepts.map((concept) => ({ concept, isConcept: false as const })),
	].toSorted((a, b) => byText(a.concept.path, b.concept.path));
	const { hitOf, respell } = asking(entry, bundle, options, movedReal);

	const edits: Array<MoveEdit> = [];
	const drifts = new Set<string>();
	const edited: Array<string> = [];
	const changed: Array<string> = [...read.success.changed];
	// An alias inside the bundle whose new text is its target's own is covered by the target's edit; it is known once
	// every file is planned.
	const aliases: Array<{ readonly target: string; readonly text: string; readonly rows: ReadonlyArray<Row> }> = [];
	for (const item of files) {
		const { concept, isConcept } = item;
		const file = concept.path;
		const rowOf = (value: LocatedValue, reason: LeftReason): Row => ({
			reason,
			path: file,
			reference: value.raw,
			at: value.at,
		});
		const pending: Array<MarkdownEdit> = [];
		const rewritten: Array<LocatedValue> = [];
		for (const value of locatedValues(concept, entry.config, () => true)) {
			const next = yield* Effect.gen(function* () {
				const hit = yield* hitOf(file, value);
				if (hit === undefined) return undefined;
				if (hit._tag === "linked") return { reason: "symlinked" } as const;
				if (entry.access === "read") return { reason: "read-only" } as const;
				return yield* respell(file, value, hit);
			}).pipe(Effect.catchTag("PlatformError", () => Effect.succeed({ reason: "unreadable" } as const)));
			if (next === undefined) continue;
			if ("reason" in next || value.reference === undefined) {
				rows.push(rowOf(value, "reason" in next ? next.reason : "unrewritable"));
				continue;
			}
			const { offset, length } = value.reference;
			pending.push(MarkdownEdit.make({ offset, length, content: next.text }));
			rewritten.push(value);
		}
		if (pending.length === 0) continue;
		const all = (reason: LeftReason) => rewritten.map((value) => rowOf(value, reason));
		const { text, unrecordable } = yield* editText({ ...item, pending, config: entry.config });
		const outcome = yield* Effect.gen(function* () {
			const classified = yield* classifyLink(bundle.root, file);
			if (classified._tag === "Inside") return { alias: classified.inside } as const;
			if (classified._tag === "Outside") return { reason: "symlinked" } as const;
			const now = yield* readConfined(bundle.root, path.join(bundle.root, file));
			return "refused" in now ? ({ reason: "symlinked" } as const) : ({ before: now.text, bom: now.bom } as const);
		}).pipe(
			Effect.catchTag("PlatformError", (error) =>
				// A file that is gone since the load has changed as surely as one that was edited.
				Effect.succeed(
					error.reason._tag === "NotFound" ? ({ gone: true } as const) : ({ reason: "unreadable" } as const),
				),
			),
		);
		if ("reason" in outcome) rows.push(...all(outcome.reason));
		else if ("alias" in outcome) aliases.push({ target: outcome.alias, text, rows: all("symlinked") });
		else if ("gone" in outcome || stripBom(outcome.before).text !== concept.document.source) changed.push(file);
		else {
			// The loader drops a leading byte-order mark; give back the one the file had.
			const before = outcome.before;
			edits.push({ path: file, count: pending.length, text: (outcome.bom ? "\uFEFF" : "") + text, before });
			const id = file.slice(0, -3);
			if (unrecordable) drifts.add(id);
			if (isConcept) edited.push(id);
		}
	}
	for (const alias of aliases) {
		const target = edits.find((edit) => edit.path === alias.target);
		if (target === undefined || stripBom(target.text).text !== alias.text) rows.push(...alias.rows);
	}
	if (edited.length > 0) {
		const signals = yield* Trust.signals(bundle, entry.config, options.now);
		for (const id of edited) if (signals.get(id)?.integrity === "current") drifts.add(id);
	}
	const sources = files.map(
		({ concept }): LoadedText => ({
			root: bundle.root,
			file: concept.path,
			text: concept.document.source,
			label: labelOf(concept.path, entry),
		}),
	);
	return {
		rows: rows as ReadonlyArray<Row>,
		edits,
		drifts: [...drifts].sort(),
		changed: changed.toSorted(byText),
		sources,
	};
});

/** The rows of one bundle as reported: by file, then position, equal ones once. */
const reported = (entry: BundleEntry, rows: ReadonlyArray<Row>): ReadonlyArray<LeftReference> => {
	const seen = new Set<string>();
	return rows
		.toSorted((a, b) => byText(a.path ?? "", b.path ?? "") || a.at - b.at)
		.map(({ at: _at, ...row }): LeftReference => ({ bundle: entry.name, ...row }))
		.filter(({ reason, path, reference }) => {
			const key = JSON.stringify([reason, path, reference]);
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
};

/**
 * What the move of a concept means for the other bundles of the set: the new text of every file of a writable one that
 * holds a named reference or a sibling link to it, and what is left as it was with the reason. A frontmatter value is
 * read as a named reference only: a relative path there that leaves its bundle is not a sibling link.
 *
 * Nothing in another bundle refuses the move but a file that changed while it was read (`changed-during-read`, the file
 * named with its bundle), in any loaded bundle, a read-only one included. A bundle that is not mounted or whose config
 * is invalid is not read.
 *
 * @internal
 */
export const planAcross: (
	options: AcrossOptions,
) => Effect.Effect<AcrossPlan, MoveError, FileSystem.FileSystem | Path.Path | Digest.Digest> = Effect.fn("Move.across")(
	function* (options: AcrossOptions) {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const ownRoot = path.resolve(options.own.root);
		const entries = options.set.bundles.filter((entry) => path.resolve(entry.root) !== ownRoot);
		const loads = yield* loadEach({ ...options.set, bundles: entries });
		const refuse = (changed: ReadonlyArray<string>) =>
			new MoveError({ reason: "changed-during-read", detail: MoveError.list(changed) });
		// A file that changed under the load is missing from its bundle, so its references would be left with nothing said.
		const missed = loads.flatMap(({ entry, bundle }) =>
			Result.isSuccess(bundle) ? changedFiles(bundle.success).map((file) => labelOf(file, entry)) : [],
		);
		if (missed.length > 0) return yield* refuse(missed);
		const movedReal = yield* Effect.cached(fs.realPath(path.join(options.own.root, options.from)));

		const others: Array<OtherBundleEdits> = [];
		const left: Array<LeftReference> = [];
		const sources: Array<LoadedText> = [];
		const resaved: Array<string> = [];
		for (const entry of entries) {
			if (entry.state === "not-mounted") continue;
			const bundle = loads.find((load) => load.entry === entry)?.bundle;
			if (bundle === undefined || Result.isFailure(bundle)) {
				left.push({ bundle: entry.name, reason: "unreadable" });
				continue;
			}
			const planned = yield* planBundle(entry, bundle.success, options, movedReal);
			left.push(...reported(entry, planned.rows));
			sources.push(...planned.sources);
			resaved.push(...planned.changed.map((file) => labelOf(file, entry)));
			if (planned.edits.length > 0)
				others.push({
					bundle: entry.name,
					root: bundle.success.root,
					edits: planned.edits,
					drifts: planned.drifts,
				});
		}
		if (resaved.length > 0) return yield* refuse(resaved);
		const notMounted = entries.filter((entry) => entry.state === "not-mounted").map((entry) => entry.name);
		return { others, left, notMounted, sources };
	},
);
