/**
 * Finds the `node` the bundled server runs on when the extension host's own Node is too old to host it in-process,
 * without ever trusting a workspace: no `vscode` import, every filesystem touch injected.
 *
 * A bare `node` handed to `spawn` is resolved by the operating system, and a workspace can shape that resolution (Windows
 * looks in the current directory first, and the child's working directory is a workspace folder). So the lookup here is ours:
 * it walks `PATH` in order, skips every entry that is not an absolute path (an empty or `.` entry means the current
 * directory), and refuses a file that lies in a workspace folder by its own path, its real path or its directory's real
 * path. The caller spawns the absolute path it gets back.
 *
 * @packageDocumentation
 */

import type { posix } from "node:path";

export interface NodeLookupInput {
	/** `node:path`'s `posix` or `win32`, matching `platform`. */
	readonly path: Pick<typeof posix, "delimiter" | "isAbsolute" | "join" | "relative" | "sep">;
	/** `process.platform`: `win32` looks for `node.exe`. */
	readonly platform: string;
	/** The extension host's `PATH` (`Path` on Windows), `undefined` when unset. */
	readonly pathEnv: string | undefined;
	/** Every workspace folder's `fsPath`. */
	readonly workspaceFolders: ReadonlyArray<string>;
	/** Whether `path` is a regular file. */
	readonly isFile: (path: string) => boolean;
	/** Resolves symlinks; a path that cannot be resolved keeps its own value. */
	readonly realPath: (path: string) => string;
}

export interface NodeLookup {
	/** An absolute path to a `node` outside every workspace folder, or `undefined`. */
	readonly node: string | undefined;
	/** How many `node` files `PATH` held inside a workspace folder; each was refused. */
	readonly rejected: number;
}

const stripQuotes = (entry: string): string =>
	entry.length >= 2 && entry.startsWith('"') && entry.endsWith('"') ? entry.slice(1, -1) : entry;

/**
 * The first `node` on `PATH` that is an absolute file outside every workspace folder.
 * Pure over its injected filesystem reads.
 */
export const findNodeOnPath = (input: NodeLookupInput): NodeLookup => {
	const { path } = input;
	const exe = input.platform === "win32" ? "node.exe" : "node";
	const roots = input.workspaceFolders.flatMap((folder) => [folder, input.realPath(folder)]);
	const within = (child: string, root: string): boolean => {
		const rel = path.relative(root, child);
		return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
	};
	const inWorkspace = (...candidates: ReadonlyArray<string>): boolean =>
		candidates.some((candidate) => roots.some((root) => within(candidate, root)));

	let rejected = 0;
	for (const raw of (input.pathEnv ?? "").split(path.delimiter)) {
		const entry = stripQuotes(raw.trim());
		if (entry === "" || !path.isAbsolute(entry)) continue;
		const candidate = path.join(entry, exe);
		if (!input.isFile(candidate)) continue;
		if (inWorkspace(candidate, entry, input.realPath(candidate), input.realPath(entry))) {
			rejected += 1;
			continue;
		}
		return { node: candidate, rejected };
	}
	return { node: undefined, rejected };
};
