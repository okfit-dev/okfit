import { Deferred, Effect, Exit } from "effect";

/** One file's held results: the revision they are for, and an outcome per variant. */
interface Held<O> {
	readonly revision: string;
	readonly outcomes: Map<string, Deferred.Deferred<O>>;
}

/**
 * What a resolver keeps of the files it has loaded: the outcome of a load per (real path, revision, variant), the variant
 * being what else a load depends on, such as the name a plugin is declared under. It keeps nothing else: the text a load was made from
 * lives only in the load's own fiber.
 *
 * @internal
 */
export interface LoadCache<O> {
	/**
	 * The outcome held for the file at `revision` under `variant`, else the outcome of `load`, which runs once however
	 * many callers ask at once and in a fiber of its own, so a caller that is interrupted leaves the others their answer. A
	 * request for another revision of the file drops every outcome held for the one before it, so a long-lived process
	 * keeps one revision per file.
	 */
	readonly get: (file: string, revision: string, variant: string, load: Effect.Effect<O>) => Effect.Effect<O>;
	/** What is held, least recently asked first. */
	readonly held: () => ReadonlyArray<{
		readonly file: string;
		readonly revision: string;
		readonly variants: number;
	}>;
}

/**
 * A {@link LoadCache} that keeps at most `capacity` files, the least recently asked leaving first. An outcome that `keeps`
 * says no to answers those who wait for it and is not kept: the next request loads again.
 *
 * @internal
 */
export const makeLoadCache = <O>(
	capacity: number,
	keeps: (outcome: O) => boolean = () => true,
): Effect.Effect<LoadCache<O>> =>
	Effect.sync(() => {
		const entries = new Map<string, Held<O>>();
		return {
			get: (file, revision, variant, load) =>
				Effect.suspend(() => {
					const known = entries.get(file);
					// Most recently asked last: re-insert, so the first key is always the one to drop.
					entries.delete(file);
					const held: Held<O> = known?.revision === revision ? known : { revision, outcomes: new Map() };
					entries.set(file, held);
					for (const stale of entries.keys()) {
						if (entries.size <= capacity) break;
						entries.delete(stale);
					}
					const answered = held.outcomes.get(variant);
					if (answered !== undefined) return Deferred.await(answered);
					// Registered before anything can yield, so a second request that arrives at once finds it and waits.
					const outcome = Deferred.makeUnsafe<O>();
					held.outcomes.set(variant, outcome);
					return Effect.forkDetach(
						load.pipe(
							Effect.exit,
							Effect.flatMap((exit) => {
								// A load that did not answer is not kept either.
								const kept = Exit.isSuccess(exit) && keeps(exit.value);
								if (!kept && held.outcomes.get(variant) === outcome) held.outcomes.delete(variant);
								return Deferred.done(outcome, exit);
							}),
						),
					).pipe(Effect.andThen(Deferred.await(outcome)));
				}),
			held: () => [...entries].map(([file, held]) => ({ file, revision: held.revision, variants: held.outcomes.size })),
		};
	});
