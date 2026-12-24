import type { OkfitConfig } from "@okfit/core";
import { Effect, FileSystem, Option, Path } from "effect";
import { withinRoot } from "../validate/repository.js";
import type { KnownCheckout } from "./boundary.js";
import { resolveBoundary } from "./boundary.js";
import { diskIdentity } from "./identity.js";
import type { ConfigRead, ConfigReader } from "./readConfigFile.js";
import { GOVERNING_FILE, readConfigFile } from "./readConfigFile.js";
import { repositoryAbove } from "./workingRepository.js";

/**
 * Why a mounted bundle's own `okfit.toml` makes it read-only: it says `[bundle] access = "read"` (`declared`), or it is
 * there and could not be read or decoded, so it may say so (`unread`).
 *
 * @public
 */
export type BundleCeiling = "declared" | "unread";

/**
 * What a project mounts, as the question "does another repository's config make this directory read-only here" needs it.
 *
 * @public
 */
export interface CeilingScope {
	/** The project root's real path. */
	readonly project: string;
	/** The declared checkouts that are present, each with its real path. */
	readonly checkouts: ReadonlyArray<{ readonly name: string; readonly real: string }>;
	/** The directories the project's `[bundles.<name>]` tables name, by real path; only those that are there. */
	readonly mounts: ReadonlyArray<string>;
}

/**
 * The directory whose `okfit.toml` makes what lies under it read-only, by real path, and what that file says.
 *
 * @public
 */
export interface CeilingHeld {
	readonly root: string;
	readonly ceiling: BundleCeiling;
}

/** What a decoded config of a bundle says of its access: its own file only, never its profile. */
export const ceilingIn = (config: OkfitConfig): BundleCeiling | undefined =>
	config.bundle?.access === "read" ? "declared" : undefined;

/** The directory a config that names no `[bundle] path` describes, below its own. */
const DEFAULT_BUNDLE = "okf";

/** The nearest directory at or above `target` that exists, by real path. */
const nearestReal = (target: string): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		for (let at = target; ; at = path.dirname(at)) {
			const real = yield* Effect.option(fs.realPath(at));
			if (Option.isSome(real)) return real.value;
			if (path.dirname(at) === at) return at;
		}
	});

/** One directory on the way up: what the disk calls it, and whether a repository's root is here. */
interface Step {
	readonly at: string;
	readonly id: string;
	readonly gitRoot: boolean;
}

/**
 * Asks, for any directory, which bundle of another repository around it says it is read-only for the project `scope`
 * describes. Each directory is looked at once for the walk's lifetime.
 *
 * @remarks
 * From the directory up, by real path, every `okfit.toml` is asked: that of a directory a `[bundles.<name>]` table names,
 * in a declared checkout, or in another git repository than the project's. The way ends below the project root and
 * everything around it, so a project never holds its own files, and at the root of the repository the directory lies in,
 * unless a declared checkout still holds that. A directory outside the project that no repository holds is walked up to
 * what it has in common with the project.
 *
 * A config counts for the directory it is in, so not when its `[bundle] path` names another one; with no path it counts
 * unless the default `okf` directory is there. One that cannot be read may say anything, so it counts when no config lies
 * nearer. Directories are told apart by device and inode, so no other spelling of a path is taken for another directory.
 *
 * @internal
 */
export const ceilingWalk = (scope: CeilingScope, read: ConfigReader = readConfigFile) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const checkouts: ReadonlyArray<KnownCheckout> = scope.checkouts;

		const around = new Set<string>();
		for (let at = scope.project; ; at = path.dirname(at)) {
			around.add(yield* diskIdentity(at));
			if (path.dirname(at) === at) break;
		}
		const checkoutIds = new Set(yield* Effect.forEach(checkouts, ({ real }) => diskIdentity(real)));
		const mountIds = new Set(yield* Effect.forEach(scope.mounts, diskIdentity));

		const steps = new Map<string, Step>();
		const stepAt = (at: string) =>
			Effect.gen(function* () {
				const known = steps.get(at);
				if (known !== undefined) return known;
				const step: Step = {
					at,
					id: yield* diskIdentity(at),
					// A directory that may not be searched cannot be written either, so it need not be told from a repository's root.
					gitRoot: yield* fs.exists(path.join(at, ".git")).pipe(Effect.orElseSucceed(() => false)),
				};
				steps.set(at, step);
				return step;
			});

		const answers = new Map<string, ConfigRead>();
		/** What the config at `at` says of that directory: `undefined` when there is none, `ceiling` absent when it allows a write. */
		const states = new Map<string, { readonly ceiling?: BundleCeiling | undefined } | undefined>();
		const says = (step: Step, mount: boolean, inCheckout: boolean) =>
			Effect.gen(function* () {
				const { at } = step;
				const file = path.join(at, GOVERNING_FILE);
				// A link that a checkout or another repository stores must not lead out of the bundle; the project's own may.
				if (inCheckout || !mount) {
					const placed = yield* resolveBoundary({ target: file, anchors: [{ path: at, real: at }], checkouts });
					if (placed._tag !== "resolved" || !withinRoot(at, placed.real, path)) return "unread" as const;
				}
				const held = answers.get(step.id);
				// Anything but a file is not opened: a FIFO nobody writes to would never answer.
				if (held === undefined && (yield* fs.stat(file)).type !== "File") return "unread" as const;
				const answer = held ?? (yield* read(file));
				if (!answer.ok) return "unread" as const;
				const ceiling = ceilingIn(answer.config);
				if (ceiling === undefined || mount) return ceiling;
				const named = answer.config.bundle?.path;
				if (named !== undefined)
					return (yield* diskIdentity(path.resolve(at, named))) === step.id ? ceiling : undefined;
				const elsewhere = yield* fs.stat(path.join(at, DEFAULT_BUNDLE)).pipe(
					Effect.map((info) => info.type === "Directory"),
					Effect.orElseSucceed(() => false),
				);
				return elsewhere ? undefined : ceiling;
			}).pipe(Effect.orElseSucceed(() => "unread" as const));
		const stateAt = (step: Step, mount: boolean, inCheckout: boolean) =>
			Effect.gen(function* () {
				if (states.has(step.id)) return states.get(step.id);
				const there = yield* fs.lstat(path.join(step.at, GOVERNING_FILE)).pipe(
					Effect.as(true),
					Effect.catch((error) =>
						Effect.succeed(error.reason._tag !== "NotFound" && error.reason._tag !== "BadResource"),
					),
				);
				const state = there ? { ceiling: yield* says(step, mount, inCheckout) } : undefined;
				states.set(step.id, state);
				return state;
			});

		/** Whether what lies at `top`, below no repository of its own, is in another repository than the project. */
		const elsewhere = (top: string) =>
			Effect.gen(function* () {
				const [here, there] = [yield* repositoryAbove(top), yield* repositoryAbove(scope.project)];
				if (here === undefined || there === undefined) return here !== there;
				return (yield* diskIdentity(here)) !== (yield* diskIdentity(there));
			}).pipe(Effect.orElseSucceed(() => true));

		const above = (
			from: string,
			options: { readonly skipFirst?: boolean } = {},
		): Effect.Effect<CeilingHeld | undefined, never, FileSystem.FileSystem | Path.Path> =>
			Effect.gen(function* () {
				const way: Array<Step> = [];
				let top = from;
				for (; ; top = path.dirname(top)) {
					const step = yield* stepAt(top);
					if (around.has(step.id)) break;
					way.push(step);
					if (path.dirname(top) === top) break;
				}
				// The outermost checkout on the way: everything from there down is in it.
				const checkout = way.findLastIndex(({ id }) => checkoutIds.has(id));
				const own = way.findIndex(({ gitRoot }, index) => gitRoot && index >= checkout);
				const last = own === -1 ? way.length - 1 : own;
				let nearer = options.skipFirst === true;
				for (const [index, step] of way.slice(0, last + 1).entries()) {
					if (index === 0 && options.skipFirst === true) continue;
					const mount = mountIds.has(step.id);
					const inCheckout = index <= checkout;
					const state = yield* stateAt(step, mount, inCheckout);
					if (state === undefined) continue;
					const { ceiling } = state;
					const counts = ceiling === "declared" || (ceiling === "unread" && !nearer);
					nearer = true;
					if (ceiling === undefined || !counts) continue;
					if (mount || inCheckout || own !== -1 || (yield* elsewhere(top))) return { root: step.at, ceiling };
				}
				return undefined;
			});

		return {
			/** The nearest config around `from`, a real path, that holds it; with `skipFirst`, `from`'s own config is answered for already. */
			above,
			/** The same for a path that need not exist: from the nearest directory at or above it that does. */
			over: (target: string) => Effect.flatMap(nearestReal(target), (from) => above(from)),
			/** Whether the real directory `at` lies in a declared checkout or in another repository than the project's. */
			elsewhereAt: (at: string) =>
				Effect.gen(function* () {
					let top = at;
					for (; ; top = path.dirname(top)) {
						const step = yield* stepAt(top);
						if (around.has(step.id)) break;
						if (step.gitRoot || checkoutIds.has(step.id)) return true;
						if (path.dirname(top) === top) break;
					}
					return yield* elsewhere(top);
				}),
			/** Answers for the config of the real directory `real`, which the caller has read. */
			remember: (real: string, answer: ConfigRead) =>
				Effect.map(diskIdentity(real), (id) => {
					answers.set(id, answer);
				}),
		};
	});

/**
 * What {@link ceilingWalk} answers with.
 *
 * @internal
 */
export type CeilingWalk = Effect.Success<ReturnType<typeof ceilingWalk>>;
