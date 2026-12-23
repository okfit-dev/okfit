import { confineByRegion } from "@effected/walker";
import type { FileSystem } from "effect";
import { Effect, Path, PlatformError } from "effect";
import { withinRoot } from "../validate/repository.js";

/**
 * A declared checkout whose directory resolved under the boundary rule: its name and the real path of its directory.
 *
 * @internal
 */
export interface KnownCheckout {
	readonly name: string;
	readonly real: string;
}

/**
 * A directory whose real path is already established under the boundary rule (the project root, a checkout, a bundle
 * root): a walk of a path lexically inside `path` starts at `real` instead of walking `path` again.
 *
 * @internal
 */
export interface BoundaryAnchor {
	readonly path: string;
	readonly real: string;
}

/**
 * Where a path lands under the boundary rule.
 *
 * - `resolved`: it exists; `real` is its real path and `within` the declared checkouts whose real directory contains
 *   it, outermost first.
 * - `absent`: a segment is missing (or a file is used as a directory, or a consumer link chain loops or dangles);
 *   `real` is the real path of the part that exists with the rest appended lexically, and `within` as above.
 * - `leaves`: containment in the declared checkout `checkout` cannot be shown, so nothing under `link` was read.
 *   `reason` `link`: `link` is a link stored inside the checkout that leads out of it or cannot be resolved;
 *   `unreadable`: `link` is a path inside the checkout the walk could not `lstat` (a permission failure, say).
 *
 * @internal
 */
export type Boundary =
	| { readonly _tag: "resolved"; readonly real: string; readonly within: ReadonlyArray<string> }
	| { readonly _tag: "absent"; readonly real: string; readonly within: ReadonlyArray<string> }
	| {
			readonly _tag: "leaves";
			readonly checkout: string;
			readonly link: string;
			readonly reason: "link" | "unreadable";
	  };

/**
 * A failure that means "there is nothing there" rather than "the disk could not be read".
 *
 * @internal
 */
export const isAbsence = (error: PlatformError.PlatformError): boolean =>
	error.reason._tag === "NotFound" || error.reason._tag === "BadResource";

/**
 * Resolves `target` (absolute) under the one checkout rule: a symbolic link that physically lives inside a declared
 * checkout may not lead outside that checkout; a link stored anywhere else belongs to the consumer and is followed.
 *
 * @remarks
 * The walk is the kit's `confineByRegion`, with the checkouts as its regions: each link belongs to the innermost checkout
 * whose directory holds it, by device and inode where the platform reports them, so no spelling of a path hides a checkout.
 * Every link on the way answers for itself: an outer checkout's link that passes through a link leaving an inner checkout is
 * refused for the inner one. The walk `lstat`s the target of a link it then refuses, and never reads, lists or opens it.
 * What this adds is okfit's reading of a refusal:
 *
 * - a checkout's link that leaves it, or cannot be resolved, is `leaves` (`link`), and a path in it that cannot be read is
 *   `leaves` (`unreadable`), so a checkout cannot fail a whole command by making its own content unreadable;
 * - a consumer's link chain that loops is `absent`, and a consumer's path that cannot be read propagates.
 *
 * `anchors` name directories whose real path is known already: a target inside one is walked from its real path. A
 * directory swapped for a link while a command runs is the exposure a single bundle has always had: the answer describes
 * the disk when it was walked.
 *
 * @internal
 */
export const resolveBoundary = (input: {
	readonly target: string;
	readonly anchors: ReadonlyArray<BoundaryAnchor>;
	readonly checkouts: ReadonlyArray<KnownCheckout>;
}): Effect.Effect<Boundary, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const anchor = input.anchors
			.filter((candidate) => withinRoot(candidate.path, input.target, path))
			.reduce<BoundaryAnchor | undefined>(
				(deepest, candidate) =>
					deepest === undefined || candidate.path.length > deepest.path.length ? candidate : deepest,
				undefined,
			);
		const target =
			anchor === undefined ? input.target : path.join(anchor.real, path.relative(anchor.path, input.target));
		return yield* confineByRegion(target, { regions: input.checkouts }).pipe(
			Effect.map(({ real, exists, within }): Boundary => ({ _tag: exists ? "resolved" : "absent", real, within })),
			Effect.catchTag("RegionEscapeError", (error): Effect.Effect<Boundary, PlatformError.PlatformError> => {
				if (error.region !== undefined) {
					const reason = error.reason === "unreadable" ? "unreadable" : "link";
					return Effect.succeed({ _tag: "leaves", checkout: error.region, link: error.link, reason });
				}
				return error.cause instanceof PlatformError.PlatformError
					? Effect.fail(error.cause)
					: Effect.succeed({ _tag: "absent", real: target, within: [] });
			}),
		);
	});

/**
 * The one text for a path the boundary rule refused, shared by the set's `bundle-config-invalid` finding and every
 * refusal that quotes it: `subject` is the bundle's name (for `directory` and `okfit.toml`) or the path (for `path`).
 *
 * @public
 */
export const escapeText = (input: {
	readonly subject: string;
	readonly what: "directory" | "okfit.toml" | "path";
	readonly checkout: string;
	readonly link: string;
	readonly reason: "link" | "unreadable";
	/** What the refusal means for the caller: a reader did not load it (default); a writer wrote nothing. */
	readonly outcome?: "not-loaded" | "not-written";
}): string => {
	const { subject, what, checkout, link, reason } = input;
	const outcome = input.outcome === "not-written" ? "nothing was written" : "it was not loaded";
	if (what === "path") {
		return reason === "link"
			? `${subject} goes through a link stored in checkout "${checkout}" that leaves the checkout (${link}), or one that cannot be resolved, so ${outcome}`
			: `${subject} goes through a path inside checkout "${checkout}" that cannot be read (${link}), so containment cannot be proved and ${outcome}`;
	}
	const head = `bundle "${subject}" of checkout "${checkout}"`;
	if (reason === "unreadable") {
		return what === "directory"
			? `${head}: its directory goes through a path inside the checkout that cannot be read (${link}), so containment cannot be proved and ${outcome}`
			: `${head}: its okfit.toml cannot be read (${link}), so ${outcome}`;
	}
	return what === "directory"
		? `${head}: its directory goes through a link that leaves the checkout (${link}), or one that cannot be resolved, so ${outcome}`
		: `${head}: its okfit.toml is a link that leaves the checkout or the bundle's directory (${link}), so ${outcome}`;
};
