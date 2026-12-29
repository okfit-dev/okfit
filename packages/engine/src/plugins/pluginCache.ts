import { AppDirs } from "@effected/xdg";
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import type { Digest } from "effect/crypto";
import { diskIdentity } from "../config/identity.js";
import { withoutTrailingSlashes } from "../trailingSlashes.js";
import { MAX_MODULE_BYTES, SWAP, confined, digestOf, readText } from "./moduleFile.js";
import { readPackage } from "./packages.js";

/**
 * One package as a config declares it, for the plugin cache: with no `registry`, the one npm's own settings give.
 *
 * @internal
 */
export interface CachedPackage {
	readonly package: string;
	readonly version: string;
	readonly registry?: string | undefined;
}

/** A package that is to be in the cache, and its directory there. @internal */
export interface CacheTarget extends CachedPackage {
	readonly dir: string;
	/** The complete copy that is there already, which stays in use when no new one is had. */
	readonly copy?: CachedCopy | undefined;
}

/** A complete copy in the cache: its real path, and the registry it was downloaded from. @internal */
export interface CachedCopy {
	readonly base: string;
	readonly registry: string;
}

/** The lock of an install that puts a copy into `dir`, beside it. @internal */
export const copyLock = (path: Path.Path, dir: string): string =>
	path.join(path.dirname(dir), `.${path.basename(dir)}.lock`);

/** The file that says a cached copy is complete, in the package's own directory. @internal */
export const RECORD_FILE = ".okfit-plugin.json";

/**
 * What {@link RECORD_FILE} holds. `files` is every other file of the copy with its size in bytes: a cache is a place other
 * programs delete from, so a copy with a file gone or cut short counts as none and is downloaded again.
 *
 * @internal
 */
export const PluginRecord = Schema.fromJsonString(
	Schema.Struct({
		package: Schema.String,
		version: Schema.String,
		registry: Schema.String,
		integrity: Schema.String,
		files: Schema.Record(Schema.String, Schema.Int),
	}),
);

/** How many files of a copy are asked for at once. */
const STATS_AT_ONCE = 16;

/** The one directory every downloaded plugin of this user is in. @internal */
export const pluginCacheRoot: Effect.Effect<string, never, AppDirs | Path.Path> = Effect.gen(function* () {
	return (yield* Path.Path).join((yield* AppDirs).dirs.cache, "plugins");
});

/**
 * A registry's URL in one spelling, with no slash at its end, no user part and no query: npm's settings may put a password
 * there. The empty text for what is no http or https URL, such as a host alone.
 *
 * @internal
 */
export const registryUrl = (registry: string): string => {
	const url = URL.parse(registry);
	if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) return "";
	url.hash = "";
	url.search = "";
	url.username = "";
	url.password = "";
	return withoutTrailingSlashes(url.href);
};

/**
 * The directory of a package in the plugin cache, whether or not anything is there: one for each registry, package and
 * version, so that one registry's package never answers for another's.
 *
 * @internal
 */
export const cachedPackageDir = (
	cache: string,
	{ package: name, version, registry }: CachedPackage,
): Effect.Effect<string, never, Path.Path | Digest.Digest> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const key = registry === undefined ? "default" : (yield* digestOf(registryUrl(registry))).slice(0, 16);
		return path.join(cache, key, name, version);
	});

/**
 * The complete copy of a package in the plugin cache, `undefined` when there is none. A copy is complete when
 * its record is there and names it, its `package.json` gives the same name and version, and it has every file the record
 * lists at its size. Total: a cache that cannot be read holds nothing.
 *
 * @internal
 */
export const findCached = (
	cache: string,
	declaration: CachedPackage,
): Effect.Effect<CachedCopy | undefined, never, FileSystem.FileSystem | Path.Path | Digest.Digest> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const base = yield* confined(cache, yield* cachedPackageDir(cache, declaration), "the package", "the cache");
		const text = yield* readText(base, path.join(base, RECORD_FILE), MAX_MODULE_BYTES, "the record");
		const record = yield* Schema.decodeEffect(PluginRecord)(text);
		const { manifest } = yield* readPackage(base, declaration.package);
		if (record.package !== declaration.package || record.version !== declaration.version) return undefined;
		if (manifest.name !== declaration.package || manifest.version !== declaration.version) return undefined;
		const whole = yield* Effect.forEach(
			Object.entries(record.files),
			([file, size]) =>
				Effect.map(fs.stat(path.join(base, file)), (info) => info.type === "File" && Number(info.size) === size),
			{ concurrency: STATS_AT_ONCE },
		);
		return whole.every(Boolean) ? { base, registry: record.registry } : undefined;
	}).pipe(
		Effect.option,
		Effect.map(Option.getOrUndefined),
		// No copy is an answer here, and the span of the read that found none would end with a path of the user's home.
		Effect.withTracerEnabled(false),
	);

/**
 * `attempt`, made again when it `failed` and another okfit replaced the copy at `dir` meanwhile: the old copy is moved away
 * before the new one is moved in, so for a moment there is none, and what was read before is of the old one. It waits only
 * while a replacement can be seen: the old copy moved aside (`AtomicDirectory` names it so), or an install's lock on a copy
 * that is there. So a package that is not installed costs no wait.
 *
 * @internal
 */
export const overSwaps = <A, E, R>(
	dir: string,
	attempt: Effect.Effect<A, E, R>,
	failed: (answer: A) => boolean,
): Effect.Effect<A, E, R | FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const there = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));
		const aside = path.join(path.dirname(dir), `.${path.basename(dir)}.old`);
		for (let left = SWAP.times; ; left -= 1) {
			const before = yield* diskIdentity(dir);
			const answer = yield* attempt;
			if (left === 0 || !failed(answer)) return answer;
			if ((yield* diskIdentity(dir)) !== before) continue;
			if (!(yield* there(aside)) && !((yield* there(copyLock(path, dir))) && (yield* there(dir)))) return answer;
			yield* Effect.sleep(SWAP.pause);
		}
	});
