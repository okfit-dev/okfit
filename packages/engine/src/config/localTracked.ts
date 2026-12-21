import { Git } from "@effected/git";
import { Diagnostic, OkfitConfig } from "@okfit/core";
import { Effect, Path } from "effect";
import type { BundleSet } from "./set.js";

/**
 * What git says about a file: listed in its index (`tracked`), not listed (`untracked`, which includes "not a repository":
 * a file outside any repository is private to the machine), or nothing, because git could not answer (`unknown`: git is
 * missing, refused the directory or failed).
 *
 * @internal
 */
export type Tracking = "tracked" | "untracked" | "unknown";

/**
 * Whether git lists `file` in its index, asked from the file's own directory. It fails closed: only a real answer is
 * `untracked`. A question git cannot answer is `unknown`, which the grant decision treats as tracked, because the local
 * file's grants are safe only while the file is known to stay on this machine.
 *
 * @internal
 */
export const trackingOf = (file: string): Effect.Effect<Tracking, never, Git | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const git = yield* Git;
		return yield* git.lsFiles(path.dirname(file), { pathspec: [path.basename(file)] }).pipe(
			Effect.map((entries): Tracking => (entries.length > 0 ? "tracked" : "untracked")),
			Effect.catchTag("NotARepositoryError", () => Effect.succeed<Tracking>("untracked")),
			Effect.orElseSucceed((): Tracking => "unknown"),
		);
	});

/**
 * `config-local-tracked`: git lists the local config file in its index, so the bundles private to this machine are on
 * their way into the repository. A finding of the set itself, not of any bundle.
 *
 * @remarks
 * Asks the kit's `Git` (see `trackingOf`) whether the `local`-tier source of `set` is tracked. A
 * question git cannot answer (not a repository, git missing) is no finding here, and so is a run with no local file; the grant
 * decision treats it as tracked (`trackingOf`). The severity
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
		if ((yield* trackingOf(local.path)) !== "tracked") return [];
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
