import { Effect, FileSystem, Layer, Option } from "effect";
import { ProcessOwner, processOwnerOf } from "../../src/config/owner.js";

/**
 * Runs `effect` over a file system that reports every path `foreign` accepts as owned by another user: its `stat` and its
 * `lstat` answer the real owner plus one. A test cannot `chown`, so ownership is injected where the engine asks for it
 * (`stat` follows a link and `lstat` does not, and the engine uses each where it matters); nothing else about the file
 * system changes, so a real symlink in a test directory is still a symlink to `lstat`. `foreign` sees the path as the
 * engine passes it (a real path for anything it resolved).
 */
export const ownedByAnother =
	(foreign: (path: string) => boolean) =>
	<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R | FileSystem.FileSystem> =>
		Effect.updateService(effect, FileSystem.FileSystem, (fs) => {
			const another = (path: string, info: FileSystem.File.Info): FileSystem.File.Info =>
				foreign(path) ? { ...info, uid: Option.map(info.uid, (uid) => uid + 1) } : info;
			return {
				...fs,
				stat: (path: string) => Effect.map(fs.stat(path), (info) => another(path, info)),
				lstat: (path: string) => Effect.map(fs.lstat(path), (info) => another(path, info)),
			};
		});

/** A path that is the entry `name` inside any directory. */
export const entryNamed = (name: string) => (path: string) => path.endsWith(`/${name}`);

/** The user id the tests run as: the owner every file a test writes has, so a scope that names it trusts them. */
export const testOwner: number | undefined = process.getuid?.();

/**
 * The process owner a front end provides, built the way `main.ts` builds it: the real user id, or the explicit working
 * directory fallback on a platform with none. An engine consumer that provides nothing holds all profile code, so every test
 * layer that resolves a project carries this one.
 */
export const testProcessOwner: Layer.Layer<never> = Layer.succeed(ProcessOwner, processOwnerOf(testOwner));
