/**
 * Finds the `node` the bundled server runs on when the extension host's own Node is too old to host it in-process,
 * without ever trusting a workspace: no `vscode` import.
 *
 * A bare `node` handed to `spawn` is resolved by the operating system, and a workspace can shape that resolution (Windows
 * looks in the current directory first, and the child's working directory is a workspace folder). So the file is chosen
 * here, by `ExecutableLookup` of `@effected/commands`: it walks `PATH` in order, skips every entry that is not an absolute
 * path, and refuses a file that lies in a workspace folder by its own path, its real path, its directory's real path or
 * the identity of a directory above it. A read that fails never counts as "outside". The caller spawns the absolute path
 * it gets back.
 *
 * @packageDocumentation
 */

import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { ExecutableLookup } from "@effected/commands";
import type { FileSystem, Path } from "effect";
import { Effect, Layer, Option } from "effect";

export interface NodeLookupInput {
	/** The extension host's environment; `PATH` is read from it (`Path` on Windows). */
	readonly env: Readonly<Record<string, string | undefined>>;
	/** Every workspace folder's `fsPath`. */
	readonly workspaceFolders: ReadonlyArray<string>;
}

export interface NodeLookup {
	/** An absolute path to a `node` outside every workspace folder, or `undefined`. */
	readonly node: string | undefined;
	/** How many `node` files on `PATH` were refused because they lie inside a workspace folder. */
	readonly rejected: number;
}

/** The first executable `node` on `PATH` that lies outside every workspace folder. */
export const nodeOnPath = (
	input: NodeLookupInput,
): Effect.Effect<NodeLookup, never, FileSystem.FileSystem | Path.Path> =>
	ExecutableLookup.find("node", { env: input.env, exclude: input.workspaceFolders }).pipe(
		Effect.map((search) => ({
			node: Option.getOrUndefined(Option.map(search.found, (found) => found.path)),
			rejected: search.refused.filter((each) => each.reason === "excluded").length,
		})),
		// A workspace folder with no absolute path cannot be excluded, so no `node` can be shown to lie outside it.
		Effect.catch(() => Effect.succeed({ node: undefined, rejected: 0 })),
	);

/** {@link nodeOnPath} over the real filesystem. Never rejects. */
export const findNodeOnPath = (input: NodeLookupInput): Promise<NodeLookup> =>
	Effect.runPromise(nodeOnPath(input).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))));
