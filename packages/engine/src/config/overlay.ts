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
import { OkfitConfig, unknownPathsOf } from "@okfit/core";
import type { FileSystem, Path } from "effect";
import { Effect, Option } from "effect";
import { ConfigMalformedError } from "../errors.js";

type Raw = Record<string, unknown>;

const isTable = (value: unknown): value is Raw =>
	typeof value === "object" &&
	value !== null &&
	(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/** Sets `key` as an own data property, so a key named `__proto__` can never replace a prototype. */
const put = (target: Raw, key: string, value: unknown): void => {
	Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
};

/**
 * What the file at `local` (an index into `documents`, highest priority first) contributed to `decoded`, the merged
 * document decoded: every value whose origin is that file, kept in the shape a decoded file has. A table recurses and
 * is kept when the file holds it (so an empty table the file wrote survives); an array or a scalar is kept whole when
 * the file's value won. A top-level key the schema does not know lives in `extensions` in the decoded value and at the
 * top level in the raw document, so that one level is translated. A key the decode dropped, or that no file holds, has
 * no origin and is left out (`unknownPaths` is restored by {@link readLocalOverlay} from the file's own document). The kit's
 * `originOf` replays the merge's own rules, so it is prototype-safe: `__proto__`,
 * `constructor` and `prototype` are dropped where files merge and read as own properties only, and every write here
 * defines an own property.
 */
const contribution = (
	decoded: Raw,
	rawPath: ReadonlyArray<string>,
	documents: ReadonlyArray<unknown>,
	local: number,
	topLevel: boolean,
): Raw => {
	const out: Raw = {};
	for (const key of Object.keys(decoded)) {
		const value = decoded[key];
		// The record of ignored paths belongs to the decode, not to any file: a top-level key so spelt is in `extensions`.
		if (topLevel && key === "unknownPaths") continue;
		if (topLevel && key === "extensions" && isTable(value)) {
			// Unknown top-level keys: `extensions.<k>` here is `<k>` in the file.
			const into: Raw = {};
			for (const name of Object.keys(value)) {
				const kept = keep(value[name], [name], documents, local);
				if (kept !== undefined) put(into, name, kept.value);
			}
			if (Object.keys(into).length > 0) put(out, "extensions", into);
			continue;
		}
		const kept = keep(value, [...rawPath, key], documents, local);
		if (kept !== undefined) put(out, key, kept.value);
	}
	return out;
};

const keep = (
	value: unknown,
	path: ReadonlyArray<string>,
	documents: ReadonlyArray<unknown>,
	local: number,
): { readonly value: unknown } | undefined => {
	if (!Option.exists(ConfigMerge.originOf(documents, path), (origin) => origin === local)) {
		// A table the file did not win may still hold keys it did (a table in both files), so recurse into it.
		if (!isTable(value)) return undefined;
		const inner = contribution(value, path, documents, local, false);
		return Object.keys(inner).length === 0 ? undefined : { value: inner };
	}
	return { value: isTable(value) ? contribution(value, path, documents, local, false) : value };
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
 * the decoded value is the paths `ConfigMerge.originOf` attributes to that document.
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
		const contributed = contribution(value as unknown as Raw, [], documents, local, true);
		// A key the wire dropped has no origin in any document, so the merged decode's record names nothing of the local
		// file's: its own paths come from walking its own document.
		const unknownPaths = unknownPathsOf(documents[local]);
		if (Object.keys(unknownPaths).length > 0) put(contributed, "unknownPaths", unknownPaths);
		return contributed as unknown as OkfitConfig;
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
