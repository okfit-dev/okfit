import type { ConceptSignal, ProfileDiagnostic } from "@okfit/profiles";
import { Option } from "effect";
import type { Fact, FactGraph, Source, SourceFamily } from "../facts/FactGraph.js";
import type { MigrationFinding } from "../migrate/findings.js";
import { hasLegacyKeyNames, keyRenamesFor } from "../sync/legacyKeys.js";
import type { Documents } from "./documents.js";
import type { BundleInputs } from "./events.js";

/**
 * What a step's `RunResult` carries besides the conformance and lint findings, as nodes of the fact graph.
 *
 * `profileDiagnostics` and `legacyKeys` are facts over the bundle fact (and the bundle's inputs), so they recompute when
 * the bundle does and keep their revision when the list comes out the same. `signals` and `migration` are sources the step
 * stores: a trust signal hashes a concept (an effect, through `Digest`) and a migration report reads the Markdown that is
 * not a concept, and a fact's compute is synchronous and pure. Each is stored whole with a structural equality, so a
 * step that finds the same signals or findings leaves its revision where it was.
 *
 * @internal
 */
export interface ReportFacts {
	/** `Profile.check` over the bundle (R5: not a check, because a profile's codes are not core's); `[]` without a profile. */
	readonly profileDiagnostics: (root: string) => Fact<ReadonlyArray<ProfileDiagnostic>>;
	/** The sorted ids of the concepts that still carry okfit's old key names; `[]` for a root with no inputs. */
	readonly legacyKeys: (root: string) => Fact<ReadonlyArray<string>>;
	/** The trust signal of every concept of the root, keyed by concept id; one member per root. */
	readonly signals: SourceFamily<ReadonlyMap<string, ConceptSignal>>;
	/** What reads differently under a target OKF version; one member per root and target, keyed {@link migrationKey}. */
	readonly migration: SourceFamily<ReadonlyArray<MigrationFinding>>;
	/** Drops the root's members of every family. Call it after the facts that read them are gone. */
	readonly release: (root: string) => void;
}

/** The key of one root's migration report under one target: apart by a character no path or version holds. */
export const migrationKey = (root: string, target: string): string => `${root}\0${target}`;

const sameJson = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

const sameList = <A>(a: ReadonlyArray<A>, b: ReadonlyArray<A>): boolean =>
	a.length === b.length && a.every((value, at) => sameJson(value, b[at]));

const sameSignals = (a: ReadonlyMap<string, ConceptSignal>, b: ReadonlyMap<string, ConceptSignal>): boolean =>
	a.size === b.size && [...a].every(([id, signal]) => b.has(id) && sameJson(signal, b.get(id)));

const NO_SIGNALS: ReadonlyMap<string, ConceptSignal> = new Map();

/**
 * Builds the report facts over one fact graph. `inputsOf` names the source that holds a bundle's inputs.
 *
 * @internal
 */
export const makeReportFacts = (
	facts: FactGraph,
	documents: Documents,
	inputsOf: (root: string) => Source<Option.Option<BundleInputs>>,
): ReportFacts => {
	const profileDiagnostics = facts.family<ReadonlyArray<ProfileDiagnostic>>(
		"profileDiagnostics",
		(root) => (read) => {
			const inputs = read(inputsOf(root));
			const profile = Option.isSome(inputs) ? inputs.value.profile : Option.none();
			return Option.isNone(profile) ? [] : profile.value.check(read(documents.bundle(root)));
		},
		{ equals: sameList },
	);
	const legacyKeys = facts.family<ReadonlyArray<string>>(
		"legacyKeys",
		(root) => (read) => {
			const inputs = read(inputsOf(root));
			if (Option.isNone(inputs)) return [];
			const renames = keyRenamesFor(inputs.value.config);
			return [...read(documents.bundle(root)).concepts]
				.filter(([, concept]) => hasLegacyKeyNames(concept, renames))
				.map(([id]) => id as string)
				.sort();
		},
		{ equals: sameList },
	);
	const signals = facts.sourceFamily<ReadonlyMap<string, ConceptSignal>>("signals", () => NO_SIGNALS, {
		equals: sameSignals,
	});
	const migration = facts.sourceFamily<ReadonlyArray<MigrationFinding>>("migration", () => [], { equals: sameList });
	return {
		profileDiagnostics: (root) => profileDiagnostics.get(root),
		legacyKeys: (root) => legacyKeys.get(root),
		signals,
		migration,
		release: (root) => {
			profileDiagnostics.remove(root);
			legacyKeys.remove(root);
			signals.remove(root);
			const prefix = `${root}\0`;
			for (const key of migration.keys()) if (key.startsWith(prefix)) migration.remove(key);
		},
	};
};
