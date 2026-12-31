import type { Effect } from "effect";
import { Option } from "effect";
import { asConsumerRepository, asDeclaredCheckout, inOwnRepository } from "../provenance/RepositoryGit.js";
import type { BundleEntry } from "./set.js";

/**
 * The git trust a bundle's reads run under, from where the resolver placed it. A bundle in no declared checkout sits in
 * the consumer's own repository: its reads get the pin form of the kit's untrusted mode (`asConsumerRepository`). So do
 * those of a bundle that only checkouts of `kind = "path"` hold (`unmanagedCheckout`): the user keeps that repository, and
 * its git config, themselves. A bundle in a checkout okfit manages is sealed under the strict allow-list
 * (`asDeclaredCheckout`). With no entry nothing is granted, so the reads stay strict: a caller that does not know whose
 * repository it reads fails closed.
 *
 * In every declared checkout, one of `kind = "path"` too, git goes by the directory alone and not by the repository that a
 * hook's environment names (`inOwnRepository`).
 *
 * It is for reads. What ends in a git write in a checkout stays strict (`sync --staged`), by `strictInCheckout`.
 *
 * @public
 */
export const repositoryTrustFor =
	(entry: Pick<BundleEntry, "checkout" | "unmanagedCheckout"> | undefined) =>
	<A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
		entry === undefined
			? self
			: Option.isSome(entry.checkout) && entry.unmanagedCheckout !== true
				? asDeclaredCheckout(self)
				: Option.isSome(entry.checkout)
					? asConsumerRepository(inOwnRepository(self))
					: asConsumerRepository(self);

/**
 * The placement of `entry` with every declared checkout held to the strict allow-list, one of `kind = "path"` too: for a
 * run that ends in a git write there, which runs the filters the repository's own config names.
 *
 * @internal
 */
export const strictInCheckout = (entry: Pick<BundleEntry, "checkout">): Pick<BundleEntry, "checkout"> => ({
	checkout: entry.checkout,
});
