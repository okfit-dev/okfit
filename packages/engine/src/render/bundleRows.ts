import type { LoadedBundle } from "@okfit/core";
import { Bundle } from "@okfit/core";
import type { FileSystem } from "effect";
import { Effect, Option, Path, Result } from "effect";
import { readOnlyNames } from "../config/access.js";
import { runContextSet } from "../config/contextBundles.js";
import type { BundleEntry, BundleSet } from "../config/set.js";
import type { JsonBundle } from "./json.js";
import type { ContextPlugin } from "./plugins.js";
import { describePlugins } from "./plugins.js";
import { describeBundle } from "./set.js";

/**
 * One bundle of a set as a front end lists it: what `okfit validate --format json` reports of it, whether it is the
 * project's own, and what it says it is for.
 *
 * @remarks
 * `name`, `path`, `purpose`, `description` and `error` are as another repository may have written them: a front end cleans them for
 * where it shows them.
 *
 * @public
 */
export interface BundleRow extends Omit<JsonBundle, "concepts"> {
	readonly own: boolean;
	/** The `purpose` of the checkout the bundle sits in; `null` when it declares none. */
	readonly purpose: string | null;
	/** The `description` of the bundle's root `index.md`; `null` when it is not present or has none. */
	readonly description: string | null;
	/**
	 * Its plugins, as `okfit context` lists them, by name and state alone: why one did not load is that command's to say. Empty
	 * for a bundle that is not present, whose config was read by nothing.
	 */
	readonly plugins: ReadonlyArray<Pick<ContextPlugin, "name" | "state">>;
	/** `null` when the bundle is not present or could not be loaded. */
	readonly concepts: number | null;
	/**
	 * Why a present bundle could not be loaded, as the failure words it: it can name the bundle's files. Absent for every
	 * other bundle, and when {@link BundleRowsOptions.load} answered `None`.
	 */
	readonly error?: string;
	/**
	 * What made the bundle read-only: each checkout by name, `[bundles.<name>]` for the project's own table, and `okfit.toml`
	 * for the bundle's own config (one that says so, or that could not be read). Absent for a read-write bundle.
	 */
	readonly read_only_by?: ReadonlyArray<string>;
	/** The config marks the bundle private: a public file must not name its concepts. Absent when it does not. */
	readonly private?: true;
}

/**
 * Options for {@link bundleRows}.
 *
 * @public
 */
export interface BundleRowsOptions {
	/**
	 * Answers a present bundle's content, `None` when it cannot be loaded. Defaults to reading it from disk; a front end that
	 * already holds loaded bundles answers with those.
	 */
	readonly load?: (
		entry: BundleEntry,
	) => Effect.Effect<Option.Option<LoadedBundle>, never, FileSystem.FileSystem | Path.Path>;
}

/** What loading one bundle came to: the bundle, or why there is none (`undefined` when the loader did not say). */
type RowLoad = Result.Result<LoadedBundle, string | undefined>;

const loadFromDisk = (entry: BundleEntry): Effect.Effect<RowLoad, never, FileSystem.FileSystem | Path.Path> =>
	Effect.result(Bundle.load({ root: entry.root }).pipe(Effect.mapError((error) => error.message)));

/** The bundle of an entry that is not present: none, and nothing failed. */
const NOT_LOADED: RowLoad = Result.fail(undefined);

/**
 * One row per bundle of `set`, in declaration order: what MCP's `list_bundles` and the language server's `okfit/bundles`
 * both answer from. Each present bundle is loaded on its own, so one that fails to load is a row with no concept count
 * and the reason in `error`, not a failed call. A bundle that is not present is read no further.
 *
 * @public
 */
export const bundleRows = (
	set: BundleSet,
	options: BundleRowsOptions = {},
): Effect.Effect<ReadonlyArray<BundleRow>, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const given = options.load;
		const load =
			given === undefined
				? loadFromDisk
				: (entry: BundleEntry) =>
						Effect.map(
							given(entry),
							Result.fromOption<undefined>(() => undefined),
						);
		const context = yield* runContextSet({ set });
		return yield* Effect.forEach(set.bundles, (entry, index) =>
			Effect.gen(function* () {
				const outcome = entry.state === "present" ? yield* load(entry) : NOT_LOADED;
				const loaded = Result.getOrUndefined(outcome);
				const error = Result.isFailure(outcome) ? outcome.failure : undefined;
				const shared = describeBundle(path, set.projectRoot, entry, loaded);
				const about = context.bundles[index];
				return {
					...shared,
					own: Option.exists(set.own, (own) => own.root === entry.root),
					purpose: about?.purpose ?? null,
					description: about?.description ?? null,
					plugins: entry.state === "present" ? describePlugins(entry).map(({ name, state }) => ({ name, state })) : [],
					concepts: loaded === undefined ? null : shared.concepts,
					...(error === undefined ? {} : { error }),
					...(entry.access === "read" ? { read_only_by: readOnlyNames(entry) } : {}),
					...(entry.private === undefined ? {} : { private: true as const }),
				};
			}),
		);
	});
