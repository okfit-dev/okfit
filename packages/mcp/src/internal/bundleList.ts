import type { Git } from "@effected/git";
import { UntrustedText } from "@effected/kit";
import type { ToolRefusal } from "@effected/mcp-kit";
import type { AppDirs, Xdg } from "@effected/xdg";

import type { PluginResolver, ProfileResolver } from "@okfit/engine";
import { bundleRows, openSecrets, securityStatus } from "@okfit/engine";

import type { FileSystem, Path } from "effect";
import { Effect } from "effect";
import type { Digest } from "effect/crypto";

import type { ListBundlesSuccess } from "../schema/tools.js";
import { ownNameOf, resolveProject } from "./servedSet.js";

import { untrustedLine } from "./untrustedText.js";

/**
 * The bundles of the project's set as `list_bundles` and `okf://bundles` report them: the engine's `bundleRows`, with the
 * words of another repository made safe here. The answer names the project's own bundle once, in `own`, so no row says it.
 *
 * @internal
 */
export const bundleList = (
	projectRoot: string,
): Effect.Effect<
	ListBundlesSuccess,
	ToolRefusal,
	FileSystem.FileSystem | Path.Path | AppDirs | Xdg | Git | ProfileResolver | PluginResolver | Digest.Digest
> =>
	Effect.gen(function* () {
		const { resolved, set } = yield* resolveProject(projectRoot);
		const rows = yield* bundleRows(set);
		return {
			project_root: UntrustedText.verbatim(set.projectRoot),
			own: ownNameOf(set) ?? null,
			bundles: rows.map(({ own: _own, ...row }) => ({
				...row,
				path: UntrustedText.verbatim(row.path),
				purpose: row.purpose === null ? null : untrustedLine(row.purpose),
				description: row.description === null ? null : untrustedLine(row.description),
				...(row.error === undefined ? {} : { error: untrustedLine(row.error) }),
			})),
			security: yield* securityStatus({ set, resolved, secrets: yield* openSecrets }),
		};
	}).pipe(Effect.scoped);
