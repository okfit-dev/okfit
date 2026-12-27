import { Git, GitCommandError } from "@effected/git";
import { inBundleRepository } from "@okfit/profiles";
import { DateTime, Effect, Option, Path } from "effect";
import { textDigest } from "../cited/digest.js";

/**
 * What changed in a concept file since a human last verified it.
 *
 * `diff` carries the patch from the baseline commit to the working tree (so it
 * includes uncommitted edits); `no-baseline` says why there is none: the
 * verification was never bound (`unbound`), no commit touching the file is at or
 * before the bound time (`no-commit-before`), or the file is outside a git
 * repository (`not-a-repository`). `approximate` says that the verified version was asked for by its digest and is in
 * none of the commits looked at: the baseline is then the last commit before the verification.
 *
 * @public
 */
export type ChangeSince =
	| { readonly _tag: "diff"; readonly baseline: string; readonly patch: string; readonly approximate?: true }
	| { readonly _tag: "no-baseline"; readonly reason: "unbound" | "no-commit-before" | "not-a-repository" };

/** How many versions of a file are compared with a digest before the search for the verified one ends. */
const MOST_VERSIONS = 20;

/**
 * The patch between the version of `file` a human verified (`at`) and what is
 * on disk now.
 *
 * The baseline is the newest commit touching the file whose committer date is
 * at or before `at`; the patch is `git diff <baseline> -- <file>`.
 *
 * With `digest`, the baseline is the commit whose version of the file has that digest, looked for from the one above
 * outwards in at most {@link MOST_VERSIONS} commits. A time alone misses it when the verified text was committed only
 * after the verification, which is what a squash merge does. When none has it, the time decides (`approximate`).
 *
 * Git access: `@effected/git`'s `Git.log` (scoped to the file, newest first,
 * filtered here on `committedAt`) finds the baseline (`Git.log` has no
 * `until`), and `Git.diffFile` produces the patch with the output-shaping
 * flags pinned, so user git config cannot change its bytes. Every diff
 * failure is reported as `GitCommandError`, the one error callers handle.
 *
 * Every spawn runs in `@effected/git`'s untrusted mode, with `reuse: "scope"` so its discovery reads happen once for
 * the log and the diff: the file can sit in a declared checkout whose own `.git/config` names programs git would run
 * (`core.fsmonitor`, filters). A config key the kit cannot pass as `-c` (one holding `=`) is neutralised, not refused.
 *
 * @param options - `file` is the absolute path of the concept file; `at` is the
 *   time the binding recorded; `digest` is that of the verified file, when one was recorded.
 * @public
 */
export const changeSince = Effect.fn("Verify.changeSince")(function* (options: {
	readonly file: string;
	readonly at: DateTime.Utc;
	readonly digest?: string;
}) {
	const git = yield* Git;
	const path = yield* Path.Path;
	const cwd = path.dirname(options.file);
	const name = path.basename(options.file);
	const log = yield* git
		.log(cwd, { paths: [name] })
		.pipe(Effect.catchTag("NotARepositoryError", () => Effect.succeed(undefined)));
	if (log === undefined) return { _tag: "no-baseline", reason: "not-a-repository" } satisfies ChangeSince;
	const before = log.findIndex((entry) => DateTime.isLessThanOrEqualTo(entry.committedAt, options.at));
	const { digest } = options;
	let exact: (typeof log)[number] | undefined;
	if (digest !== undefined) {
		for (const entry of outwards(log, before === -1 ? log.length : before).slice(0, MOST_VERSIONS)) {
			// A version git cannot give as text is not the one looked for.
			const text = yield* git.show(cwd, entry.sha, `./${name}`).pipe(
				Effect.catchTags({
					NotARepositoryError: () => Effect.succeedNone,
					UnknownRefError: () => Effect.succeedNone,
				}),
			);
			if (Option.isSome(text) && (yield* textDigest(text.value)) === digest) {
				exact = entry;
				break;
			}
		}
	}
	const baseline = exact ?? log[before];
	if (baseline === undefined) return { _tag: "no-baseline", reason: "no-commit-before" } satisfies ChangeSince;
	const patch = yield* git.diffFile(cwd, baseline.sha, name, { allowMissing: true }).pipe(
		Effect.catchTags({
			NotARepositoryError: (error) => Effect.fail(asCommandError(error, baseline.sha, name, cwd)),
			UnknownRefError: (error) => Effect.fail(asCommandError(error, baseline.sha, name, cwd)),
			FileNotFoundError: (error) => Effect.fail(asCommandError(error, baseline.sha, name, cwd)),
		}),
	);
	return {
		_tag: "diff",
		baseline: baseline.sha.slice(0, 7),
		patch,
		...(digest !== undefined && exact === undefined ? { approximate: true as const } : {}),
	} satisfies ChangeSince;
}, inBundleRepository);

/** The entries of a newest-first log from `start` outwards: it, the next newer, the next older, and so on. */
const outwards = <A>(log: ReadonlyArray<A>, start: number): ReadonlyArray<A> => {
	const out: Array<A> = [];
	for (let step = 0; step <= log.length; step++) {
		const pair = step === 0 ? [log[start]] : [log[start - step], log[start + step]];
		for (const entry of pair) if (entry !== undefined) out.push(entry);
	}
	return out;
};

const asCommandError = (error: { readonly message: string }, ref: string, name: string, cwd: string): GitCommandError =>
	new GitCommandError({ kind: "failed", args: ["diff", ref, "--", name], cwd, stderr: "", detail: error.message });
