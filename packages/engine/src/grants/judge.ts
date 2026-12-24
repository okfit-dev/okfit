import type { Path } from "effect";
import { untrustedLine } from "../render/plainLine.js";
import type { ProfileHeld } from "./held.js";
import { heldFor, ungrantedHold, unreadableHold } from "./held.js";
import type { GrantLookup } from "./reference.js";

/**
 * Whether a grant covers one profile as the loader read it: `held` is the hold when it does not, `matches` whether the digest
 * is the one recorded (`null` when the grant records none for it: absent, unreadable, environment, or a profile not pinned).
 *
 * @internal
 */
export interface Cover {
	readonly held: ProfileHeld | undefined;
	readonly matches: boolean | null;
}

/**
 * The key a manifest is pinned under: its real path relative to the granted root, `/`-separated; `undefined` when it does not
 * lie inside the root (a profile outside the repository cannot be pinned).
 *
 * @internal
 */
export const pinKeyOf = (root: string, manifestReal: string, path: Path.Path): string | undefined => {
	const relative = path.relative(root, manifestReal);
	if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
	return relative.split(path.sep).join("/");
};

/**
 * Judges `grant` against the profile at pin key `key` with revision `digest`, named `name` in the words of a hold (a
 * profile's name or, with `kind` `rules`, how a module of markdown rules is called: its pin key is its own path and `digest` that of its text). The rows of
 * the decision table the loader owns: no grant (rows 9 and 6, a defence for a scope built by hand), a pinned grant whose
 * digest differs or that does not pin the profile (row 10), and a grant that covers it (row 11).
 *
 * @internal
 */
export const judgeCover = (
	grant: GrantLookup,
	key: string | undefined,
	digest: string,
	name: string,
	kind: "profile" | "rules" = "profile",
): Cover => {
	const pinned = key === undefined ? undefined : grant.covers.get(key);
	const matches = grant.state === "granted" || grant.state === "track" ? pinned === digest : null;
	switch (grant.state) {
		case "environment":
		case "track":
			return { held: undefined, matches };
		case "unreadable":
			return { held: unreadableHold(grant), matches };
		case "absent":
			return { held: ungrantedHold(grant.root), matches };
		case "granted": {
			if (matches === true) return { held: undefined, matches };
			const shown = kind === "profile" ? `profile "${untrustedLine(name)}"` : untrustedLine(name);
			const [among, differs] =
				kind === "profile"
					? ["the profiles you granted", "its manifest or its code module differs"]
					: ["the code you granted", "the module differs"];
			return {
				held: heldFor(
					"grant-stale",
					pinned === undefined
						? `${shown} is not among ${among}; run \`okfit trust\` to review and allow it`
						: `${shown} changed since you granted it (${differs}); run \`okfit trust\` to review and allow it`,
				),
				matches,
			};
		}
	}
};
