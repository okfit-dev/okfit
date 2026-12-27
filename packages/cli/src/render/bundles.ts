import type { CheckoutGit, CheckoutReport } from "@okfit/engine";
import { Option } from "effect";
import { oneLine } from "./text.js";

/**
 * Which command a report came from: the list changes nothing, `mount` and `update` start each block with what they did.
 *
 * @internal
 */
export type BundlesMode = "list" | "mount" | "update";

/**
 * Every value a report's `reason` can carry: the plumbing's skip reasons and the three the engine adds (`unmanaged`,
 * `invalid`, `config`).
 *
 * @internal
 */
export type BundlesReason = Option.Option.Value<CheckoutReport["reason"]>;

/**
 * What each action did, as it reads in an outcome line.
 *
 * @internal
 */
export type BundlesAction = Option.Option.Value<CheckoutReport["action"]>;

/**
 * One phrase per `reason`, closed over {@link BundlesReason}: a reason added to the engine fails the build here until it
 * is worded.
 *
 * @internal
 */
export const REASON_WORDS: Readonly<Record<BundlesReason, string>> = {
	dirty: "uncommitted changes",
	ahead: "local commits the remote does not have",
	diverged: "local and remote history have diverged",
	"other-branch": "it is on a branch other than the one it follows",
	detached: "HEAD is detached",
	"url-mismatch": "it is wired to a different remote than the one declared",
	"not-a-repository": "the directory exists but is not a git repository",
	"not-mounted": "not mounted",
	"in-progress": "a git operation is in progress",
	"ignored-files": "the sparse change would delete ignored files",
	"local-config": "its own git config sets keys okfit cannot vouch for",
	unborn: "it has no commits yet",
	"no-followed-branch": "there is no remote branch to follow",
	"leftover-module": "a git directory is left over from an earlier submodule",
	"not-initialized": "a repository is already at the path but the submodule is not initialised",
	unmanaged: "not managed by okfit (its kind is neither submodule nor clone)",
	invalid: "its path goes through a link stored in another checkout that leaves it",
	config: "its declaration cannot be managed here",
};

/** The widest a path, key or branch name is drawn: a hostile or merely long one is cut with an ellipsis (JSON carries it whole). */
const WIDTH = 80;

/** `text` on one line, at most {@link WIDTH} characters. */
const short = (text: string): string => {
	// By code point: a UTF-16 cut would split an astral character and leave a lone surrogate.
	const points = Array.from(oneLine(text));
	return points.length > WIDTH ? `${points.slice(0, WIDTH - 1).join("")}\u2026` : points.join("");
};

/** At most three of `items`, each on one capped line, then `and N more`. */
const listed = (items: ReadonlyArray<string>): string => {
	const shown = items.slice(0, 3).map(short).join(", ");
	return items.length > 3 ? `${shown}, and ${String(items.length - 3)} more` : shown;
};

const BUNDLE_STATE_WORDS = { present: "present", "not-mounted": "not mounted", invalid: "invalid" } as const;

/** How the checkout compares with the remote branch it follows: one clause. Counts say `as last fetched` unless this command fetched. */
const comparison = (git: CheckoutGit, submodule: boolean): string => {
	const remote = `origin/${short(git.following)}`;
	const asOf = git.fetchedNow === true ? "" : " as last fetched";
	if (git.following === "") return "no branch to compare with";
	if (!git.fetched) {
		return git.followProblem === undefined ? `${remote} not fetched yet` : `cannot compare with ${remote}`;
	}
	// A submodule that sits on its recorded commit is behind because the PIN is: HEAD is the pin.
	const pinned = submodule && Option.exists(git.pin, (pin) => !pin.moved);
	if (git.ahead > 0 && git.behind > 0) {
		return `${String(git.ahead)} ahead, ${String(git.behind)} behind ${remote} (diverged)${asOf}`;
	}
	if (git.ahead > 0) return `${String(git.ahead)} ahead of ${remote}${asOf}`;
	if (git.behind > 0) {
		return pinned
			? `pinned commit is behind ${remote} by ${String(git.behind)}${asOf}`
			: `${String(git.behind)} behind ${remote}${asOf}`;
	}
	return `up to date with ${remote}${asOf}`;
};

/**
 * Where the checkout is when that is not simply "on the branch it follows": on another branch, or (a clone) detached. A
 * submodule is normally detached at its pin, which says nothing; one off its pin is told by `HEAD is not on the pinned
 * commit`.
 */
const position = (report: CheckoutReport, git: CheckoutGit): string | undefined => {
	if (Option.isSome(git.branch)) {
		return git.following !== "" && git.branch.value !== git.following
			? `on branch ${short(git.branch.value)} (follows ${short(git.following)})`
			: undefined;
	}
	return (report.kind !== "submodule" || Option.isNone(git.pin)) && git.head !== ""
		? `detached at ${oneLine(git.head).slice(0, 7)}`
		: undefined;
};

/** Git was not run in the checkout, because its own config holds a key okfit refuses: nothing but the key names is known. */
const unreadGit = (git: CheckoutGit): boolean => git.head === "" && !git.fetched && git.localConfig.length > 0;

/** The state of a present checkout in words, from what git reported. */
const presentWords = (report: CheckoutReport, git: CheckoutGit): string => {
	// The user keeps a `path` checkout and its git config, so there is nothing to report as wrong with it.
	if (unreadGit(git)) return report.kind === "path" ? "present" : "present, git state not read";
	const where = position(report, git);
	const parts: Array<string> = [
		"present",
		...(where === undefined ? [] : [where]),
		// A checkout with no commit has nothing to compare, whatever it follows.
		git.head === "" ? "no commits yet" : comparison(git, report.kind === "submodule"),
	];
	if (Option.exists(git.pin, (pin) => pin.moved)) parts.push("HEAD is not on the pinned commit");
	if (Option.exists(git.pin, (pin) => pin.staged === true)) parts.push("new pin staged, not committed");
	if (git.dirty) {
		parts.push(
			git.dirtyPaths !== undefined && git.dirtyPaths.length > 0
				? `uncommitted changes: ${listed(git.dirtyPaths)}`
				: "uncommitted changes",
		);
	}
	if (Option.isSome(git.operation)) parts.push(`${oneLine(git.operation.value)} in progress`);
	return parts.join(", ");
};

/** The indented state line (and, for an `unavailable` checkout, what is on disk) of one report. */
const stateLines = (report: CheckoutReport): ReadonlyArray<string> => {
	const detail = Option.match(report.detail, { onNone: () => undefined, onSome: oneLine });
	switch (report.state) {
		case "missing":
			return ["missing"];
		case "present":
			return Option.match(report.git, {
				onNone: () => ["present"],
				onSome: (git) => [presentWords(report, git)],
			});
		case "unmanaged-directory":
			return [
				report.fileInTheWay === true
					? `a file is in the way at ${oneLine(report.path)}`
					: report.worktreeElsewhere === true
						? "not the top of a work tree of its own (its git directory points at a work tree elsewhere)"
						: report.unusableGit === true
							? "not a repository git can use (it has a .git that git cannot use)"
							: "not a repository of its own (plain directory)",
			];
		case "invalid":
			return [`invalid: ${detail ?? REASON_WORDS.invalid}`];
		case "unavailable":
			return [
				// git's line is the outcome line's; the state line says only that the checkout could not be reached.
				"unavailable",
				...Option.match(report.git, { onNone: () => [], onSome: (git) => [`on disk: ${presentWords(report, git)}`] }),
			];
	}
};

/** Lines about the git checkout itself that are not part of its state: nested submodules, config, remote, follow. */
const noteLines = (report: CheckoutReport, mode: BundlesMode): ReadonlyArray<string> => {
	const lines: Array<string> = [];
	if (Option.isSome(report.git)) {
		const git = report.git.value;
		// `mount` and `update` say it in their own outcome line; the list says it here.
		if (mode === "list" && git.notInitialized === true) {
			lines.push(
				`mount will skip it: ${git.unregistered === true ? UNREGISTERED_WORDS : REASON_WORDS["not-initialized"]}`,
			);
		}
		if (git.fetchProblem !== undefined) {
			lines.push(`could not reach the remote: ${oneLine(git.fetchProblem)} (counts are as last fetched)`);
		}
		if (git.nestedSubmodules !== undefined && git.nestedSubmodules.length > 0) {
			lines.push(
				`nested submodules out of step with their recorded commit (never touched): ${listed(git.nestedSubmodules)}`,
			);
		}
		if (git.localConfig.length > 0 && report.kind !== "path")
			lines.push(`git config okfit cannot vouch for: ${listed(git.localConfig)}`);
		if (Option.isSome(git.urlMismatch)) {
			lines.push(
				git.urlMismatch.value === ""
					? "no origin remote"
					: `wired to ${oneLine(git.urlMismatch.value)}, not the declared remote`,
			);
		}
	}
	if (Option.isSome(report.leftoverModule)) {
		lines.push(
			`leftover git directory: ${oneLine(report.leftoverModule.value)} (remove it, or run git submodule update --init by hand)`,
		);
	}
	if (Option.isSome(report.git) && report.git.value.followProblem !== undefined) {
		lines.push(`cannot follow: ${oneLine(report.git.value.followProblem)}`);
	}
	return lines;
};

/** The bundles line: each bundle the checkout contributes, as the set now says. */
const bundlesLine = (report: CheckoutReport): ReadonlyArray<string> =>
	report.bundlesProblem !== undefined
		? [`bundles: could not be read: ${oneLine(report.bundlesProblem)}`]
		: report.bundles.length === 0
			? report.noBundles === undefined
				? []
				: [`bundles: none: ${oneLine(report.noBundles)}`]
			: [
					// A private checkout says so on its own line, and every bundle in it is private with it.
					`bundles: ${report.bundles.map((bundle) => `${oneLine(bundle.name)} (${BUNDLE_STATE_WORDS[bundle.state]}${bundle.private === true && report.private !== true ? ", private" : ""})`).join(", ")}`,
				];

/** The words for a repository at a submodule's path that the project does not register: said once, here. */
const UNREGISTERED_WORDS = "a repository is already at the path and the project does not register it as a submodule";

/** Whether the report's repository sits at a path the project does not register as a submodule. */
const unregistered = (report: CheckoutReport): boolean => Option.exists(report.git, (git) => git.unregistered === true);

/** A reason in words; a checkout that is not mounted is told what makes it. */
const reasonWords = (reason: BundlesReason, name: string, report: CheckoutReport): string =>
	reason === "not-initialized" && unregistered(report)
		? UNREGISTERED_WORDS
		: reason === "not-mounted"
			? `${REASON_WORDS[reason]} (run okfit bundles mount ${name})`
			: reason === "not-a-repository" && report.fileInTheWay === true
				? `a file is in the way at ${oneLine(report.path)}`
				: reason === "not-a-repository" && report.worktreeElsewhere === true
					? "its git directory points at a work tree elsewhere"
					: reason === "not-a-repository" && report.unusableGit === true
						? "it has a .git that git cannot use"
						: REASON_WORDS[reason];

/** The most code points of an error text with no git line in it that a human line carries. */
const ERROR_WIDTH = 300;

/** `text` cut to `limit` code points with an ellipsis (by code point: a UTF-16 cut could split an astral character). */
const capped = (text: string, limit: number): string => {
	const points = Array.from(text);
	return points.length > limit ? `${points.slice(0, limit - 1).join("")}\u2026` : text;
};

/**
 * What a git failure says for a person: git's own `fatal:`, `error:`, `remote:` and `ssh:` lines, without the command
 * line the engine's message starts with (hundreds of characters of arguments and paths). The raw text is split on line
 * breaks first, and only what follows the message's own ` failed (exit N): ` marker on the first line counts there, so
 * a `fatal:` inside a path on the command line is never read as git's. The joined lines are cut at {@link ERROR_WIDTH}
 * code points; with no such line the whole text is kept, cut the same way. The JSON envelope carries the text whole.
 */
const gitSaid = (text: string): string => {
	const [first = "", ...rest] = text.split(/\r?\n/);
	const marker = /\sfailed \(exit \d+\): ?/.exec(first);
	const said = [marker === null ? first : first.slice(marker.index + marker[0].length), ...rest]
		.map((line) => line.trim())
		.filter((line) => /^(?:fatal|error|remote|ssh): /.test(line))
		.map(oneLine);
	return capped(said.length > 0 ? said.join(" ") : oneLine(text), ERROR_WIDTH);
};

/** A git failure on one checkout (the others still ran): what git said, on one line. */
const failedLine = (report: CheckoutReport): string | undefined =>
	Option.isSome(report.error) ? `failed ${oneLine(report.name)}: ${gitSaid(report.error.value)}` : undefined;

/** What `mount` or `update` did to one checkout, or `undefined` when nothing was asked of it (the list). */
const outcomeLine = (report: CheckoutReport): string | undefined => {
	const name = oneLine(report.name);
	const detail = Option.match(report.detail, { onNone: () => undefined, onSome: oneLine });
	// A git failure with no action is the whole outcome; one beside an action (the re-read after the write failed) follows it.
	if (Option.isSome(report.error) && Option.isNone(report.action)) return failedLine(report);
	if (Option.isSome(report.action)) {
		switch (report.action.value) {
			case "added":
				return `mounted ${name} (added)`;
			case "initialized":
				return `mounted ${name} (initialized)`;
			case "cloned":
				return `cloned ${name}`;
			case "fast-forwarded":
				return `updated ${name} (fast-forwarded)`;
			case "pinned":
				return `updated ${name} (pin moved; staged, not committed)`;
			case "unchanged":
				return `unchanged ${name}`;
			case "skipped": {
				const why = Option.match(report.reason, {
					onNone: () => "left alone",
					onSome: (reason) => reasonWords(reason, name, report),
				});
				return `skipped ${name}: ${why}${detail === undefined ? "" : ` (${detail})`}`;
			}
			case "unavailable":
				return detail === undefined ? `unavailable ${name}` : `unavailable ${name}: ${detail}`;
		}
	}
	// No action: the engine never asked git to write (an unmanaged or invalid checkout).
	return Option.match(report.reason, {
		onNone: () => undefined,
		onSome: (reason) =>
			`skipped ${name}: ${reasonWords(reason, name, report)}${detail === undefined ? "" : ` (${detail})`}`,
	});
};

/** The first line of a block: who the checkout is and where it lives. */
const headerLine = (report: CheckoutReport): string => {
	const where = Option.match(report.resolvedPath, {
		onNone: () => oneLine(report.path),
		onSome: (resolved) => `${oneLine(report.path)} → ${oneLine(resolved)}`,
	});
	return [
		oneLine(report.name),
		oneLine(report.repo),
		where,
		report.kind,
		report.access,
		...(report.private === true ? ["(private)"] : []),
		...(report.declaredIn === "local" ? ["(local config)"] : []),
		...(report.managed ? [] : ["(not managed by okfit)"]),
	].join("  ");
};

/**
 * The human half of `okfit bundles`, `bundles mount` and `bundles update`: one block per checkout in the order given,
 * each `mount` or `update` block starting with what was done, then who the checkout is, its state in words, anything
 * else git said, the bundles it contributes and its purpose. Every string that came from config, git or the checkout is
 * drawn on one line.
 *
 * @internal
 */
export const humanBundles = (reports: ReadonlyArray<CheckoutReport>, options: { readonly mode: BundlesMode }) => {
	if (reports.length === 0) return ["no checkouts declared"];
	return reports.flatMap((report): ReadonlyArray<string> => {
		// The list asks nothing of a checkout, but a git failure on one (a fetch that failed) is still said above its row.
		const outcome = options.mode === "list" ? failedLine(report) : outcomeLine(report);
		const alongside = options.mode !== "list" && Option.isSome(report.action) ? failedLine(report) : undefined;
		return [
			...(outcome === undefined ? [] : [outcome]),
			...(alongside === undefined ? [] : [alongside]),
			headerLine(report),
			...[
				...stateLines(report),
				...noteLines(report, options.mode),
				...bundlesLine(report),
				...Option.match(report.purpose, { onNone: () => [], onSome: (purpose) => [`purpose: ${oneLine(purpose)}`] }),
			].map((text) => `  ${text}`),
		];
	});
};
