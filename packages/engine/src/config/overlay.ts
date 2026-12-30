import type { ConfigFileReadError } from "@effected/config-file";
import {
	ConfigCodecError,
	ConfigFile,
	ConfigFileNotFoundError,
	ConfigMerge,
	ConfigValidationError,
	MergeStrategy,
} from "@effected/config-file";
import { TomlCodec } from "@effected/config-file/toml";
import { OkfitConfig, unknownPathSource } from "@okfit/core";
import type { FileSystem, Path } from "effect";
import { Effect, Option } from "effect";
import { ConfigMalformedError } from "../errors.js";

/**
 * The raw path a decoded path was read from, for the places the config wire moves keys: an unknown top-level key
 * lives in `extensions` in the decoded value and at the top level in the file (`extensions.<k>` is `<k>`); the record of
 * ignored paths is computed from the keys the decode dropped, so each of its keys is attributed to the raw path it names
 * (`lint.brokn_links` is `["lint", "brokn_links"]`). What a form no longer read said (`replaced`)
 * was read where that form is written. Every other path is the same in both. The tables themselves (`extensions`,
 * `replaced`, `unknownPaths`) were written by no file.
 */
const sourcePath = (path: ReadonlyArray<string>): ReadonlyArray<string> | undefined => {
	const [head, key] = path;
	if (head === "extensions") return key === undefined ? undefined : path.slice(1);
	if (head === "unknownPaths") return key === undefined ? undefined : unknownPathSource(key);
	if (head === "replaced") {
		if (key === "profile") return ["bundle", ...path.slice(1)];
		if (key === "styles") return path.slice(1);
		return key === undefined ? undefined : ["profiles", ...path.slice(1)];
	}
	return path;
};

/**
 * Validates the project file merged with its local overlay and returns the overlay's own content, decoded.
 *
 * The local file may be partial: an entry may override only some keys of a project entry, so the MERGED document must
 * satisfy the schema (the kit's `MergeStrategy.overlay` over `ConfigFile.readAll`). The project file was already
 * decoded alone by discovery, so every merged failure involves a local value or a local-only entry;
 * `ConfigValidationError.path` names the file of the failure's first issue (a key missing from every file is attributed
 * to the local file, the highest priority). The returned config holds only what the local file wrote, so
 * `merge(file, local)` is the merged document, and an entry it adds alone is complete (the merged decode demands it).
 *
 * The project file is read a second time here, after discovery decoded it: a project file edited between the two
 * reads is validated as the newer text while `fileConfig` holds the older, and the next run corrects it.
 *
 * Both paths are given explicitly: the local path is okfit's own `localConfigPath` rule, which discovery, the lints and
 * `config set` share (and discovery applies the overlay only to a project-tier winner and honours `--no-local`), so the
 * kit's `ConfigResolver.localOverlay` is not used.
 *
 * @remarks
 * The kit decodes the merged document once and hands every source its own parsed `document`; the local file's share of
 * the decoded value is `ConfigMerge.contributionOf`: every path it attributes to that document, with `sourcePath`
 * naming the raw path of the keys the config wire moves or computes.
 */
export const readLocalOverlay = (
	projectPath: string,
	localPath: string,
): Effect.Effect<OkfitConfig, ConfigMalformedError | ConfigFileReadError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const { value, sources } = yield* ConfigFile.readAll([localPath, projectPath], {
			schema: OkfitConfig,
			codec: TomlCodec,
			strategy: MergeStrategy.overlay<OkfitConfig>(),
			parseOptions: { errors: "all" },
		});
		const local = sources.findIndex((source) => source.path === localPath);
		// Nothing was written locally: the file vanished between the caller's existence check and this read.
		if (local < 0) return { extensions: {} };
		const documents = sources.map((source) => source.document);
		// A contribution leaves out a table the local file wrote nothing of, and a config always has `extensions`.
		return { extensions: {}, ...ConfigMerge.contributionOf(documents, local, value, { sourcePath }) } as OkfitConfig;
	}).pipe(
		// Both files vanished between the caller's existence check and this read: nothing was written locally.
		Effect.catchIf(
			(e): e is ConfigFileNotFoundError => e instanceof ConfigFileNotFoundError,
			() => Effect.succeed<OkfitConfig>({ extensions: {} }),
		),
		Effect.catchIf(
			(e): e is ConfigCodecError | ConfigValidationError =>
				e instanceof ConfigCodecError || e instanceof ConfigValidationError,
			(cause) =>
				Effect.fail(
					new ConfigMalformedError({
						path:
							(cause instanceof ConfigValidationError ? Option.getOrUndefined(cause.path) : cause.path) ?? localPath,
						cause,
					}),
				),
		),
	);
