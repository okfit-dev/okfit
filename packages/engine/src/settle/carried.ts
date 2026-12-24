import { Git } from "@effected/git";
import { Effect, Option } from "effect";
import type { At } from "../submit/blobs.js";
import { plumb, treeWith } from "../submit/blobs.js";
import { inCheckout } from "../submit/edits.js";

/**
 * The ref that keeps the set-aside edits from git's garbage collection while a move is being made. Outside `refs/heads`,
 * so no branch list shows it and no branch push takes it, and under `refs/worktree`, so each linked worktree has its own.
 *
 * @internal
 */
export const CARRIED_REF = "refs/worktree/okfit/carried";

/** The whole message of the commit: what a reader takes a commit for the set-aside edits by, beside the ref. */
const MESSAGE =
	"okfit: working edits set aside while the checkout moves\n\nokfit never pushes this commit, and removes its ref once the edits are back.\n";

/** Who the commit is by: okfit itself, so that it can be made where the user has set no identity. */
const IDENTITY = {
	GIT_AUTHOR_NAME: "okfit",
	GIT_AUTHOR_EMAIL: "okfit@localhost",
	GIT_COMMITTER_NAME: "okfit",
	GIT_COMMITTER_EMAIL: "okfit@localhost",
};

/**
 * Makes the commit that holds the checkout's working edits: the tree of `head` with `edits` made to it, its parents
 * `head` and `onto`, the commit the move switches to. Unsigned. No hook runs, and the index, the files, the stash and
 * every ref stay as they are. The caller has written the blobs.
 *
 * @internal
 */
export const setAside = (dir: string, head: string, onto: string, edits: ReadonlyMap<string, At>) =>
	Effect.gen(function* () {
		const tree = yield* treeWith(dir, head, edits);
		const parents = onto === head ? ["-p", head] : ["-p", head, "-p", onto];
		return yield* plumb(dir, ["commit-tree", "--no-gpg-sign", ...parents, tree], MESSAGE);
	}).pipe(Git.withRunOptions({ env: IDENTITY }), inCheckout);

/** Points {@link CARRIED_REF} at `commit`. @internal */
export const pin = (dir: string, commit: string) =>
	plumb(dir, ["update-ref", "--no-deref", CARRIED_REF, commit]).pipe(inCheckout, Effect.asVoid);

/** Removes {@link CARRIED_REF}, if it is there. @internal */
export const unpin = (dir: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		if (yield* git.refExists(dir, CARRIED_REF)) yield* plumb(dir, ["update-ref", "--no-deref", "-d", CARRIED_REF]);
	}).pipe(inCheckout);

/** Set-aside edits read back: the commit, the `HEAD` they were made on and the commit the move switches to. */
export interface SetAside {
	readonly commit: string;
	readonly head: string;
	readonly onto: string;
}

/**
 * The edits set aside as `commit`; none unless it is a commit {@link setAside} made and {@link CARRIED_REF} still names
 * it: the record is a file, and must not be able to have any other commit's change written into the checkout.
 *
 * @internal
 */
export const readSetAside = (dir: string, commit: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		if (!(yield* git.refExists(dir, CARRIED_REF))) return Option.none<SetAside>();
		if ((yield* git.revParse(dir, CARRIED_REF)) !== commit) return Option.none<SetAside>();
		const object = yield* git
			.readObject(dir, commit)
			.pipe(Effect.catchTag("ObjectHashMismatchError", () => Effect.succeedNone));
		if (Option.isNone(object) || object.value.type !== "commit") return Option.none<SetAside>();
		const { text } = object.value;
		const split = text.indexOf("\n\n");
		if (text.slice(split + 2) !== MESSAGE) return Option.none<SetAside>();
		const [head, onto = head] = [...text.slice(0, split).matchAll(/^parent ([0-9a-f]+)$/gm)].map((found) => found[1]);
		return head === undefined || onto === undefined ? Option.none<SetAside>() : Option.some({ commit, head, onto });
	}).pipe(inCheckout);
