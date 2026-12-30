import { ErrorText } from "@effected/kit";
import type { OkfitConfig } from "@okfit/core";
import type { PlatformError } from "effect";
import { Effect, FileSystem, Option, Path } from "effect";
import { PROJECT_CONFIG_NAMES } from "../init/scaffold.js";
import { withinRoot } from "../validate/repository.js";
import type { BoundaryAnchor, KnownCheckout } from "./boundary.js";
import { resolveBoundary } from "./boundary.js";
import type { ConfigRead, ConfigReader } from "./readConfigFile.js";
import { GOVERNING_FILE, readRegular } from "./readConfigFile.js";

/** The directory a `[bundle]` table with no `path` means. */
const DEFAULT_BUNDLE_PATH = "okf";

/** The names a repository's own project config goes by, as a sentence lists them. */
export const PROJECT_CONFIG_LIST = `${PROJECT_CONFIG_NAMES.slice(0, -1).join(", ")} and ${PROJECT_CONFIG_NAMES.at(-1)}`;

/**
 * The project config of a checked-out repository: the file at home there, and what it decoded to.
 *
 * @internal
 */
export interface RepositoryConfig {
	readonly file: string;
	/** `file` below the repository's directory, as {@link PROJECT_CONFIG_NAMES} spells it. */
	readonly name: string;
	readonly config: OkfitConfig;
}

/**
 * What looking for a repository's project config came to. A `Problem` is a config that is there and cannot be used, so
 * nobody can say which bundle the repository holds: `message` is the sentence about it.
 *
 * @internal
 */
export type RepositoryConfigAnswer =
	| { readonly _tag: "None" }
	| { readonly _tag: "Found"; readonly found: RepositoryConfig }
	| { readonly _tag: "Problem"; readonly file: string; readonly message: string };

/**
 * The project config of the repository a declared checkout holds: the first of {@link PROJECT_CONFIG_NAMES} that is there,
 * as okfit finds it when it runs in that repository.
 *
 * @remarks
 * The repository is another's content, so each file is placed by the boundary rule before it is read, and one that leads
 * out of the checkout is a `Problem`, never passed over for the next name. Its `okfit.local.toml` is not looked at.
 * `root` is the answer for its root `okfit.toml`, which the caller has read already.
 *
 * @internal
 */
export const repositoryConfig = (input: {
	readonly checkout: string;
	readonly dir: string;
	readonly real: string;
	readonly root: ConfigRead | undefined;
	readonly anchors: ReadonlyArray<BoundaryAnchor>;
	readonly checkouts: ReadonlyArray<KnownCheckout>;
	readonly read: ConfigReader;
}): Effect.Effect<RepositoryConfigAnswer, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const { checkout, dir, real, anchors, checkouts } = input;
		const unresolved = `the bundles of checkout "${checkout}" were not resolved`;
		for (const name of PROJECT_CONFIG_NAMES) {
			const file = path.join(dir, name);
			const problem = (message: string): RepositoryConfigAnswer => ({ _tag: "Problem", file, message });
			const placed = yield* resolveBoundary({ target: file, anchors, checkouts });
			if (placed._tag === "absent") continue;
			if (placed._tag === "leaves" || !withinRoot(real, placed.real, path)) {
				const link = placed._tag === "leaves" ? placed.link : file;
				return problem(
					placed._tag === "leaves" && placed.reason === "unreadable"
						? `checkout "${checkout}": its ${name} cannot be read (${link}), so ${unresolved}`
						: `checkout "${checkout}": its ${name} is a link that leaves the checkout (${link}), so it was not read; ${unresolved}`,
				);
			}
			const answer =
				name === GOVERNING_FILE && input.root !== undefined
					? Option.some(input.root)
					: yield* Effect.result(readRegular(fs, input.read, file)).pipe(
							Effect.map((read) => (read._tag === "Success" ? read.success : ErrorText.describe(read.failure))),
						);
			if (typeof answer === "string") {
				return problem(`checkout "${checkout}": ${file} could not be read (${answer}), so ${unresolved}`);
			}
			if (Option.isNone(answer)) continue;
			if (!answer.value.ok) return problem(`${answer.value.message}; ${unresolved}`);
			return { _tag: "Found", found: { file, name, config: answer.value.config } };
		}
		return { _tag: "None" };
	});

/**
 * The file that says which bundles the knowledge repository at `dir` holds and how it takes changes: its root
 * `okfit.toml`, or, when it has none, its project config under another of {@link PROJECT_CONFIG_NAMES}.
 *
 * @remarks
 * A config under another name counts only with a `[bundle_set]` and a `[contribute]` table and no `[bundle]`: a code
 * repository may keep a set there for itself, and its bundles are nobody else's to write. For everything else, a config
 * that cannot be read included, the answer is the root `okfit.toml`, there or not.
 *
 * @internal
 */
export const knowledgeConfigFile = (
	input: Omit<Parameters<typeof repositoryConfig>[0], "root">,
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const root = path.join(input.dir, GOVERNING_FILE);
		return yield* Effect.gen(function* () {
			const { anchors, checkouts } = input;
			const placed = yield* resolveBoundary({ target: root, anchors, checkouts });
			if (placed._tag !== "absent") return root;
			const answer = yield* repositoryConfig({ ...input, root: undefined });
			if (answer._tag !== "Found") return root;
			const { bundle, bundle_set, contribute } = answer.found.config;
			return bundle === undefined && bundle_set !== undefined && contribute !== undefined ? answer.found.file : root;
		}).pipe(Effect.orElseSucceed(() => root));
	});

/**
 * The bundle a repository's `[bundle]` table names, before anything of it is read.
 *
 * @internal
 */
export interface RepositoryBundle {
	/** `[bundle] name`; the checkout's name stands in when the config gives none. */
	readonly name: string | undefined;
	/** Its directory; absent when the config puts it outside the repository. */
	readonly root: string;
	/** The config says a directory outside the repository, so nothing of it may be read. */
	readonly outside?: string;
	/** The `okfit.toml` at the bundle's own root governs it, not the repository's config. */
	readonly ownConfig: boolean;
	/** The repository's config is the `okfit.toml` at the bundle's root: a knowledge repository of one bundle, not a code repository. */
	readonly standalone: boolean;
}

/**
 * The bundle `found` gives the repository at `dir` at home: the one its `[bundle]` table names, or with no such table and
 * no set declared the default directory, when that is there (`describesOwnBundle` is the same rule). `undefined` for none.
 *
 * @internal
 */
export const repositoryBundle = (input: {
	readonly found: RepositoryConfig;
	readonly dir: string;
	readonly anchors: ReadonlyArray<BoundaryAnchor>;
	readonly checkouts: ReadonlyArray<KnownCheckout>;
}): Effect.Effect<RepositoryBundle | undefined, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const { found, dir } = input;
		const { config } = found;
		const declaresSet =
			config.bundles !== undefined || config.checkouts !== undefined || config.bundle_set !== undefined;
		if (config.bundle === undefined && declaresSet) return undefined;
		const bundle = config.bundle ?? {};
		const written = bundle.path ?? DEFAULT_BUNDLE_PATH;
		const root = path.resolve(dir, written);
		if (!withinRoot(dir, root, path))
			return { name: bundle.name, root, outside: written, ownConfig: false, standalone: false };
		if (config.bundle === undefined) {
			const there = yield* resolveBoundary({ target: root, anchors: input.anchors, checkouts: input.checkouts });
			if (there._tag === "absent") return undefined;
		}
		const file = path.join(root, GOVERNING_FILE);
		if (file === found.file) return { name: bundle.name, root, ownConfig: false, standalone: true };
		const placed = yield* resolveBoundary({ target: file, anchors: input.anchors, checkouts: input.checkouts });
		return { name: bundle.name, root, ownConfig: placed._tag !== "absent", standalone: false };
	});
