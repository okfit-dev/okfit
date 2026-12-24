import type { MemoryFileSystemGate } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import { DateTime, Deferred, Effect, FileSystem, Layer } from "effect";
import type { SessionRegistryServices } from "../../src/session/registry.js";
import type { RootOutcome } from "../../src/session/window.js";
import { testPlatformOutsideRepository } from "./platform.js";

/** The clock the window engine tests read: pinned, so no lint depends on the wall clock. */
export const NOW = DateTime.makeUnsafe("2026-12-07T00:00:00Z");

/**
 * {@link testPlatformOutsideRepository} where a read the `gate` holds stops at it until the gate is released: a test
 * holds a config read in flight, with the engine part-way through resolving a folder. Build the gate with
 * `MemoryFileSystem.gate({ path, times: 1 })`, so only the first read of that file is held; gating `readFile` holds
 * `readFileString` too.
 */
export const platformWithHeldRead = (gate: MemoryFileSystemGate): Layer.Layer<SessionRegistryServices> =>
	Layer.provideMerge(MemoryFileSystem.layerFaulty({ readFile: gate }), testPlatformOutsideRepository());

/** The `Validated` outcome of a revalidate; any other outcome fails the test that asked for it. */
export const validatedOf = (outcome: RootOutcome): Extract<RootOutcome, { readonly _tag: "Validated" }> => {
	if (outcome._tag !== "Validated") throw new Error(`expected a Validated outcome, got ${outcome._tag}`);
	return outcome;
};

/** The reads of one file that {@link platformWithArmedRead} holds: none until `armed` is set. */
export interface ArmedRead {
	readonly path: string;
	armed: boolean;
	/** Resolves when an armed read of the file is held. */
	arrived: Deferred.Deferred<void>;
	/** Lets every held read go on. */
	release: Deferred.Deferred<void>;
	/** How many armed reads began, and how many of them are over (answered or interrupted). */
	begun: number;
	over: number;
}

/** The reads of `path`, not held yet. */
export const armedRead = (path: string): ArmedRead => ({
	path,
	armed: false,
	arrived: Deferred.makeUnsafe<void>(),
	release: Deferred.makeUnsafe<void>(),
	begun: 0,
	over: 0,
});

/** Lets the reads held so far go on, and holds the ones that begin from now. */
export const letGoAndRearm = (held: ArmedRead): Effect.Effect<void> =>
	Effect.suspend(() => {
		const { release } = held;
		held.arrived = Deferred.makeUnsafe<void>();
		held.release = Deferred.makeUnsafe<void>();
		return Effect.asVoid(Deferred.succeed(release, undefined));
	});

/**
 * {@link testPlatformOutsideRepository} where the reads of a file are held from the moment the test arms its `reads`
 * entry: a test lets a server start and settle, then holds the reads of the work it asks for next.
 */
export const platformWithArmedRead = (...reads: ReadonlyArray<ArmedRead>): Layer.Layer<SessionRegistryServices> =>
	Layer.provideMerge(
		Layer.effect(
			FileSystem.FileSystem,
			Effect.map(FileSystem.FileSystem, (fs): FileSystem.FileSystem => {
				const holding = <A, E, R>(path: string, read: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
					Effect.suspend(() => {
						const held = reads.find((one) => one.armed && one.path === path);
						if (held === undefined) return read;
						held.begun++;
						return Deferred.succeed(held.arrived, undefined).pipe(
							Effect.andThen(Deferred.await(held.release)),
							Effect.andThen(read),
							Effect.ensuring(Effect.sync(() => void held.over++)),
						);
					});
				return {
					...fs,
					open: (path, options) => holding(path, fs.open(path, options)),
					readFile: (path) => holding(path, fs.readFile(path)),
					readFileString: (path, encoding) => holding(path, fs.readFileString(path, encoding)),
				};
			}),
		),
		testPlatformOutsideRepository(),
	);
