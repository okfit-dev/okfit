/**
 * `registerBundles`: the `okfit/bundles` request, one row per bundle the window's workspace folders declare, present or
 * not, for an editor that shows a missing mount as a row instead of nothing. An okfit extension to the protocol, like
 * `okfit/concepts` (`concepts.ts`), which keeps answering loaded bundles only.
 *
 * @packageDocumentation
 */

import { UntrustedText } from "@effected/kit";
import { LspUri } from "@effected/lsp";
import { Bundle } from "@okfit/core";
import type { BundleEntry, BundleRow, BundleSet } from "@okfit/engine";
import { bundleRows, untrustedLine } from "@okfit/engine";
import type { FileSystem, Path } from "effect";
import { Effect, Option } from "effect";
import { URI_OPTIONS } from "../convert/platform.js";
import type { LspTransportShape } from "../protocol/LspTransport.js";
import type { SessionRegistryShape } from "../session/registry.js";
import { readOnlyReasonOf } from "./refusals.js";

/** One declared bundle. Every text from a config or a bundle's files is one plain line, never markdown. @public */
export interface DeclaredBundle {
	readonly root: string;
	readonly rootUri: string;
	readonly name: string;
	/** The root relative to its project, with forward slashes. */
	readonly path: string;
	/** Whether it is the project's own bundle, not one mounted from another repository. */
	readonly own: boolean;
	readonly access: "read" | "read-write";
	readonly state: "present" | "not-mounted" | "invalid";
	/** What the checkout the bundle sits in is for; `null` when it does not say. */
	readonly purpose: string | null;
	/** The bundle's own description; `null` when it is not present or has none. */
	readonly description: string | null;
	/** How many concepts it holds; `null` when it is not present or cannot be loaded. */
	readonly concepts: number | null;
	/** Why the server refuses to edit it; `undefined` when `access` is `read-write`. */
	readonly readOnlyReason: string | undefined;
	/** The checkout `okfit bundles mount` would put in place to make a not-mounted bundle present; `undefined` when none would. */
	readonly mount: string | undefined;
}

/** Result of `okfit/bundles`. @public */
export interface BundlesResult {
	readonly bundles: ReadonlyArray<DeclaredBundle>;
}

/** The request method name. @public */
export const BUNDLES_REQUEST = "okfit/bundles";

/** The missing checkout okfit manages that would hold `entry`; a checkout that is there already mounts nothing more. */
const mountOf = (set: BundleSet, entry: BundleEntry): string | undefined =>
	entry.state !== "not-mounted"
		? undefined
		: set.checkouts.find(
				(checkout) =>
					Option.contains(entry.checkout, checkout.name) && checkout.managed && checkout.state === "not-mounted",
			)?.name;

const declaredBundle = (set: BundleSet, entry: BundleEntry, row: BundleRow): DeclaredBundle => ({
	root: entry.root,
	rootUri: LspUri.fromPath(entry.root, URI_OPTIONS),
	name: untrustedLine(row.name),
	path: UntrustedText.verbatim(row.path),
	own: row.own,
	access: row.access,
	state: row.state,
	purpose: row.purpose === null ? null : untrustedLine(row.purpose),
	description: row.description === null ? null : untrustedLine(row.description),
	concepts: row.concepts,
	readOnlyReason: row.access === "read" ? readOnlyReasonOf(entry) : undefined,
	mount: mountOf(set, entry),
});

/**
 * Wires `okfit/bundles` onto `transport`: every workspace folder's set is resolved afresh and answered in declaration
 * order, folder by folder. A root several folders declare is one row, the first folder's, with the narrowest access any of
 * them gives it. A concept count comes from the bundle a session already holds, else from disk; nothing is warmed up. A
 * folder whose set does not resolve has no rows: its failure is a diagnostic on its config file.
 *
 * @public
 */
export const registerBundles = (
	transport: LspTransportShape,
	registry: SessionRegistryShape,
): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
		yield* transport.onRequest<Record<string, never>, BundlesResult>(BUNDLES_REQUEST, () =>
			Effect.gen(function* () {
				const rows = new Map<string, DeclaredBundle>();
				for (const folder of yield* registry.folders) {
					const { resolution } = yield* registry.refreshFolder(folder);
					if (resolution._tag === "Failed") continue;
					const { set } = resolution;
					const sessions = new Map((yield* registry.sessions).map((handle) => [handle.bundleRoot, handle.session]));
					const listed = yield* bundleRows(set, {
						load: (entry) =>
							Effect.gen(function* () {
								const session = sessions.get(entry.root);
								const held = session === undefined ? Option.none() : yield* session.bundle();
								return Option.isSome(held) ? held : yield* Effect.option(Bundle.load({ root: entry.root }));
							}),
					});
					for (const [index, row] of listed.entries()) {
						const next = declaredBundle(set, set.bundles[index] as BundleEntry, row);
						const before = rows.get(next.root);
						if (before === undefined) rows.set(next.root, next);
						else if (next.access === "read" && before.access !== "read") {
							rows.set(next.root, { ...before, access: "read", readOnlyReason: next.readOnlyReason });
						}
					}
				}
				return { bundles: [...rows.values()] };
			}).pipe(Effect.provideContext(services)),
		);
	});
