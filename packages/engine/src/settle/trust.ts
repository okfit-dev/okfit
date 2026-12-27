import { Git } from "@effected/git";
import { Effect, Option } from "effect";
import type { MountGitError } from "../mounts/plumbing.js";
import { OBJECT_ID, bundleRootsOf, failWith, inCheckout, isGenerated } from "../submit/edits.js";
import type { InFlightEntry, InFlightFile, RetiredCommit } from "../submit/inflight.js";
import { LOCAL_BRANCH } from "../submit/policy.js";
import type { SettleJob } from "./change.js";
import { REASONS } from "./outcome.js";

/**
 * The part of a settle job a trust read needs.
 *
 * @internal
 */
export type TrustJob = Pick<SettleJob, "checkout" | "dir">;

const LOCAL_REF = `refs/heads/${LOCAL_BRANCH}`;

/**
 * Commits as a message names them: 12 characters each, at most five, then how many more.
 *
 * @internal
 */
export const shownCommits = (commits: ReadonlyArray<string>): string => {
	const named = commits.slice(0, 5).map((commit) => commit.slice(0, 12));
	const more = commits.length - named.length;
	return `${named.join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
};

/**
 * The local commit of the latest submitted entry that has one (an object id): the checkout as okfit last left it, which
 * a refusal over commits okfit did not record may offer to go back to.
 *
 * @internal
 */
export const latestLocal = (entries: ReadonlyArray<InFlightEntry>): string | undefined =>
	entries
		.filter((entry) => OBJECT_ID.test(entry.localCommit))
		.sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))
		.at(-1)?.localCommit;

/**
 * The first of `candidates` a branch may go back to: its commits beyond `base` are all in `known`, and hold every one
 * of `must`. None when no candidate does; one whose range cannot be read does not. The caller opens the `inCheckout`
 * scope.
 *
 * @internal
 */
export const cleanTip = (
	dir: string,
	base: string,
	candidates: ReadonlyArray<string>,
	known: ReadonlySet<string>,
	must: ReadonlyArray<string>,
): Effect.Effect<Option.Option<string>, never, Git> =>
	Effect.gen(function* () {
		const git = yield* Git;
		for (const tip of new Set(candidates)) {
			const range = yield* git.revList(dir, `${base}..${tip}`).pipe(Effect.option);
			const clean = Option.exists(
				range,
				(commits) => commits.every((commit) => known.has(commit)) && must.every((commit) => commits.includes(commit)),
			);
			if (clean) return Option.some(tip);
		}
		return Option.none();
	});

/**
 * The local commits of entries in flight as a refusal names them: "the local commit of <topic> (<id>), still in flight".
 *
 * @internal
 */
export const inFlightCommits = (entries: ReadonlyArray<{ readonly shown: string; readonly commit: string }>): string =>
	`the local commit${entries.length === 1 ? "" : "s"} of ${entries.map(({ shown, commit }) => `${shown} (${commit.slice(0, 12)})`).join(", ")}, still in flight`;

/** {@link heldBy}'s read, for a caller that opens the `inCheckout` scope and maps the failure. */
const heldIn = (dir: string, commits: ReadonlyArray<string>, tip: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const held = new Set<string>();
		for (const id of new Set(commits.filter((commit) => commit !== ""))) {
			const info = yield* git.objectInfo(dir, id);
			if (!Option.exists(info, (found) => found.type === "commit")) continue;
			const base = yield* git.mergeBaseOption(dir, id, tip);
			if (Option.contains(base, id)) held.add(id);
		}
		return held;
	});

/** The ids of `commits` reachable from `HEAD` or `okf/local`, as {@link heldIn} reads them. */
const heldAnywhere = (dir: string, commits: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const inHead = yield* heldIn(dir, commits, "HEAD");
		const rest = commits.filter((commit) => commit !== "" && !inHead.has(commit));
		if (rest.length === 0 || !(yield* git.refExists(dir, LOCAL_REF))) return inHead;
		return new Set([...inHead, ...(yield* heldIn(dir, rest, LOCAL_REF))]);
	});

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
): Effect.Effect<ReadonlySet<string>, MountGitError, Git> =>
	heldIn(job.dir, commits, tip).pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "record-trust")));

/**
 * The record's local commit ids (entries, retired, built) reachable from `HEAD` or `refs/heads/okf/local`. Fails as
 * {@link heldBy} does.
 *
 * @internal
 */
export const readHeld = (job: TrustJob, file: InFlightFile): Effect.Effect<ReadonlySet<string>, MountGitError, Git> =>
	heldAnywhere(job.dir, [
		...file.entries.map((entry) => entry.localCommit),
		...file.retired.map((item) => item.commit),
		...file.built,
	]).pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "record-trust")));

/**
 * Whether `HEAD` or `okf/local` holds `commit` and the followed branch (`job.base`) does not: a checkout move that keeps
 * no entry for it leaves it on no branch. Fails as {@link heldBy} does.
 *
 * @internal
 */
export const heldBeyondBase = (
	job: TrustJob & Pick<SettleJob, "base">,
	commit: string,
): Effect.Effect<boolean, MountGitError, Git> =>
	Effect.gen(function* () {
		if (!(yield* heldAnywhere(job.dir, [commit])).has(commit)) return false;
		return !(yield* heldIn(job.dir, [commit], job.base)).has(commit);
	}).pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "record-trust")));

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

/**
 * Whether an entry's change is only its pushed commit: what a move still to be finished leaves.
 *
 * @internal
 */
export const awaitsMove = (entry: InFlightEntry): boolean =>
	entry.localCommit === "" && Option.isSome(entry.pushedCommit);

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
 * The `built` ids that leave the record: those not in `held` ({@link readHeld}), and only while the checkout is on
 * `okf/local` (`at.onLocal`) with no unfinished move (`at.unfinished`). At any other time an id not held may still be
 * the only name of a commit okfit made, so none leaves.
 *
 * @internal
 */
export const goneBuilt = (
	file: InFlightFile,
	held: ReadonlySet<string>,
	at: { readonly onLocal: boolean; readonly unfinished: boolean },
): ReadonlyArray<string> => (at.onLocal && !at.unfinished ? file.built.filter((commit) => !held.has(commit)) : []);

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
 * Whether a commit's raw text has one time for author and committer, which one `git commit` gives. An amend or a rebase
 * keeps the message and the author's time but sets the committer's, so a message alone would pass an edited commit. An
 * amend that also resets the author's time (`--reset-author`), or one in the same second as the commit, still passes.
 *
 * @internal
 */
export const isUnamended = (text: string): boolean => {
	const [header = ""] = text.split("\n\n", 1);
	const [author, committer] = [/^author .*> (\d+ [+-]\d+)$/m, /^committer .*> (\d+ [+-]\d+)$/m].map(
		(line) => line.exec(header)?.[1],
	);
	return author !== undefined && author === committer;
};

const TOPIC_TRAILER = "Okfit-Topic: ";

/** The trailers every local commit okfit makes for `entry` carries. */
const trailersOf = (entry: InFlightEntry) => [`${TOPIC_TRAILER}${entry.topic}`, `Okfit-Branch: ${entry.branch}`];

/**
 * Whether a commit's raw text carries all of `trailers` ({@link hasTrailers} on its message).
 *
 * @internal
 */
export const carries = (text: string, trailers: ReadonlyArray<string>): boolean => {
	const split = text.indexOf("\n\n");
	return split !== -1 && hasTrailers(text.slice(split + 2), trailers);
};

/** Whether a commit's raw text carries both trailers of `entry`: what every local commit okfit makes for it does. */
const madeFor = (text: string, entry: InFlightEntry): boolean => carries(text, trailersOf(entry));

/**
 * Whether a commit's raw text reads as one okfit made for one of `entries`, local or pushed: it carries the topic's
 * trailer and was not amended ({@link isUnamended}, with its gaps).
 *
 * @internal
 */
export const madeEarlier = (text: string, entries: ReadonlyArray<InFlightEntry>): boolean =>
	isUnamended(text) && entries.some(({ topic }) => carries(text, [`${TOPIC_TRAILER}${topic}`]));

/** {@link okfitMade}'s read, for a caller that opens the `inCheckout` scope and maps the failure. */
const madeIn = (dir: string, entry: InFlightEntry, commit: string, made = madeFor) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const object = yield* git
			.readObject(dir, commit)
			.pipe(Effect.catchTag("ObjectHashMismatchError", () => Effect.succeedNone));
		return Option.exists(object, ({ type, text }) => type === "commit" && made(text, entry));
	});

/**
 * Whether a settle could put the entry's local commit back once the checkout has lost it: only one okfit made for it
 * ({@link okfitMade}), since any other is then not trusted. A git failure stays one, never "no": that answer tells the
 * user to drop the entry. The caller opens the `inCheckout` scope and maps the failure.
 *
 * @internal
 */
export const comesBack = (dir: string, entry: InFlightEntry) => madeIn(dir, entry, entry.localCommit);

/**
 * The topic the trailer block of a commit's raw text names, or `""`.
 *
 * @internal
 */
export const topicIn = (text: string): string => {
	const line = text
		.replace(/\s+$/, "")
		.split(/\r?\n/)
		.findLast((each) => each.startsWith(TOPIC_TRAILER));
	return line !== undefined && carries(text, [line]) ? line.slice(TOPIC_TRAILER.length) : "";
};

/**
 * The held `built` commits no entry accounts for, each with the topic its trailers name (`""` when they name none): a
 * checkout move would leave such a commit out of `HEAD` with its change saved nowhere, so they are treated as retired
 * commits whose entry is gone.
 *
 * @remarks
 * An entry accounts for its own `localCommit`, and for a commit carrying both its trailers (its rebuilt copy) while it
 * has a local commit, is `open`, or has an unfinished move: a finish stopped after its switch leaves such a copy. Fails
 * as {@link heldBy} does.
 *
 * @internal
 */
export const strandedBuilt = (
	job: TrustJob,
	file: InFlightFile,
	held: ReadonlySet<string>,
): Effect.Effect<ReadonlyArray<RetiredCommit>, MountGitError, Git> => {
	const named = new Set([
		...file.entries.map((entry) => entry.localCommit),
		...file.retired.map((item) => item.commit),
	]);
	const loose = [...new Set(file.built)].filter((commit) => held.has(commit) && !named.has(commit));
	if (loose.length === 0) return Effect.succeed([]);
	const unfinished = new Set(splitRetired(file, held).unfinished.map((item) => item.topic));
	const owners = file.entries.filter(
		(entry) => entry.localCommit !== "" || entry.state === "open" || (awaitsMove(entry) && unfinished.has(entry.topic)),
	);
	return Effect.gen(function* () {
		const git = yield* Git;
		const stranded: Array<RetiredCommit> = [];
		for (const commit of loose) {
			const object = yield* git
				.readObject(job.dir, commit)
				.pipe(Effect.catchTag("ObjectHashMismatchError", () => Effect.succeedNone));
			const text = Option.match(object, { onNone: () => "", onSome: (found) => found.text });
			if (!owners.some((entry) => madeFor(text, entry))) stranded.push({ topic: topicIn(text), commit });
		}
		return stranded;
	}).pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "record-trust")));
};

/**
 * The commits the checkout holds, retired or `built`, whose entry is gone: each holds every checkout move back. Asks git.
 * Fails as {@link heldBy} does.
 *
 * @internal
 */
export const orphansHeld = (
	job: TrustJob,
	file: InFlightFile,
): Effect.Effect<ReadonlyArray<RetiredCommit>, MountGitError, Git> =>
	Effect.gen(function* () {
		const held = yield* readHeld(job, file);
		return [...splitRetired(file, held).orphans, ...(yield* strandedBuilt(job, file, held))];
	});

/**
 * Why a retired commit still holds the checkout back: `REASONS.unfinished` (a move to finish), `REASONS.orphanCommit`
 * (a held commit, retired or `built`, whose entry is gone), or none. No git call when the record names neither kind.
 * Fails as {@link heldBy} does.
 *
 * @internal
 */
export const retiredLeft = (
	job: TrustJob,
	file: InFlightFile,
): Effect.Effect<Option.Option<string>, MountGitError, Git> =>
	Effect.gen(function* () {
		if (file.retired.length === 0 && file.built.length === 0) return Option.none();
		// Unfinished whether held or not, so no commit is read for it.
		if (splitRetired(file, new Set()).unfinished.length > 0) return Option.some(REASONS.unfinished);
		return (yield* orphansHeld(job, file)).length > 0 ? Option.some(REASONS.orphanCommit) : Option.none();
	});

/**
 * Whether `commit` can be read and carries both of the entry's trailers, held or not.
 *
 * @remarks
 * An id that names no object, no commit, or bytes that do not hash to it is not okfit's own; any other git failure is a
 * typed failure (`record-trust`), never an answer.
 *
 * @internal
 */
export const okfitMade = (
	job: TrustJob,
	entry: InFlightEntry,
	commit: string,
): Effect.Effect<boolean, MountGitError, Git> =>
	madeIn(job.dir, entry, commit).pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "record-trust")));

/**
 * Whether `commit` can be read and carries at least one of the entry's two trailers: shows whose commit it is when the
 * recorded topic or branch is damaged, but is weaker than {@link okfitMade} and never stands in for it. Fails as that
 * does.
 *
 * @internal
 */
export const namesEntry = (
	job: TrustJob,
	entry: InFlightEntry,
	commit: string,
): Effect.Effect<boolean, MountGitError, Git> =>
	madeIn(job.dir, entry, commit, (text) => trailersOf(entry).some((line) => carries(text, [line]))).pipe(
		inCheckout,
		Effect.mapError(failWith(job.checkout, job.dir, "", "record-trust")),
	);

/**
 * The indexes of the entries whose `localCommit` is neither in `held` ({@link readHeld}) nor a commit okfit made for
 * that topic and branch, told by both trailers of the commit's own bytes. Fails as {@link okfitMade} does.
 *
 * @internal
 */
export const untrustedIndexes = (
	job: TrustJob,
	file: InFlightFile,
	held: ReadonlySet<string>,
): Effect.Effect<ReadonlySet<number>, MountGitError, Git> =>
	Effect.gen(function* () {
		const untrusted = new Set<number>();
		for (const [index, entry] of file.entries.entries()) {
			if (entry.localCommit === "" || held.has(entry.localCommit)) continue;
			if (!(yield* madeIn(job.dir, entry, entry.localCommit))) untrusted.add(index);
		}
		return untrusted;
	}).pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "record-trust")));

/**
 * What {@link readAdoption} found.
 *
 * @internal
 */
export interface Adoption {
	/** The entries with the one commit okfit made for each: `updateAll`'s argument. */
	readonly adopted: ReadonlyArray<readonly [index: number, entry: InFlightEntry]>;
	/** Entries okfit made several commits for: nothing may move, push or be written. */
	readonly ambiguous: ReadonlyArray<{ readonly index: number; readonly message: string }>;
}

const NO_ADOPTION: Adoption = { adopted: [], ambiguous: [] };

const ambiguousMessage = (commits: ReadonlyArray<string>): string =>
	`the checkout holds ${commits.length} commits okfit made for this entry (${commits.map((id) => id.slice(0, 12)).join(", ")}) and the record names none of them, so okfit will not choose; save them on a branch of your own, switch to the followed branch, delete okf/local, then run it again`;

/** A commit's first parent, from its raw text: the header lines before the first blank one. */
const firstParent = (text: string): Option.Option<string> =>
	Option.fromNullishOr(
		text
			.split("\n\n", 1)[0]
			?.split("\n")
			.find((line) => line.startsWith("parent "))
			?.slice("parent ".length),
	);

/** What a commit makes of each path it changes against its first parent: `<mode> <blob>`, or `""` for a removal. */
type Change = ReadonlyMap<string, string>;

const sameChange = (a: Change, b: Change): boolean =>
	a.size === b.size && [...a].every(([path, made]) => b.get(path) === made);

/**
 * The {@link Change} of `commit`, whose raw text is `text`, the generated files under `writable` left out; none when it
 * has no parent the object store holds. The caller opens the `inCheckout` scope.
 */
const changeOf = (dir: string, commit: string, text: string, writable: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const parent = Option.getOrUndefined(firstParent(text));
		if (parent === undefined || Option.isNone(yield* git.objectInfo(dir, parent))) return Option.none<Change>();
		const [after, before] = yield* Effect.all([git.lsTree(dir, commit), git.lsTree(dir, parent)]);
		const was = new Map(before.map((entry) => [entry.path, `${entry.mode} ${entry.oid}`]));
		const now = new Map(after.map((entry) => [entry.path, `${entry.mode} ${entry.oid}`]));
		return Option.some<Change>(
			new Map(
				[...new Set([...was.keys(), ...now.keys()])]
					.filter((path) => was.get(path) !== now.get(path) && !isGenerated(path, writable))
					.map((path) => [path, now.get(path) ?? ""]),
			),
		);
	});

/**
 * Which recorded entries lack the local commit okfit made for them: a run that stopped between its checkout move and
 * its record write made one and never wrote it down. Reads only; empty, with no git call, when no entry qualifies.
 *
 * @remarks
 * An entry qualifies when its commit was never recorded (`open`, no `localCommit`, no retired commit of its topic; a
 * Resolve leaves `needs-resolution`, so an entry whose edits are working changes after one does not), or is out of date
 * (its `localCommit` is held nowhere while `built` names commits). Its commit is one beyond `job.base` that `HEAD` or
 * `okf/local` holds and the record names for nothing else, whose trailers name the entry's topic and branch, and that is
 * in `built` or makes exactly the change its pushed commit makes: the same paths, each with the same mode and blob,
 * generated files aside. Trailers alone prove nothing: a commit the user amended keeps them. For an out-of-date entry
 * only a commit in `built` counts. Every git failure, an unreadable candidate included, is a typed failure (`adopt`).
 *
 * @internal
 */
export const readAdoption = (
	job: TrustJob & Pick<SettleJob, "base" | "set">,
	file: InFlightFile,
): Effect.Effect<Adoption, MountGitError, Git> => {
	const retiredTopics = new Set(file.retired.map((item) => item.topic));
	const unrecorded = (entry: InFlightEntry) =>
		entry.state === "open" && entry.localCommit === "" && !retiredTopics.has(entry.topic);
	const maybeStale = file.built.length === 0 ? [] : file.entries.filter((entry) => entry.localCommit !== "");
	if (maybeStale.length === 0 && !file.entries.some(unrecorded)) return Effect.succeed(NO_ADOPTION);
	return Effect.gen(function* () {
		const git = yield* Git;
		const { dir, base } = job;
		const held = yield* heldAnywhere(
			dir,
			maybeStale.map((entry) => entry.localCommit),
		);
		const wanting = [...file.entries.entries()].filter(
			([, entry]) => unrecorded(entry) || (maybeStale.includes(entry) && !held.has(entry.localCommit)),
		);
		if (wanting.length === 0) return NO_ADOPTION;

		const beyond = new Set(yield* git.revList(dir, `${base}..HEAD`));
		if (yield* git.refExists(dir, LOCAL_REF)) {
			for (const commit of yield* git.revList(dir, `${base}..${LOCAL_REF}`)) beyond.add(commit);
		}
		for (const entry of file.entries) beyond.delete(entry.localCommit);
		for (const item of file.retired) beyond.delete(item.commit);
		const candidates: Array<{ readonly commit: string; readonly text: string }> = [];
		for (const commit of beyond) {
			const object = yield* git.readObject(dir, commit);
			if (Option.isNone(object))
				return yield* Effect.fail({ message: "a commit the checkout holds could not be read" });
			candidates.push({ commit, text: object.value.text });
		}

		const built = new Set(file.built);
		const writable = bundleRootsOf(job.checkout, job.set, { writable: true });
		/** What the entry's pushed commit changes; none when it names no commit the object store holds, or a root one. */
		const pushedChange = (entry: InFlightEntry) =>
			Effect.gen(function* () {
				const pushed = Option.getOrUndefined(Option.filter(entry.pushedCommit, (id) => OBJECT_ID.test(id)));
				if (pushed === undefined) return Option.none<Change>();
				const object = yield* git.readObject(dir, pushed);
				return Option.isSome(object) && object.value.type === "commit"
					? yield* changeOf(dir, pushed, object.value.text, writable)
					: Option.none<Change>();
			});

		const adopted: Array<readonly [number, InFlightEntry]> = [];
		const ambiguous: Array<{ readonly index: number; readonly message: string }> = [];
		for (const [index, entry] of wanting) {
			const made = candidates.filter(({ text }) => madeFor(text, entry));
			const matches = made.filter(({ commit }) => built.has(commit)).map(({ commit }) => commit);
			const others = entry.localCommit === "" ? made.filter(({ commit }) => !built.has(commit)) : [];
			const wanted = others.length === 0 ? Option.none<Change>() : yield* pushedChange(entry);
			if (Option.isSome(wanted)) {
				for (const { commit, text } of others) {
					const change = yield* changeOf(dir, commit, text, writable);
					if (Option.exists(change, (found) => sameChange(found, wanted.value))) matches.push(commit);
				}
			}
			const [only] = matches;
			if (only === undefined) continue;
			if (matches.length === 1) adopted.push([index, { ...entry, localCommit: only }]);
			else ambiguous.push({ index, message: ambiguousMessage(matches) });
		}
		return { adopted, ambiguous };
	}).pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "adopt")));
};
