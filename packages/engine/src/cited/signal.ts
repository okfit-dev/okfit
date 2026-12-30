import type { DiagnosticSeverity, DiskFactsShape, LoadedBundle, LoadedConcept } from "@okfit/core";
import { Diagnostic, DiagnosticRange, Timestamp } from "@okfit/core";
import type { DateTime } from "effect";
import { Effect, Path, Schema } from "effect";
import { diskForRun } from "../checks/outside.js";
import type { BundleEntry } from "../config/set.js";
import type { ConceptSignal } from "../provenance/Trust.js";
import { Trust } from "../provenance/Trust.js";
import type { PathOps } from "../validate/repository.js";
import { resourceValuesOf } from "../validate/resources.js";
import type { CitedFile, CitedSite } from "./files.js";
import { citedSiteOf, readCited } from "./files.js";

/**
 * What the files a concept cites say of its human verification, beside `integrity`, which is about the concept's own text:
 * `changed` (one is not what it was), `not-checked` (one could not be compared), `not-recorded` (the verification says
 * nothing of one), `unchanged`, and `none` (it cites no file, or no human verification stands that a file could change
 * under). The first that applies wins.
 *
 * @public
 */
export const CitedState = Schema.Literals(["unchanged", "changed", "not-checked", "not-recorded", "none"]);
/** @public */
export type CitedState = typeof CitedState.Type;

/**
 * A concept's `CitedState` and the cited values, as written, whose files changed.
 *
 * @public
 */
export interface CitedSignal {
	readonly state: CitedState;
	readonly changed: ReadonlyArray<string>;
}

/** @internal */
export const NO_CITED: CitedSignal = { state: "none", changed: [] };

/** The {@link CitedSignal} `citedSignals` gave a concept id; `none` for an id it was not asked about. @public */
export const citedFor = (cited: ReadonlyMap<string, CitedSignal> | undefined, id: string): CitedSignal =>
	cited?.get(id) ?? NO_CITED;

/** The digest the concept's verification recorded for `value`. @internal */
export const recordedDigest = (concept: LoadedConcept, value: string): string | undefined => {
	const recorded = concept.frontmatter.integrity?.verified?.resources;
	return recorded !== undefined && Object.hasOwn(recorded, value) ? recorded[value] : undefined;
};

/** Whether the file is there to compare and is not what was recorded. @internal */
export const hasChanged = (concept: LoadedConcept, { value, outcome }: CitedFile): boolean => {
	const recorded = recordedDigest(concept, value);
	return recorded !== undefined && outcome._tag === "Digest" && outcome.digest !== recorded;
};

/** Whether the concept's verification recorded a digest of any file: what the check asks before it does any work. @internal */
export const recordsDigests = (concept: LoadedConcept): boolean =>
	Object.keys(concept.frontmatter.integrity?.verified?.resources ?? {}).length > 0;

/** The `resource-changed` finding of one changed file, at the value that cites it. It never holds text of the file. @internal */
export const changedFinding = (
	concept: LoadedConcept,
	verified: { readonly by: string; readonly at: DateTime.Utc },
	{ value, path }: CitedFile,
	severity: DiagnosticSeverity,
): Diagnostic => {
	const range = DiagnosticRange.forFrontmatterPath(concept.document, path);
	return Diagnostic.make({
		file: concept.path,
		code: "resource-changed",
		severity,
		message: `"${value}" changed since ${verified.by} verified this concept at ${Schema.encodeSync(Timestamp)(verified.at)}; read it again, then run okfit verify ${concept.id}`,
		...(range === undefined ? {} : { range }),
	});
};

/** The signal of a concept whose verification stands, from every file it cites. @internal */
export const citedSignalOf = (concept: LoadedConcept, files: ReadonlyArray<CitedFile>): CitedSignal => {
	const changed = files.filter((file) => hasChanged(concept, file)).map(({ value }) => value);
	if (changed.length > 0) return { state: "changed", changed };
	const named = new Set(files.map(({ value }) => value));
	// A value with a digest that is no longer a file (a directory now, or inside a bundle) was not compared with anything.
	const lost = resourceValuesOf(concept).some(
		({ value }) => !named.has(value) && recordedDigest(concept, value) !== undefined,
	);
	if (files.length === 0) return lost ? { state: "not-checked", changed } : NO_CITED;
	const unreadable = files.some(({ outcome }) => outcome._tag === "None");
	const readable = files.filter(({ outcome }) => outcome._tag === "Digest");
	const unrecorded = readable.some(({ value }) => recordedDigest(concept, value) === undefined);
	// A verification from before digests were kept says nothing of any file, so that is what is said while one could be read.
	const recordsNone = concept.frontmatter.integrity?.verified?.resources === undefined;
	if (recordsNone && unrecorded) return { state: "not-recorded", changed };
	if (unreadable || lost) return { state: "not-checked", changed };
	return { state: unrecorded ? "not-recorded" : "unchanged", changed };
};

/**
 * One concept's {@link CitedSignal} over a disk. No file is read for a concept with no human verification that stands, a
 * draft or a deprecated one.
 *
 * @internal
 */
export const citedOver = Effect.fnUntraced(function* (
	disk: DiskFactsShape,
	path: PathOps,
	site: CitedSite,
	concept: LoadedConcept,
	signal: ConceptSignal | undefined,
) {
	if (signal?.integrity !== "current" || Trust.exempt(concept)) return NO_CITED;
	return citedSignalOf(concept, yield* readCited(disk, path, site, concept));
});

/**
 * The {@link CitedSignal} of every concept of `ids` (absent: of the bundle), by id, reading each cited file once.
 *
 * @public
 */
export const citedSignals = Effect.fn("Cited.signals")(function* (
	entry: BundleEntry,
	bundle: LoadedBundle,
	signals: ReadonlyMap<string, ConceptSignal>,
	ids?: Iterable<string>,
) {
	const path = yield* Path.Path;
	const disk = yield* diskForRun;
	const site = citedSiteOf(entry, bundle);
	const concepts = new Map<string, LoadedConcept>(bundle.concepts);
	const out = new Map<string, CitedSignal>();
	for (const id of ids ?? concepts.keys()) {
		const concept = concepts.get(id);
		if (concept !== undefined) out.set(id, yield* citedOver(disk, path, site, concept, signals.get(id)));
	}
	return out as ReadonlyMap<string, CitedSignal>;
});
