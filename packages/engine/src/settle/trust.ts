import { Git } from "@effected/git";
import { Effect, Option } from "effect";
import type { MountGitError } from "../mounts/plumbing.js";
import { failWith, inCheckout } from "../submit/edits.js";
import type { InFlightEntry, InFlightFile, RetiredCommit } from "../submit/inflight.js";
import { LOCAL_BRANCH } from "../submit/publish.js";
import type { SettleJob } from "./change.js";

/**
 * The part of a settle job a trust read needs.
 *
 * @internal
 */
export type TrustJob = Pick<SettleJob, "checkout" | "dir">;

const LOCAL_REF = `refs/heads/${LOCAL_BRANCH}`;

/**
 * The ids of `commits` reachable from `tip` (an object id or a full ref).
 *
 * @remarks
 * An id the checkout has no object for, or whose object is not a commit, is not held; `""` is skipped. A git read that
 * fails is a typed failure (`record-trust`), never "not held": record items are removed on that answer.
 *
 * @internal
 */
export const heldBy = (
	job: TrustJob,
	commits: ReadonlyArray<string>,
	tip: string,
): Effect.Effect<ReadonlySet<string>, MountGitError, Git> => {
	const ids = new Set(commits.filter((commit) => commit !== ""));
	if (ids.size === 0) return Effect.succeed(new Set());
	return Effect.gen(function* () {
		const git = yield* Git;
		const held = new Set<string>();
		for (const id of ids) {
			const info = yield* git.objectInfo(job.dir, id);
			if (!Option.exists(info, (found) => found.type === "commit")) continue;
			const base = yield* git.mergeBaseOption(job.dir, id, tip);
			if (Option.contains(base, id)) held.add(id);
		}
		return held;
	}).pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "record-trust")));
};

/**
 * The record's local commit ids (entries, retired, built) reachable from `HEAD` or `refs/heads/okf/local`. Fails as
 * {@link heldBy} does.
 *
 * @internal
 */
export const readHeld = (job: TrustJob, file: InFlightFile): Effect.Effect<ReadonlySet<string>, MountGitError, Git> =>
	Effect.gen(function* () {
		const git = yield* Git;
		const commits = [
			...file.entries.map((entry) => entry.localCommit),
			...file.retired.map((item) => item.commit),
			...file.built,
		];
		const inHead = yield* heldBy(job, commits, "HEAD");
		const rest = commits.filter((commit) => commit !== "" && !inHead.has(commit));
		if (rest.length === 0) return inHead;
		const local = yield* git
			.refExists(job.dir, LOCAL_REF)
			.pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "record-trust")));
		return local ? new Set([...inHead, ...(yield* heldBy(job, rest, LOCAL_REF))]) : inHead;
	});

/**
 * What the record's retired commits are, by {@link splitRetired}.
 *
 * @internal
 */
export interface RetiredSplit {
	/** An entry of the topic has no local commit and a recorded pushed one: an unfinished move. */
	readonly unfinished: ReadonlyArray<RetiredCommit>;
	/** No such entry, and the commit is held. */
	readonly orphans: ReadonlyArray<RetiredCommit>;
	/** No such entry, and the commit is not held: leaves the record. */
	readonly gone: ReadonlyArray<RetiredCommit>;
}

/** Whether an entry's change is only its pushed commit: what a move still to be finished leaves. */
const awaitsMove = (entry: InFlightEntry): boolean => entry.localCommit === "" && Option.isSome(entry.pushedCommit);

/**
 * Splits the record's retired commits, given the ids {@link readHeld} answered. An unfinished one is kept whether held
 * or not: after a stop between a move's switch and its record write `HEAD` no longer has it, and it still names the
 * change the next run finishes with.
 *
 * @internal
 */
export const splitRetired = (file: InFlightFile, held: ReadonlySet<string>): RetiredSplit => {
	const waiting = new Set(file.entries.filter(awaitsMove).map((entry) => entry.topic));
	const settled = file.retired.filter((item) => !waiting.has(item.topic));
	return {
		unfinished: file.retired.filter((item) => waiting.has(item.topic)),
		orphans: settled.filter((item) => held.has(item.commit)),
		gone: settled.filter((item) => !held.has(item.commit)),
	};
};

/**
 * Whether `lines` are all whole lines of the message's last paragraph, the trailer block (never the title or the body,
 * and never a substring of a line).
 *
 * @internal
 */
export const hasTrailers = (message: string, lines: ReadonlyArray<string>): boolean => {
	const paragraphs = message.replace(/\s+$/, "").split(/\r?\n[ \t]*\r?\n/);
	if (paragraphs.length < 2) return false;
	const trailers = (paragraphs.at(-1) ?? "").split(/\r?\n/);
	return lines.every((line) => trailers.includes(line));
};

/**
 * The indexes of the entries whose `localCommit` is neither in `held` ({@link readHeld}) nor a commit okfit made for
 * that topic and branch, told by both trailers of the commit's own bytes.
 *
 * @remarks
 * An id that names no object, no commit, or bytes that do not hash to it is not okfit's own; any other git failure is a
 * typed failure (`record-trust`), never an answer.
 *
 * @internal
 */
export const untrustedIndexes = (
	job: TrustJob,
	file: InFlightFile,
	held: ReadonlySet<string>,
): Effect.Effect<ReadonlySet<number>, MountGitError, Git> =>
	Effect.gen(function* () {
		const git = yield* Git;
		const untrusted = new Set<number>();
		for (const [index, entry] of file.entries.entries()) {
			if (entry.localCommit === "" || held.has(entry.localCommit)) continue;
			const object = yield* git
				.readObject(job.dir, entry.localCommit)
				.pipe(Effect.catchTag("ObjectHashMismatchError", () => Effect.succeedNone));
			const own = Option.exists(object, ({ type, text }) => {
				const split = type === "commit" ? text.indexOf("\n\n") : -1;
				const trailers = [`Okfit-Topic: ${entry.topic}`, `Okfit-Branch: ${entry.branch}`];
				return split !== -1 && hasTrailers(text.slice(split + 2), trailers);
			});
			if (!own) untrusted.add(index);
		}
		return untrusted;
	}).pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "record-trust")));
