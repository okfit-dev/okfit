import { NodeCrypto } from "@effect/platform-node";
import { Git } from "@effected/git";
import type { MemoryFileSystemFaults, MemoryFileSystemSeed } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import type { LoadedBundle } from "@okfit/core";
import { ConceptId, OkfitConfig } from "@okfit/core";
import { GitHistory } from "@okfit/profiles";
import type { FileSystem } from "effect";
import { Effect, Layer, Option, Path, PlatformError } from "effect";
import type { Digest } from "effect/crypto";
import type { OverlayDocumentsShape } from "../../src/overlay/layer.js";
import { OverlayDocuments, layerOverlayFileSystem } from "../../src/overlay/layer.js";
import type { ProjectSeed } from "../fixtures/bundles.js";

/** Absolute memfs mount point of every engine seam test bundle. */
export const ROOT = "/repo/okf";

/**
 * Prefixes each project-relative key of a `ProjectSeed` with `at` (default `/repo`, so the
 * bundle lands at `ROOT`), producing a memfs seed.
 */
export const mountProject = (seed: ProjectSeed, at = "/repo"): MemoryFileSystemSeed =>
	Object.fromEntries(Object.entries(seed).map(([path, text]) => [`${at}/${path}`, text]));

/** A minimal `Module` concept; `body` is the paragraph under the heading. */
export const moduleConcept = (title: string, body = "Body."): string =>
	`---\ntype: Module\ntitle: ${title}\n---\n\n# ${title}\n\n${body}\n`;

/** Two clean concepts; `a.md` links to `b.md`. */
export const SEED: MemoryFileSystemSeed = {
	[`${ROOT}/a.md`]: moduleConcept("A", "See [B](b.md)."),
	[`${ROOT}/b.md`]: moduleConcept("B"),
};

/** The loaded source text of the concept at bundle-relative `file`, or `undefined`. */
export const sourceOf = (bundle: LoadedBundle, file: string): string | undefined =>
	Option.match(ConceptId.fromPath(file), {
		onNone: () => undefined,
		onSome: (id) => bundle.concepts.get(id)?.document.source,
	});

/**
 * memfs under the overlay, plus the overlay service itself and posix `Path`. The
 * caller keeps `documents` so it can open/change/close from inside the test.
 */
export const overlayPlatform = (
	seed: MemoryFileSystemSeed,
	documents: OverlayDocumentsShape,
): Layer.Layer<FileSystem.FileSystem | Path.Path | OverlayDocuments> => {
	const overlay = Layer.succeed(OverlayDocuments, documents);
	return Layer.mergeAll(
		layerOverlayFileSystem.pipe(Layer.provide(Layer.mergeAll(MemoryFileSystem.layerWith(seed), overlay))),
		overlay,
		Path.layer,
	);
};

/**
 * `Module` declared and every lint that fires on a minimal two-file bundle with
 * no index turned off, so `changed` reflects only what a test breaks.
 * `generated_at_drift` is off unless a test turns it on.
 */
export const sessionConfig = (lint: OkfitConfig["lint"] = {}): OkfitConfig => ({
	...OkfitConfig.DEFAULTS,
	types: { Module: {} },
	lint: { missing_index: "off", generated_at_drift: "off", generated_missing: "off", stale: "off", ...lint },
});

/**
 * memfs, posix `Path`, real `Digest`, and `Git`/`GitHistory` doubles that die on
 * any call (their "die by default" posture, packages/engine/__test__/validate/run.test.ts)
 * so a test that reaches the git tier fails loudly. `faults`, when given, is
 * registered on the memfs volume (delegate-by-default `layerWith(seed, { faults })`).
 */
export const sessionPlatform = (
	seed: MemoryFileSystemSeed,
	faults?: MemoryFileSystemFaults,
): Layer.Layer<FileSystem.FileSystem | Path.Path | Digest.Digest | Git | GitHistory> =>
	Layer.mergeAll(
		MemoryFileSystem.layerWith(seed, { faults }),
		Path.layer,
		NodeCrypto.layerDigest,
		Git.layerTest({ treeIdentity: () => Effect.succeed(Option.none()) }),
		GitHistory.layerTest({}),
	);

/** memfs seeded with `seed` mounted at `/repo`, plus posix `Path`: what `Bundle.load` needs. */
export const projectPlatform = (seed: ProjectSeed): Layer.Layer<FileSystem.FileSystem | Path.Path> =>
	seedPlatform(mountProject(seed));

/**
 * memfs seeded with an arbitrary seed (symlinks, paths outside `/repo`), plus posix `Path`. `faults`, when
 * given, is registered on the volume, so a test can fail any access under a path it must never touch.
 */
export const seedPlatform = (
	seed: MemoryFileSystemSeed,
	faults?: MemoryFileSystemFaults,
): Layer.Layer<FileSystem.FileSystem | Path.Path> =>
	Layer.mergeAll(MemoryFileSystem.layerWith(seed, { faults }), Path.layer);

/** Members that read or change a file's content or name: denied on a linked path and on anything outside. */
const CONTENT_METHODS = [
	"readFile",
	"readFileString",
	"open",
	"writeFile",
	"writeFileString",
	"rename",
	"copyFile",
	"truncate",
	"remove",
	"chmod",
	"utimes",
] as const;

/** Members that only look: denied under `outside`, allowed on a linked path (`Bundle.load` lstat/realPaths it). */
const PROBE_METHODS = ["stat", "exists", "access", "realPath", "readLink", "readDirectory"] as const;

/**
 * A memfs fault map that fails any content access to `linked` (the symlink paths a test must never read or write
 * through) and any access at all to a path under `outside` (default `/outside`), so a test proves a file was never
 * touched rather than only that its bytes are unchanged. Every denied call is recorded in `touched`, so a test can
 * also assert the guard is armed.
 */
export const denyAccess = (
	touched: Array<string>,
	linked: ReadonlyArray<string>,
	outside = "/outside",
): MemoryFileSystemFaults => {
	const under = (path: unknown): boolean =>
		typeof path === "string" && (path === outside || path.startsWith(`${outside}/`));
	const fault = (method: string, denied: (path: unknown) => boolean) => (path: unknown) => {
		if (!denied(path)) return undefined;
		touched.push(`${method} ${String(path)}`);
		return Effect.fail(
			PlatformError.systemError({
				_tag: "PermissionDenied",
				module: "FileSystem",
				method,
				pathOrDescriptor: String(path),
			}),
		);
	};
	return Object.fromEntries([
		...CONTENT_METHODS.map((method) => [method, fault(method, (p) => under(p) || linked.includes(p as string))]),
		...PROBE_METHODS.map((method) => [method, fault(method, under)]),
	]) as MemoryFileSystemFaults;
};

/**
 * A memfs fault map that denies nothing and records every access (`method path`, the path as the call received
 * it) into `calls`, so a test can assert which paths a program asked the filesystem about. A call through a
 * symlink carries the link's path, never its target's, so this is how a test sees an access `denyAccess`'s
 * prefix match cannot.
 */
export const recordCalls = (calls: Array<string>): MemoryFileSystemFaults =>
	Object.fromEntries(
		[...CONTENT_METHODS, ...PROBE_METHODS, "lstat"].map((method) => [
			method,
			(path: unknown) => {
				calls.push(`${method} ${String(path)}`);
				return undefined;
			},
		]),
	) as MemoryFileSystemFaults;

/**
 * A memfs fault map that swaps `file` for a link to `/outside/x.md` just before its `nth` `open`, so a read that opened
 * the real file before finds a link out of the bundle (the race `readMarkdownSources` reports as `escaped`, and the
 * one the loader refuses as `symlink-escape`). Call `arm` with the file system the program runs on before running it;
 * nothing swaps until then.
 */
export const linkOutOnNthOpen = (file: string, nth: number) => {
	const state: { fs: FileSystem.FileSystem | undefined; opens: number } = { fs: undefined, opens: 0 };
	const faults = {
		open: (path: unknown) => {
			if (path !== file) return undefined;
			state.opens += 1;
			if (state.opens === nth && state.fs !== undefined) {
				const fs = state.fs;
				Effect.runSync(fs.remove(file));
				Effect.runSync(fs.symlink("/outside/x.md", file));
			}
			return undefined;
		},
	} as MemoryFileSystemFaults;
	return {
		faults,
		arm: (fs: FileSystem.FileSystem) => {
			state.fs = fs;
		},
	};
};

/** `linkOutOnNthOpen` for the second open: the loader reads the real file, a later confined read finds the link. */
export const linkOutOnSecondOpen = (file: string) => linkOutOnNthOpen(file, 2);
