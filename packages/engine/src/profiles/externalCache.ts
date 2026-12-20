import { Deferred, Effect, Exit } from "effect";
import type { ExternalOutcome } from "./external.js";

/** One manifest's held results: the revision they are for, and an outcome per "may the code run". */
interface Held {
	readonly revision: string;
	readonly outcomes: Map<boolean, Deferred.Deferred<ExternalOutcome>>;
}

/**
 * What a resolver keeps of the external profiles it has loaded: the outcome of a load per (manifest real path, revision,
 * whether the code may run). It keeps nothing else: the texts a load was made from live only in the load's own fiber.
 *
 * @internal
 */
export interface ExternalCache {
	/**
	 * The outcome held for the manifest at `revision` under `mayRun`, else the outcome of `load`, which runs once however
	 * many callers ask at once and in a fiber of its own, so a caller that is interrupted leaves the others their answer. A
	 * request for another revision of the manifest drops every outcome held for the one before it, so a long-lived process
	 * keeps one revision per manifest.
	 */
	readonly get: (
		manifest: string,
		revision: string,
		mayRun: boolean,
		load: Effect.Effect<ExternalOutcome>,
	) => Effect.Effect<ExternalOutcome>;
	/** What is held, least recently asked first. */
	readonly held: () => ReadonlyArray<{
		readonly manifest: string;
		readonly revision: string;
		readonly variants: number;
	}>;
}

/**
 * An {@link ExternalCache} that keeps at most `capacity` manifests, the least recently asked leaving first.
 *
 * @internal
 */
export const makeExternalCache = (capacity: number): Effect.Effect<ExternalCache> =>
	Effect.sync(() => {
		const entries = new Map<string, Held>();
		return {
			get: (manifest, revision, mayRun, load) =>
				Effect.suspend(() => {
					const known = entries.get(manifest);
					// Most recently asked last: re-insert, so the first key is always the one to drop.
					entries.delete(manifest);
					const held: Held = known?.revision === revision ? known : { revision, outcomes: new Map() };
					entries.set(manifest, held);
					for (const stale of entries.keys()) {
						if (entries.size <= capacity) break;
						entries.delete(stale);
					}
					const answered = held.outcomes.get(mayRun);
					if (answered !== undefined) return Deferred.await(answered);
					// Registered before anything can yield, so a second request that arrives at once finds it and waits.
					const outcome = Deferred.makeUnsafe<ExternalOutcome>();
					held.outcomes.set(mayRun, outcome);
					return Effect.forkDetach(
						load.pipe(
							Effect.exit,
							Effect.flatMap((exit) => {
								// A load that did not answer is not kept: the next request asks again.
								if (!Exit.isSuccess(exit) && held.outcomes.get(mayRun) === outcome) held.outcomes.delete(mayRun);
								return Deferred.done(outcome, exit);
							}),
						),
					).pipe(Effect.andThen(Deferred.await(outcome)));
				}),
			held: () =>
				[...entries].map(([manifest, held]) => ({ manifest, revision: held.revision, variants: held.outcomes.size })),
		};
	});
