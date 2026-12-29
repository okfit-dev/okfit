import { PackageExports, PackageJsonFormat } from "@effected/package-json";
import { Walker } from "@effected/walker";
import { Effect, FileSystem, Path, Result } from "effect";
import { LoadStop, MAX_MODULE_BYTES, confined, outsideWords, readText, resolveModule } from "./moduleFile.js";
import { GLOBAL_VIRTUAL_STORE_HINT, inGlobalVirtualStore } from "./pnpmStore.js";

/**
 * The real path of the installed package `name`: the nearest `node_modules/<name>` from the project root up to, never past,
 * `confineRoot`, which it may not leave through a link either. `undefined` when none of them holds one.
 *
 * @internal
 */
export const findPackage = (name: string, scope: { readonly projectRoot: string; readonly confineRoot: string }) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const dirs = yield* Walker.ascend(scope.projectRoot, { stopAt: scope.confineRoot });
		for (const [index, dir] of dirs.entries()) {
			const candidate = path.join(dir, "node_modules", name);
			if (!(yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false)))) continue;
			return yield* confined(scope.confineRoot, candidate, "the package").pipe(
				Effect.catch((stop) =>
					Effect.flatMap(inGlobalVirtualStore(candidate, dirs.slice(index), scope.confineRoot), (global) =>
						Effect.fail(
							global ? new LoadStop({ message: `${outsideWords("the package")}${GLOBAL_VIRTUAL_STORE_HINT}` }) : stop,
						),
					),
				),
			);
		}
		return undefined;
	});

/** What to do about a package okfit does not get, or cannot. @internal */
export const BY_MANAGER = "add it to the project with the project's package manager";

/** A package's `package.json`, whose version the package need not give. @internal */
export interface ReadPackage {
	/** The package's own directory, by real path. */
	readonly base: string;
	/** The `package.json`, by real path. */
	readonly file: string;
	readonly manifest: Readonly<Record<string, unknown>>;
	readonly version: string | undefined;
}

/** The `package.json` of the package at `base`, which must not say it is another than `name`. @internal */
export const readPackage = (base: string, name: string) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const what = "its package.json";
		const file = yield* confined(base, path.join(base, "package.json"), what, "the package");
		const parsed = PackageJsonFormat.parseObjectResult(yield* readText(base, file, MAX_MODULE_BYTES, what));
		if (Result.isFailure(parsed)) return yield* new LoadStop({ message: `${what} is not a JSON object` });
		const manifest = parsed.success;
		// A version is a version of the package the config names, so one installed under that name must be it.
		if (typeof manifest.name === "string" && manifest.name !== name) {
			return yield* new LoadStop({ message: `the package installed under that name is "${manifest.name}"` });
		}
		const version = typeof manifest.version === "string" ? manifest.version : undefined;
		return { base, file, manifest, version } satisfies ReadPackage;
	});

/**
 * The real path of the module Node would import from a package, which may not leave it through a link. `downloaded` says the
 * package is one okfit unpacked: Node would run TypeScript there, but not from `node_modules`, and a plugin must not depend on
 * how it was installed.
 *
 * @internal
 */
export const packageEntry = ({ base, manifest }: ReadPackage, downloaded: boolean) =>
	Effect.gen(function* () {
		// Node's own algorithm, with the conditions of an `import` in Node: `node`, `import` and `default`.
		const entry = PackageExports.resolveResult(manifest, ".");
		if (Result.isFailure(entry)) {
			return yield* new LoadStop({
				message: `the package gives no entry that can be imported: ${entry.failure.message}`,
			});
		}
		const real = yield* resolveModule(entry.success.path, base, base, {
			what: "the package's entry",
			relative: "the package's entry is no file of the package",
			place: "the package",
		});
		if (downloaded && real.endsWith("ts")) {
			return yield* new LoadStop({
				message: "the package's entry is TypeScript: a published plugin must ship JavaScript",
			});
		}
		return real;
	});
