import { readConfinedPrefix } from "@okfit/core";
import { Effect, FileSystem, Option, Path, Schema } from "effect";

/** The most bytes of pnpm's `node_modules/.modules.yaml` that are read: it lists every hoisted dependency, so it can be large. */
const MAX_RECORD_BYTES = 4 * 1024 * 1024;

/** What pnpm records of an install, JSON since before the global virtual store existed; `virtualStoreDir` is relative to `node_modules`. */
const ModulesRecord = Schema.fromJsonString(Schema.Struct({ virtualStoreDir: Schema.String }));

/**
 * The words that follow a refusal of a package pnpm's global virtual store holds.
 *
 * @internal
 */
export const GLOBAL_VIRTUAL_STORE_HINT =
	", because pnpm's global virtual store holds it: set `virtualStoreType: project` in pnpm-workspace.yaml (`enableGlobalVirtualStore: false` for a pnpm that does not know it) and install again";

/**
 * Whether pnpm's global virtual store holds the package at `candidate`, a `node_modules` entry. Decided from evidence: pnpm's
 * own record of the install, in the nearest of `dirs` (nearest first) whose `node_modules` has one, names a virtual store that
 * the package's real path lies in, and the package lies there as only the global store lays it out,
 * `<scope>/<name>/<version>/<hash>/node_modules/<package>` (a project's own store, wherever it is, has one directory in place of
 * those four). Anything else, a record that cannot be read included, is `false`.
 *
 * @internal
 */
export const inGlobalVirtualStore = (
	candidate: string,
	dirs: ReadonlyArray<string>,
	confineRoot: string,
): Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const real = yield* fs.realPath(candidate);
		for (const dir of dirs) {
			const modules = path.join(dir, "node_modules");
			const file = path.join(modules, ".modules.yaml");
			if (!(yield* fs.exists(file))) continue;
			const read = yield* readConfinedPrefix(confineRoot, file, MAX_RECORD_BYTES);
			if (read.size > MAX_RECORD_BYTES) return false;
			const record = yield* Schema.decodeUnknownEffect(ModulesRecord)(new TextDecoder("utf-8").decode(read.bytes));
			const store = yield* fs.realPath(path.resolve(modules, record.virtualStoreDir));
			const segments = path.relative(store, real).split(path.sep);
			return segments[0] !== ".." && !path.isAbsolute(segments.join(path.sep)) && segments[4] === "node_modules";
		}
		return false;
	}).pipe(
		Effect.option,
		Effect.map((answer) => Option.getOrElse(answer, () => false)),
	);
