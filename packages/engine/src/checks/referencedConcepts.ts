import type { Change, Source } from "@effected/facts";
import { FactGraph } from "@effected/facts";
import type { DiskFactsShape, LinkTargets, LoadedConcept, ReferencedConcept, ReferencedConcepts } from "@okfit/core";
import { Derivation } from "@okfit/profiles";
import type { Context } from "effect";
import { Effect, Option, Path } from "effect";
import type { Documents } from "../engine/documents.js";
import type { EngineServices } from "../engine/Engine.js";
import type { BundleInputs } from "../engine/events.js";
import type { ReferenceContext } from "../validate/references.js";
import { referenceValuesIn, resolveReferenceOn, resolvedConcept } from "../validate/references.js";
import { referenceDiskOf } from "./engineChecks.js";
import { sameEntries } from "./engineFacts.js";

/** How each field of a {@link ReferencedConcept} is compared: a field added to it is a type error here until it is. */
const FIELDS: { readonly [K in keyof ReferencedConcept]-?: true } = { bundle: true, id: true, body: true };
const FIELD_NAMES = Object.keys(FIELDS) as ReadonlyArray<keyof ReferencedConcept>;

/**
 * Two values of `Facts.ReferencedConcepts` are the same when they hold the same references, each to the same concept with
 * the same body.
 *
 * @internal
 */
export const sameReferencedConcepts = (a: ReferencedConcepts, b: ReferencedConcepts): boolean =>
	a === b || sameEntries(a, b, (x, y) => FIELD_NAMES.every((field) => x[field] === y[field]));

const NONE: ReferencedConcepts = new Map();

/**
 * What {@link makeReferencedConcepts} works from.
 *
 * @internal
 */
export interface ReferencedConceptsEnv {
	readonly facts: FactGraph;
	readonly documents: Pick<Documents, "bundle" | "linkTargets">;
	readonly inputsOf: (root: string) => Source<Option.Option<BundleInputs>>;
	/** The set step's reference context of each root. */
	readonly references: { readonly get: (root: string) => Source<ReferenceContext | undefined> };
	readonly context: Context.Context<EngineServices>;
	/** The disk the `references` check asks, so a value both resolve is read once. Called only when there is one to resolve. */
	readonly disk: () => DiskFactsShape;
}

/**
 * The values of `Facts.ReferencedConcepts`, one source per root. Resolving a reference reads the disk and a digest is an
 * Effect, so neither can be a fact's compute: the value is worked out here and committed by the engine.
 *
 * @internal
 */
export interface ReferencedConceptsSources {
	readonly source: (root: string) => Source<ReferencedConcepts>;
	/**
	 * The change that brings the root's value up to date with its documents and its reference context, or none when it
	 * holds. With `wanted` false, or no reference declared, the value is the empty map and nothing is resolved or hashed. A
	 * value whose read fails is left out: the `references` check says so.
	 */
	readonly refresh: (root: string, wanted: boolean) => Effect.Effect<ReadonlyArray<Change>>;
	readonly release: (root: string) => void;
}

/** @internal */
export const makeReferencedConcepts = (env: ReferencedConceptsEnv): ReferencedConceptsSources => {
	const { facts, documents } = env;
	const sources = facts.sourceFamily<ReferencedConcepts>("referencedConcepts", () => NONE, {
		equals: sameReferencedConcepts,
	});
	/** The digest of each concept value: a concept is a new value when its file is read as another text, and only then. */
	const digests = new WeakMap<LoadedConcept, string>();
	/** What each concept writes that may be a reference, under the types and link targets it was enumerated with. */
	const written = new WeakMap<
		LoadedConcept,
		{ readonly types: unknown; readonly targets: LinkTargets; readonly values: ReadonlyArray<string> }
	>();

	const writtenIn = (concept: LoadedConcept, config: BundleInputs["config"], targets: LinkTargets) => {
		const held = written.get(concept);
		if (held !== undefined && held.types === config.types && held.targets === targets) return held.values;
		const values = referenceValuesIn(concept, config, targets)
			.map(({ value }) => value.trim())
			.filter((value) => value.includes(":"));
		written.set(concept, { types: config.types, targets, values });
		return values;
	};

	const digestOf = (concept: LoadedConcept) =>
		Effect.gen(function* () {
			const held = digests.get(concept);
			if (held !== undefined) return held;
			const body = yield* Derivation.bodyDigest(concept.document.source);
			digests.set(concept, body);
			return body;
		});

	const resolvedFor = (root: string, context: ReferenceContext, { config }: BundleInputs) =>
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const targets = facts.getOrThrow(documents.linkTargets(root));
			const values = new Set(
				[...facts.getOrThrow(documents.bundle(root)).concepts.values()].flatMap((concept) =>
					writtenIn(concept, config, targets),
				),
			);
			if (values.size === 0) return NONE;
			const disk = referenceDiskOf(env.disk());
			const found = new Map<string, ReferencedConcept>();
			for (const value of values) {
				const resolution = yield* Effect.option(resolveReferenceOn(disk, path, context, value));
				if (Option.isNone(resolution) || resolution.value._tag !== "concept") continue;
				const concept = resolvedConcept(context.loaded, resolution.value);
				if (concept === undefined) continue;
				const { bundle, id } = resolution.value;
				found.set(value, { bundle, id, body: yield* digestOf(concept) });
			}
			return found;
		}).pipe(Effect.provideContext(env.context));

	return {
		source: (root) => sources.get(root),
		refresh: (root, wanted) =>
			Effect.gen(function* () {
				const context = facts.current(env.references.get(root));
				const inputs = facts.current(env.inputsOf(root));
				const value =
					wanted && context !== undefined && context.references.size > 0 && Option.isSome(inputs)
						? yield* resolvedFor(root, context, inputs.value)
						: NONE;
				const source = sources.get(root);
				return sameReferencedConcepts(facts.current(source), value) ? [] : [FactGraph.set(source, value)];
			}),
		release: (root) => {
			sources.remove(root);
		},
	};
};
