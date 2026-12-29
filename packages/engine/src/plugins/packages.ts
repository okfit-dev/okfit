import { Walker } from "@effected/walker";
import { Effect, FileSystem, Path } from "effect";
import { LoadStop, confined, outsideWords } from "./moduleFile.js";
import { GLOBAL_VIRTUAL_STORE_HINT, inGlobalVirtualStore } from "./pnpmStore.js";

/**
 * The real path of the installed package `name`: the nearest `node_modules/<name>` from the project root up to, never past,
 * `confineRoot`, which it may not leave through a link either. `undefined` when none of them holds one.
 *
 * @internal
 */
export const findPackage = (name: string, scope: { readonly projectRoot: string; readonly confineRoot: string }) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const dirs = yield* Walker.ascend(scope.projectRoot, { stopAt: scope.confineRoot });
		for (const [index, dir] of dirs.entries()) {
			const candidate = path.join(dir, "node_modules", name);
			if (!(yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false)))) continue;
			return yield* confined(scope.confineRoot, candidate, "the package").pipe(
				Effect.catch((stop) =>
					Effect.flatMap(inGlobalVirtualStore(candidate, dirs.slice(index), scope.confineRoot), (global) =>
						Effect.fail(
							global ? new LoadStop({ message: `${outsideWords("the package")}${GLOBAL_VIRTUAL_STORE_HINT}` }) : stop,
						),
					),
				),
			);
		}
		return undefined;
	});
