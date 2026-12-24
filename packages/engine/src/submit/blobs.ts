import { join } from "node:path";
import { Git } from "@effected/git";
import type { PlatformError } from "effect";
import { Data, Effect, FileSystem, Option } from "effect";

/**
 * What git holds at one path: a blob and its mode, `undefined` where it holds nothing.
 *
 * @internal
 */
export type At = { readonly mode: string; readonly oid: string } | undefined;

/** @internal */
export const sameAt = (a: At, b: At): boolean => a?.oid === b?.oid && a?.mode === b?.mode;

/**
 * A git plumbing command that did not do what it was asked.
 *
 * @internal
 */
export class PlumbingError extends Data.TaggedError("PlumbingError")<{ readonly message: string }> {}

/**
 * One plumbing command the kit wraps no member for, by its trimmed output: a non-zero exit fails. The caller opens the
 * `inCheckout` scope, so no hook runs.
 *
 * @internal
 */
export const plumb = (dir: string, args: ReadonlyArray<string>, stdin?: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const { exitCode, stdout, stderr } = yield* git.raw(dir, args, stdin === undefined ? {} : { stdin });
		if (exitCode !== 0) {
			return yield* new PlumbingError({ message: `git ${args[0]} exited ${exitCode}: ${stderr.trim()}` });
		}
		return stdout.trim();
	});

/**
 * Every file of `tree` (a commit or a tree, by object id), by path. A submodule's entry is one too, with its mode.
 *
 * @internal
 */
export const filesOf = (dir: string, tree: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		return new Map(
			(yield* git.lsTree(dir, tree)).map(({ path, mode, oid }): [string, NonNullable<At>] => [path, { mode, oid }]),
		);
	});

/**
 * The paths two trees hold differently, sorted.
 *
 * @internal
 */
export const pathsBetween = (a: ReadonlyMap<string, At>, b: ReadonlyMap<string, At>): ReadonlyArray<string> =>
	[...new Set([...a.keys(), ...b.keys()])].filter((path) => !sameAt(a.get(path), b.get(path))).sort();

/**
 * Writes the tree `from` with `changes` made to it, and answers its id. An index of its own in a temporary directory
 * holds it meanwhile: the checkout's index, files and stash are not read or written.
 *
 * @internal
 */
export const treeWith = (dir: string, from: string, changes: ReadonlyMap<string, At>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const index = join(yield* fs.makeTempDirectoryScoped({ prefix: "okfit-index-" }), "index");
		const lines = [...changes].map(([path, at]) =>
			at === undefined ? `0 ${"0".repeat(from.length)}\t${path}\0` : `${at.mode} ${at.oid}\t${path}\0`,
		);
		// A path that goes comes first: a file may make room for a directory, or a directory for a file.
		const ordered = [
			...lines.filter((line) => line.startsWith("0 ")),
			...lines.filter((line) => !line.startsWith("0 ")),
		];
		return yield* Effect.gen(function* () {
			yield* plumb(dir, ["read-tree", from]);
			if (ordered.length > 0) yield* plumb(dir, ["update-index", "-z", "--index-info"], ordered.join(""));
			return yield* plumb(dir, ["write-tree"]);
		}).pipe(Git.withRunOptions({ env: { GIT_INDEX_FILE: index } }));
	}).pipe(Effect.scoped);

/**
 * What putting a change onto a file came to. `ours`: the file holds it already, or nothing changes there. `theirs`: the
 * file stood where the change starts. `merged`: both changes, with no clash. `conflict`: both, with conflict markers
 * where they clash. `clash`: git can write no such file (one side deletes it, a link, binary content); `at` is ours.
 *
 * @internal
 */
export interface Merged {
	readonly how: "ours" | "theirs" | "merged" | "conflict" | "clash";
	readonly at: At;
}

const isFile = (at: At): at is NonNullable<At> => at?.mode.startsWith("100") === true;

/**
 * The change from `base` to `theirs` put onto `ours`, three-way, for one path. A merged file is written to the object
 * store, nothing else is. Text is merged by `git merge-file`, byte for byte, never decoded.
 *
 * @internal
 */
export const mergeAt = (
	dir: string,
	{ base, ours, theirs }: { readonly base: At; readonly ours: At; readonly theirs: At },
) =>
	Effect.gen(function* () {
		if (sameAt(ours, theirs) || sameAt(base, theirs)) return { how: "ours", at: ours } satisfies Merged;
		if (sameAt(ours, base)) return { how: "theirs", at: theirs } satisfies Merged;
		if (!isFile(ours) || !isFile(theirs) || (base !== undefined && !isFile(base))) {
			return { how: "clash", at: ours } satisfies Merged;
		}
		const mode = base === undefined || base.mode === ours.mode ? theirs.mode : ours.mode;
		const settled = (at: NonNullable<At>): Merged =>
			sameAt(at, ours) ? { how: "ours", at: ours } : sameAt(at, theirs) ? { how: "theirs", at } : { how: "merged", at };
		if (ours.oid === theirs.oid || base?.oid === theirs.oid) return settled({ mode, oid: ours.oid });
		if (base?.oid === ours.oid) return settled({ mode, oid: theirs.oid });
		const git = yield* Git;
		const fs = yield* FileSystem.FileSystem;
		const temp = yield* fs.makeTempDirectoryScoped({ prefix: "okfit-merge-" });
		const put = (name: string, at: At) =>
			Effect.gen(function* () {
				const file = join(temp, name);
				const object = at === undefined ? Option.none() : yield* git.readObject(dir, at.oid);
				if (at !== undefined && Option.isNone(object)) {
					return yield* new PlumbingError({ message: "git no longer has a version of the file" });
				}
				yield* fs.writeFile(
					file,
					Option.match(object, { onNone: () => new Uint8Array(), onSome: ({ bytes }) => bytes }),
				);
				return file;
			});
		const [mine, start, other] = [yield* put("ours", ours), yield* put("base", base), yield* put("theirs", theirs)];
		// Writes the result over `mine`. The exit code is the number of clashes (127 at most), 255 for binary content.
		const { exitCode } = yield* git.raw(dir, [
			"merge-file",
			"--quiet",
			"-L",
			"ours",
			"-L",
			"base",
			"-L",
			"theirs",
			"--",
			mine,
			start,
			other,
		]);
		if (exitCode > 127) return { how: "clash", at: ours } satisfies Merged;
		const at = { mode, oid: yield* git.hashObject(dir, yield* fs.readFile(mine), { write: true }) };
		return exitCode === 0 ? settled(at) : ({ how: "conflict", at } satisfies Merged);
	}).pipe(Effect.scoped);

/** What {@link mergeAt} and {@link treeWith} can fail with besides git itself. */
export type BlobError = PlumbingError | PlatformError.PlatformError;
