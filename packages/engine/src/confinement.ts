import { AtomicFile } from "@effected/files";
import { confineReal } from "@effected/walker";
import type { LoadedBundle } from "@okfit/core";
import { Effect, Path } from "effect";

/**
 * OKF 0.3 section 3.2: a consumer does not follow a symbolic link out of the bundle. Whether the file `relative`
 * under `root` leaves `root` through a symbolic link, with no bundle loaded: `confineReal` answers on the whole
 * path, so a link at the file itself or at any directory above it that resolves outside `root`, or that dangles,
 * is an escape (the rule `Bundle.load` applies). A missing file is resolved from its real existing ancestor, so
 * it is not an escape inside `root` and is one under a directory that links out. A regular file under real
 * directories, and a link that stays inside `root`, are not escapes. The one implementation behind
 * {@link escapesBundle} and `okfit context`. It is a check, not a read: a read that must not follow a link out uses
 * core's `readConfinedBytes`.
 *
 * @public
 */
export const escapesRoot = Effect.fn("Confinement.escapesRoot")(function* (root: string, relative: string) {
	const path = yield* Path.Path;
	return yield* confineReal(root, path.join(root, relative)).pipe(
		Effect.match({ onFailure: () => true, onSuccess: () => false }),
	);
});

/**
 * Whether a reserved `index.md` or `log.md` of a loaded bundle escapes it (OKF 0.3 section 3.2). `Bundle.load`
 * records `symlink-escape` on a link that resolves outside the root and on a dangling one, and drops it, so a load
 * diagnostic answers first. {@link escapesRoot} decides every other case, a link that appeared after the load
 * included, at the file or at a directory above it. A reserved file that escapes is never read and never written, in any mode.
 *
 * @public
 */
export const escapesBundle = Effect.fn("Confinement.escapesBundle")(function* (bundle: LoadedBundle, relative: string) {
	if (bundle.diagnostics.some((entry) => entry.code === "symlink-escape" && entry.file === relative)) return true;
	return yield* escapesRoot(bundle.root, relative);
});

/**
 * What stands at `file` under `root` when a write to it is checked with the kit's own rule: the answer of
 * {@link classifyLink}.
 *
 * - `Confined`: no link at the file or at any directory below the root, so the write is not refused (the file may have
 *   changed since a refusal, or vanished).
 * - `Inside`: a link refuses the write, and the file's full real location stays under the root; `inside` is that
 *   location, root-relative with `/` separators, so a refusal can name where the link really leads.
 * - `Outside`: a link refuses the write and the file's full real location leaves the root, or cannot be resolved (a
 *   dangling link anywhere on the way, a link loop, a dangling link whose text leads back to itself): containment that
 *   cannot be proved is a link out.
 *
 * @public
 */
export type LinkClassification =
	| { readonly _tag: "Confined" }
	| { readonly _tag: "Inside"; readonly inside: string }
	| { readonly _tag: "Outside" };

/**
 * Classify what stands at `file` (bundle-relative) under `root`, to word a refusal: `AtomicFile.checkConfined` decides
 * WHETHER a write is refused (a link at the file or at any directory below the root), and its refusal says what kind
 * of refusal it is, in one call: `linkLeads` judges the file's FULL real path, never where the first refusing entry
 * leads (a link to a directory inside the bundle that itself holds a link out refuses at the first link, whose target is
 * inside, while the file really leaves the bundle), and `resolved`, else `wouldResolve`, is where it really is.
 *
 * @remarks
 * The rule: any dangling link on the way to `file`, at the file or at a directory above it and wherever its text points
 * (a directory link that stays inside the root included), makes the answer a link that leaves the bundle, because
 * nothing proves where a later write through it would land; so does a link that cannot be resolved at all (a loop).
 * This is the kit's own `linkLeads`, taken as it is.
 *
 * A filesystem failure of the check itself (an absent root) is on the error channel, as for `checkConfined`.
 *
 * @public
 */
export const classifyLink = Effect.fn("Confinement.classifyLink")(function* (root: string, file: string) {
	const path = yield* Path.Path;
	const confinement = yield* AtomicFile.checkConfined(path.join(root, file), { confineTo: root });
	if (confinement._tag === "Confined") {
		const confined: LinkClassification = { _tag: "Confined" };
		return confined;
	}
	// A refusal that says nothing about a link (`linkLeads` absent: the path is not under the root at all), or says it
	// leads out, is a link out: containment that cannot be shown is an escape.
	const location = confinement.linkLeads === "inside" ? (confinement.resolved ?? confinement.wouldResolve) : undefined;
	const relative = location === undefined ? undefined : path.relative(confinement.root, location);
	const classified: LinkClassification =
		relative === undefined || relative === "" || relative.split(path.sep)[0] === ".." || path.isAbsolute(relative)
			? { _tag: "Outside" }
			: { _tag: "Inside", inside: relative.split(path.sep).join("/") };
	return classified;
});
