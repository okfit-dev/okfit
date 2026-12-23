import type { Access } from "@okfit/core";
import { OkfitConfig } from "@okfit/core";
import { Effect, FileSystem, Option, Path } from "effect";
import { PROJECT_CONFIG_NAMES } from "../init/scaffold.js";
import { withinRoot } from "../validate/repository.js";
import { readLocalConfigFile } from "./resolve.js";
import { placePaths, readConfigFile } from "./set.js";

/**
 * A checkout a project mounts read-only.
 *
 * @public
 */
export interface ReadOnlyCheckout {
	readonly name: string;
	/** Absolute path of its directory, as declared. */
	readonly path: string;
	/** Absolute path of the config file that decides its access: the one to change. */
	readonly config: string;
}

/**
 * A declared checkout that holds a project root, and the config file that declares it.
 *
 * @public
 */
export interface EnclosingCheckout {
	/** The checkout's name in that config. */
	readonly checkout: string;
	/** Absolute path of the config file that declares it. */
	readonly config: string;
	/** Absolute path of the checkout's directory, as declared. */
	readonly path: string;
	/** What the project around it may do there: `read` when this checkout, or one around it, is mounted read-only. */
	readonly access: Access;
	/**
	 * The checkout that makes `access` `read`: the outermost read-only one that holds the project root, which can be another
	 * than `checkout`. Absent when `access` is `read-write`.
	 */
	readonly readOnlyBy?: ReadOnlyCheckout;
	/** Every checkout that project mounts read-only, in declaration order, whether or not it holds the project root. */
	readonly readOnly: ReadonlyArray<ReadOnlyCheckout>;
	/**
	 * Whether a directory above the project root and inside the checkout holds a project config: the checkout, or a part
	 * of it, is then a configured project of its own. A config at the project root itself is the caller's to know.
	 */
	readonly ownConfig: boolean;
	/** Every config file read for the answer: the project config, then its local file when there is one. */
	readonly sources: ReadonlyArray<string>;
}

/** Every directory strictly above `start`, nearest first. */
const above = (start: string, path: Path.Path): ReadonlyArray<string> => {
	const out: Array<string> = [];
	for (let at = start, parent = path.dirname(at); parent !== at; at = parent, parent = path.dirname(at)) {
		out.push(parent);
	}
	return out;
};

/** The project config file in `directory`, the first of `PROJECT_CONFIG_NAMES` that exists. */
const configIn = (directory: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		return yield* Effect.findFirst(
			PROJECT_CONFIG_NAMES.map((name) => path.join(directory, name)),
			(candidate) => fs.exists(candidate),
		);
	});

/** The innermost checkout holding `realRoot` that the project config in `directory` declares, if there is one. */
const declaredIn = (directory: string, realRoot: string, noLocal: boolean) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const file = yield* configIn(directory);
		if (Option.isNone(file)) return Option.none<EnclosingCheckout>();
		const read = yield* readConfigFile(file.value);
		if (!read.ok) return Option.none<EnclosingCheckout>();
		const project = read.config;
		const local = noLocal ? Option.none() : yield* readLocalConfigFile(file.value);
		const declared = Option.match(local, {
			onNone: () => project,
			onSome: (found) => OkfitConfig.merge(project, found.value),
		});
		if (Object.keys(declared.checkouts ?? {}).length === 0) return Option.none<EnclosingCheckout>();
		const [placed] = yield* placePaths({ projectRoot: directory, declared, paths: [realRoot] });
		const checkout = placed?.within.at(-1);
		if (placed === undefined || Option.isSome(placed.leaves) || checkout === undefined) {
			return Option.none<EnclosingCheckout>();
		}
		const own = (config: OkfitConfig | undefined, name: string) =>
			config?.checkouts !== undefined && Object.hasOwn(config.checkouts, name) ? config.checkouts[name] : undefined;
		const overlay = Option.getOrUndefined(local);
		const declares = (name: string) =>
			overlay !== undefined && own(project, name) === undefined ? overlay.path : file.value;
		const pathOf = (name: string) => path.resolve(directory, own(declared, name)?.path ?? ".");
		const readOnly = Object.keys(declared.checkouts ?? {})
			.filter((name) => (own(declared, name)?.access ?? "read") === "read")
			.map((name) => ({
				name,
				path: pathOf(name),
				config: overlay !== undefined && own(overlay.value, name)?.access !== undefined ? overlay.path : declares(name),
			}));
		const readOnlyBy = readOnly.find(({ name }) => name === placed.readOnlyBy[0]);
		return Option.some<EnclosingCheckout>({
			checkout,
			config: declares(checkout),
			path: pathOf(checkout),
			access: placed.readOnlyBy.length > 0 ? "read" : "read-write",
			...(readOnlyBy === undefined ? {} : { readOnlyBy }),
			readOnly,
			ownConfig: false,
			sources: [file.value, ...(Option.isSome(local) ? [local.value.path] : [])],
		});
	});

/**
 * Finds the declared checkout around a project root: a config above it whose `[checkouts]` entry holds it. A command run
 * there acts on the checkout's own config, not on the project that mounts it.
 *
 * @remarks
 * Looks in every directory strictly above the project root, nearest first, along the path as given and then along its
 * real path, each directory once. In a directory it takes the first of `PROJECT_CONFIG_NAMES` that exists, with its local
 * file merged over it unless `noLocal`, and asks {@link placePaths} which of the checkouts declared there hold the real
 * project root. The answer is the innermost of them; `config` is the local file when only that file declares it.
 *
 * A config that declares no such checkout does not end the walk: a checkout's own root config (`[bundle_set]`) lies
 * between a bundle and the project that mounts it.
 *
 * Nothing above the project root can fail the command: a config that cannot be read, does not parse (or whose local file
 * does not), or describes an impossible set is passed over, so the effect never fails.
 *
 * @public
 */
export const enclosingCheckout = (input: {
	readonly projectRoot: string;
	readonly noLocal?: boolean;
}): Effect.Effect<Option.Option<EnclosingCheckout>, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const root = path.resolve(input.projectRoot);
		const realRoot = yield* Effect.orElseSucceed(fs.realPath(root), () => root);
		const passed: Array<string> = [];
		for (const directory of new Set([...above(root, path), ...above(realRoot, path)])) {
			const found = Option.flatten(yield* Effect.option(declaredIn(directory, realRoot, input.noLocal === true)));
			if (Option.isSome(found)) {
				const real = yield* Effect.orElseSucceed(fs.realPath(found.value.path), () => found.value.path);
				const inside = passed.filter((at) => withinRoot(found.value.path, at, path) || withinRoot(real, at, path));
				const configured = yield* Effect.findFirst(inside, (at) =>
					configIn(at).pipe(
						Effect.map(Option.isSome),
						Effect.orElseSucceed(() => false),
					),
				);
				return Option.some({ ...found.value, ownConfig: Option.isSome(configured) });
			}
			passed.push(directory);
		}
		return Option.none();
	});
