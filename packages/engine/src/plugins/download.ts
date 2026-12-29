import { AtomicDirectory, AtomicFile } from "@effected/files";
import type { RegistryReadError, TarballError } from "@effected/npm";
import { IntegrityHash, NpmConfig, NpmRegistry, PackageTarball } from "@effected/npm";
import { NpmHttpClient } from "@effected/npm/node";
import { Context, Duration, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";
import { HttpClient } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import { untrustedLine } from "../render/plainLine.js";
import { CheckoutLockProcess } from "../submit/lock.js";
import { DownloadLimits, NO_PACKAGE_DIRECTORY, boundedClients, hostOf, tarSpawner } from "./boundedDownload.js";
import type { PluginInstallRow } from "./install.js";
import { LoadStop, MAX_MODULE_BYTES, readText } from "./moduleFile.js";
import { BY_MANAGER, packageEntry, readPackage } from "./packages.js";
import type { CacheTarget } from "./pluginCache.js";
import { PluginRecord, RECORD_FILE, findCached, registryUrl } from "./pluginCache.js";

// How one package gets into the plugin cache. Only `install.ts` loads this module, by a dynamic import: npm's settings and
// its HTTP client are for `okfit plugins install` alone.
//
// Every failure is put in words here and none of the kit's messages is passed on: they name files of the user's home.

/** The longest one package may take, all of it: the questions, the download and the unpacking. */
const TIME_LIMIT = Duration.seconds(60);

/** How old the lock of an install that was killed is before the next one takes it, when nobody can say that it was. */
const LOCK_STALE = Duration.seconds(30);

/** The hashes that are proof of anything today; the registry's `sha1` is not. */
const STRONG: ReadonlyArray<string> = ["sha256", "sha384", "sha512"];

/** How many of the packages a plugin needs its refusal names. */
const NAMED_NEEDS = 5;

/** The kit's spans end with its errors, which name files of the user's home: none is made here. */
const untraced = Effect.withTracerEnabled(false);

const stop = (message: string) => new LoadStop({ message });

/** What a host said when it did not give what was asked, by its HTTP status. */
const statusText = (host: string, status: number | undefined): string =>
	status === 401 || status === 403
		? `${host} refused the request (HTTP ${status}): log in to it with npm, whose user settings okfit reads`
		: status === undefined
			? `${host} could not be reached, or its answer broke off`
			: `${host} answered with HTTP ${status}`;

const registryText = (host: string, { kind, status }: RegistryReadError): string =>
	kind === "status" || kind === "transport"
		? statusText(host, status)
		: kind === "decode"
			? `${host} answered with something that describes no package`
			: `the credential npm's settings give for ${host} is for publishing only`;

const tarballText = (host: string, { reason, status }: TarballError): string => {
	switch (reason) {
		case "http":
			return statusText(host, status);
		case "notFound":
			return `${host} has no archive of this version (HTTP 404)`;
		case "integrityMismatch":
			return `what ${host} sent does not have the hash the registry gives, so it was thrown away`;
		case "extractFailed":
			return "the archive could not be unpacked, which needs the program `tar`";
	}
};

/** The names a table of a `package.json` holds. */
const namesIn = (table: unknown): ReadonlyArray<string> =>
	typeof table === "object" && table !== null ? Object.keys(table) : [];

/** The packages a plugin needs beside it, which okfit does not install: a peer it can do without is none. */
const needsOf = (manifest: Readonly<Record<string, unknown>>): ReadonlyArray<string> => {
	const meta = manifest.peerDependenciesMeta;
	const optional = (name: string): boolean => {
		const entry: unknown =
			typeof meta === "object" && meta !== null && Object.hasOwn(meta, name) ? Reflect.get(meta, name) : undefined;
		return typeof entry === "object" && entry !== null && "optional" in entry && entry.optional === true;
	};
	return [
		...namesIn(manifest.dependencies),
		...namesIn(manifest.optionalDependencies),
		...namesIn(manifest.peerDependencies).filter((name) => !optional(name)),
	];
};

/** That the unpacked package is the one asked for, needs no other and has a module to import. Nothing of it is run. */
const judge = (base: string, { package: name, version }: CacheTarget) =>
	Effect.gen(function* () {
		const found = yield* readPackage(base, name);
		if (found.manifest.name !== name) return yield* stop("the package in the archive gives no name");
		if (found.version !== version) {
			const is = found.version === undefined ? "gives no version" : `is version ${found.version}`;
			return yield* stop(`the package in the archive ${is}`);
		}
		const needs = needsOf(found.manifest);
		if (needs.length > 0) {
			const named = needs.slice(0, NAMED_NEEDS).join(", ");
			const more = needs.length > NAMED_NEEDS ? ` and ${needs.length - NAMED_NEEDS} more` : "";
			return yield* stop(`the package needs others, which okfit does not install (${named}${more}): ${BY_MANAGER}`);
		}
		yield* readText(base, yield* packageEntry(found, true), MAX_MODULE_BYTES, "the package's entry");
	});

/** The real path of the directory an archive was unpacked to. One that is a link could be any directory of the user's. */
const unpackedAt = (dir: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const entry = yield* Effect.option(fs.lstat(dir));
		if (Option.isNone(entry)) return yield* stop(NO_PACKAGE_DIRECTORY);
		if (entry.value.type !== "Directory") return yield* stop("the archive's `package` is no directory");
		return yield* fs.realPath(dir);
	});

/** Every file of the unpacked package. One that is a link refuses the package: it could lead out of it. */
const filesOf = (base: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const max = (yield* DownloadLimits).files;
		const files: Array<readonly [string, Uint8Array]> = [];
		let total = 0;
		for (const name of yield* fs.readDirectory(base, { recursive: true })) {
			const { type, size } = yield* fs.lstat(path.join(base, name));
			if (type === "Directory" || name === RECORD_FILE) continue;
			if (type !== "File")
				return yield* stop("the archive holds a link or a special file, which okfit does not unpack");
			total += Number(size);
			if (total > max) return yield* stop(`the package is larger than ${max} bytes`);
			files.push([name, yield* fs.readFile(path.join(base, name))]);
		}
		return files;
	});

/** What became of one package. */
type Outcome = Pick<PluginInstallRow, "state" | "reason">;

const PRESENT: Outcome = { state: "present" };

const failed = ({ message }: LoadStop): Outcome => ({ state: "failed", reason: untrustedLine(message) });

/** What {@link downloader} works with. */
interface DownloaderOptions {
	readonly cache: string;
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly force: boolean;
	readonly globalPrefix: string | undefined;
}

/** npm's settings without a project's: the user's npmrc, the global one and `npm_config_*`. */
const settings = ({ cache, env, globalPrefix }: DownloaderOptions) =>
	Effect.gen(function* () {
		// The kit always reads the `.npmrc` of a project directory and has no way to say there is none, so it is given one that
		// is never made. A cloned file could send the user's token to any host, by `${VAR}` or by a registry of its own.
		const nowhere = (yield* Path.Path).join(cache, ".no-project");
		return yield* NpmConfig.load({
			cwd: nowhere,
			projectDir: nowhere,
			env,
			...(globalPrefix === undefined ? {} : { globalPrefix }),
		});
	}).pipe(
		Effect.mapError(({ reason, variable }) =>
			stop(
				reason === "missing-env"
					? `npm's settings take a credential from the environment variable ${variable}, which is not set`
					: "a file of npm's settings could not be read",
			),
		),
	);

/** Puts `files` and the record that makes them count into `dir`, beside any other install that does the same. */
const commit = (
	{ cache, force }: DownloaderOptions,
	target: CacheTarget,
	files: ReadonlyArray<readonly [string, Uint8Array]>,
	from: { readonly registry: string; readonly integrity: string },
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const record = yield* Schema.encodeEffect(PluginRecord)({
			package: target.package,
			version: target.version,
			...from,
			files: Object.fromEntries(files.map(([name, bytes]) => [name, bytes.byteLength])),
		});
		if (record.length > (yield* DownloadLimits).record) return yield* stop("the package holds too many files");
		const parent = path.dirname(target.dir);
		yield* fs.makeDirectory(parent, { recursive: true });
		const write = Effect.gen(function* () {
			const cached = force ? undefined : yield* findCached(cache, target);
			if (cached !== undefined && (target.registry !== undefined || cached.registry === from.registry)) return;
			yield* AtomicDirectory.write(target.dir, [...files, [RECORD_FILE, record]]).pipe(
				// The new copy is in place; the old one that is left is removed by the next write.
				Effect.catchIf(
					({ operation }) => operation === "cleanup",
					() => Effect.void,
				),
			);
		});
		const { pid, isRunning } = yield* CheckoutLockProcess;
		yield* AtomicFile.withLock(path.join(parent, `.${target.version}.lock`), write, {
			owner: { pid, isAlive: isRunning },
			staleAfter: LOCK_STALE,
			refreshEvery: Duration.divideUnsafe(LOCK_STALE, 3),
			timeout: TIME_LIMIT,
		});
	}).pipe(
		Effect.mapError((error) =>
			error instanceof LoadStop ? error : stop("okfit's cache directory could not be written"),
		),
	);

/**
 * Reads npm's settings and answers what puts one package into `dir` of the cache, which answers what became of it. Total:
 * settings that cannot be read are the reason of each package that has no copy. The scope holds the HTTP client.
 *
 * @internal
 */
export const downloader = (options: DownloaderOptions) =>
	Effect.gen(function* () {
		const config = yield* settings(options);
		const transport = yield* Layer.build(NpmHttpClient.layer(config, { env: options.env })).pipe(
			Effect.mapError(({ setting }) =>
				stop(`npm's setting \`${setting}\` cannot be used, or the file it names cannot be read`),
			),
		);
		const spawner = yield* tarSpawner(options.env);
		const download = (target: CacheTarget, registry: string) =>
			Effect.gen(function* () {
				const { package: name, version } = target;
				if (registry === "") {
					return yield* stop(
						"the registry npm's settings give for it is no http or https URL: write the whole of it, as in https://npm.example.com/",
					);
				}
				const clients = yield* boundedClients(Context.get(transport, HttpClient.HttpClient));
				const services = yield* Layer.build(
					Layer.merge(
						Layer.provide(NpmRegistry.layer, Layer.succeed(HttpClient.HttpClient, clients.metadata)),
						Layer.provide(PackageTarball.layer, [
							Layer.succeed(HttpClient.HttpClient, clients.archive),
							Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
						]),
					),
				);
				const host = hostOf(registry);
				const credential = config.credentialFor(`${registry}/${encodeURIComponent(name)}`);
				const found = yield* Context.get(services, NpmRegistry)
					.version(name, version, {
						registry,
						...(Option.isSome(credential) ? { credential: credential.value } : {}),
					})
					.pipe(Effect.mapError((error) => clients.refusal() ?? stop(registryText(host, error))));
				if (Option.isNone(found)) {
					return yield* stop(
						`${host} has no version ${version} of it (HTTP 404), or shows it only to a user who is logged in`,
					);
				}
				const { integrity, tarball = "" } = found.value;
				// The kit unpacks what it cannot verify, and says so in a log only.
				if (
					integrity === undefined ||
					!IntegrityHash.isSri(integrity) ||
					!Option.exists(IntegrityHash.algorithmOf(integrity), (algorithm) => STRONG.includes(algorithm))
				) {
					return yield* stop(
						`${host} gives no hash (sha256 or stronger) to check the package by, so it was not downloaded`,
					);
				}
				const unpacked = yield* Context.get(services, PackageTarball)
					.extract(found.value, { credentials: config })
					.pipe(Effect.mapError((error) => clients.refusal() ?? stop(tarballText(hostOf(tarball), error))));
				const base = yield* unpackedAt(unpacked);
				const files = yield* filesOf(base);
				yield* judge(base, target);
				yield* commit(options, target, files, { registry, integrity });
			}).pipe(
				Effect.scoped,
				Effect.mapError((error) =>
					error instanceof LoadStop ? error : stop("the archive does not hold a package that can be read"),
				),
				Effect.timeoutOrElse({
					duration: TIME_LIMIT,
					orElse: () => Effect.fail(stop(`it took longer than ${Duration.toSeconds(TIME_LIMIT)} seconds`)),
				}),
				Effect.catchDefect(() => Effect.fail(stop("okfit could not download it"))),
				Effect.match({ onFailure: failed, onSuccess: () => ({ state: "installed" }) as const }),
				untraced,
			);
		return (target: CacheTarget): Effect.Effect<Outcome, never, Effect.Services<ReturnType<typeof download>>> => {
			const registry = registryUrl(target.registry ?? config.registryFor(target.package));
			const same = target.kept !== undefined && (registry === "" || registry === target.kept);
			return same ? Effect.succeed(PRESENT) : download(target, registry);
		};
	}).pipe(
		// Nothing can be said of the registry then, so a copy that is there stays as it is.
		Effect.catch((error) =>
			Effect.succeed(
				(target: CacheTarget): Effect.Effect<Outcome> =>
					Effect.succeed(target.kept === undefined ? failed(error) : PRESENT),
			),
		),
		untraced,
	);
