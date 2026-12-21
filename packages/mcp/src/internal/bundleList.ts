import type { Git } from "@effected/git";
import { UntrustedText } from "@effected/kit";
import type { ToolRefusal } from "@effected/mcp-kit";
import type { AppDirs, Xdg } from "@effected/xdg";
import { Bundle } from "@okfit/core";

import type { BundleEntry, ProfileResolver } from "@okfit/engine";
import { describeBundle, runContextSet } from "@okfit/engine";

import type { FileSystem } from "effect";
import { Effect, Option, Path } from "effect";
import type { Digest } from "effect/crypto";

import type { ListBundlesSuccess } from "../schema/tools.js";
import { resolveSet } from "./servedSet.js";

import { untrustedLine } from "./untrustedText.js";

/**
 * The bundles of the project's set as `list_bundles` and `okf://bundles` report them. The shared fields come from the
 * engine's `describeBundle` (what `okfit validate --format json` prints), `purpose` and `description` from the engine's
 * `runContextSet`. Each present bundle is loaded on its own so one that fails to load is a row with `concepts: null`,
 * not a failed call (the engine's `loadSet` fails the whole set). A bundle that is not present is read no further.
 *
 * @internal
 */
export const bundleList = (
	projectRoot: string,
): Effect.Effect<
	ListBundlesSuccess,
	ToolRefusal,
	FileSystem.FileSystem | Path.Path | AppDirs | Xdg | Git | ProfileResolver | Digest.Digest
> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const set = yield* resolveSet(projectRoot);
		const context = yield* runContextSet({ set });
		const rows = yield* Effect.forEach(set.bundles, (entry: BundleEntry, index) =>
			Effect.gen(function* () {
				const loaded =
					entry.state === "present"
						? yield* Bundle.load({ root: entry.root }).pipe(Effect.option, Effect.map(Option.getOrUndefined))
						: undefined;
				const shared = describeBundle(path, set.projectRoot, entry, loaded);
				const about = context.bundles[index];
				return {
					...shared,
					path: UntrustedText.verbatim(shared.path),
					purpose: about?.purpose === undefined ? null : untrustedLine(about.purpose),
					description: about?.description === undefined ? null : untrustedLine(about.description),
					concepts: loaded === undefined ? null : shared.concepts,
					...(entry.readOnlyBy === undefined ? {} : { read_only_by: [...entry.readOnlyBy] }),
				};
			}),
		);
		return {
			project_root: UntrustedText.verbatim(set.projectRoot),
			own: Option.match(set.own, { onNone: () => null, onSome: (entry) => entry.name }),
			bundles: rows,
		};
	});
