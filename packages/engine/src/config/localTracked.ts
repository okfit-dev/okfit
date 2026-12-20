import { Git } from "@effected/git";
import { Diagnostic, OkfitConfig } from "@okfit/core";
import { Effect, Path } from "effect";
import type { BundleSet } from "./set.js";

/**
 * Whether git lists `file` in its index, asked from the file's own directory. An unanswerable question (not a repository,
 * git missing) answers `false`: nothing can be said to be tracked.
 *
 * @internal
 */
export const isTrackedByGit = (file: string): Effect.Effect<boolean, never, Git | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const git = yield* Git;
		const entries = yield* git
			.lsFiles(path.dirname(file), { pathspec: [path.basename(file)] })
			.pipe(Effect.orElseSucceed(() => []));
		return entries.length > 0;
	});

/**
 * `config-local-tracked`: git lists the local config file in its index, so the bundles private to this machine are on
 * their way into the repository. A finding of the set itself, not of any bundle.
 *
 * @remarks
 * Asks the kit's `Git` (see {@link isTrackedByGit}) whether the `local`-tier source of `set` is tracked. An
 * unanswerable question (not a repository, git missing) is no finding, and so is a run with no local file. The severity
 * comes from the consumer's effective config (`set.config`, whose `[lint]` is the consumer's whether or not it has a
 * `[bundle]` of its own); `off` omits the finding. The message also says what a tracked file loses: its grants of profile
 * code and of a checkout's trust count for nothing (`resolveProjectConfigFrom`), whatever the severity.
 *
 * @public
 */
export const localTrackedFindings = (
	set: BundleSet,
): Effect.Effect<ReadonlyArray<Diagnostic>, never, Git | Path.Path> =>
	Effect.gen(function* () {
		const local = set.sources.find((source) => source.tier === "local");
		if (local === undefined) return [];
		const severity = OkfitConfig.severityFor(set.config, "config-local-tracked");
		if (severity === "off") return [];
		if (!(yield* isTrackedByGit(local.path))) return [];
		const path = yield* Path.Path;
		const file = path.relative(set.projectRoot, local.path);
		return [
			Diagnostic.make({
				file,
				code: "config-local-tracked",
				severity,
				message: `${file} is tracked by git, but it names bundles private to this machine; untrack it (git rm --cached ${file}) and add it to .gitignore. While it is tracked, its [profiles] allow_code = true and [checkouts.<name>] trusted = true grant nothing, because a clone brings them (only a false in it still holds code back)`,
			}),
		];
	});
