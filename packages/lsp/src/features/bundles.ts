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
import { bundleRows, secretsNote, untrustedLine } from "@okfit/engine";
import type { FileSystem, Path } from "effect";
import { Effect, Option } from "effect";
import { URI_OPTIONS } from "../convert/platform.js";
import type { LspTransportShape } from "../protocol/LspTransport.js";
import type { SessionRegistryShape } from "../session/registry.js";
import type { Declared, Seen } from "../session/serving.js";
import { seenIn, servingOf } from "../session/serving.js";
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
	/** Why it is not mounted; `undefined` in every other state. */
	readonly reason: string | undefined;
	/** Why the bundle is not checked for secrets, or is checked by older rules; `undefined` when it is, or is not loaded yet. */
	readonly secrets: string | undefined;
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

/** What one workspace folder answers for a root. */
interface Listed {
	readonly secrets: string | undefined;
	readonly seen: Seen;
	readonly set: BundleSet;
	readonly row: BundleRow;
}

/**
 * The one row of a root the folders of `listed` declare, whatever their order in it: the deciding folder's, chosen as a
 * session's is, among those that hold the bundle when any does. It is the project's own only when no folder mounts it.
 * `declared` is what the registry has of the root, which counts the folders that have no rows because they do not load.
 */
const declaredBundle = (listed: readonly [Listed, ...ReadonlyArray<Listed>], declared: Declared): DeclaredBundle => {
	const [first, ...rest] = listed.filter(({ row }) => row.state === "present");
	const answering: readonly [Listed, ...ReadonlyArray<Listed>] = first === undefined ? listed : [first, ...rest];
	const [one, ...others] = answering;
	const { decides, access, limit } = servingOf([one.seen, ...others.map(({ seen }) => seen)], declared);
	const { row } = answering.find(({ seen }) => seen === decides) ?? one;
	return {
		root: decides.entry.root,
		rootUri: LspUri.fromPath(decides.entry.root, URI_OPTIONS),
		name: untrustedLine(row.name),
		path: UntrustedText.verbatim(row.path),
		own: !declared.mounted && listed.every(({ seen }) => seen.own),
		access,
		state: row.state,
		purpose: row.purpose === null ? null : untrustedLine(row.purpose),
		description: row.description === null ? null : untrustedLine(row.description),
		concepts: row.concepts,
		readOnlyReason: limit === undefined ? undefined : readOnlyReasonOf(limit),
		mount: answering.map(({ set, seen }) => mountOf(set, seen.entry)).find((checkout) => checkout !== undefined),
		reason: row.reason === undefined ? undefined : untrustedLine(row.reason),
		secrets: answering.find(({ secrets }) => secrets !== undefined)?.secrets,
	};
};

/**
 * Wires `okfit/bundles` onto `transport`: every workspace folder's set is resolved afresh and answered in declaration
 * order, folder by folder. A root several folders declare is one row, the deciding folder's (`session/serving.ts`), with the
 * narrowest access any of them gives it and the reason of the one that does, a folder that stopped loading included. A concept count comes from the bundle a session already holds, else from disk; nothing is warmed up. A
 * folder whose set does not resolve has no rows: its failure is a diagnostic on its config file.
 *
 * @internal
 */
export const registerBundles = (
	transport: LspTransportShape,
	registry: SessionRegistryShape,
): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
		yield* transport.onRequest<Record<string, never>, BundlesResult>(BUNDLES_REQUEST, () =>
			Effect.gen(function* () {
				const roots = new Map<string, [Listed, ...Array<Listed>]>();
				for (const [folder, { resolution }] of yield* registry.refreshFolders(yield* registry.folders)) {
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
						const seen = seenIn(folder, set, set.bundles[index] as BundleEntry);
						const session = sessions.get(seen.entry.root);
						const status = session === undefined ? Option.none() : yield* session.secrets();
						const secrets = Option.getOrUndefined(Option.map(status, secretsNote));
						const listing = { seen, set, row, secrets };
						const declared = roots.get(seen.entry.root);
						if (declared === undefined) roots.set(seen.entry.root, [listing]);
						else declared.push(listing);
					}
				}
				return {
					bundles: yield* Effect.forEach(roots, ([root, listed]) =>
						Effect.map(registry.declared(root), (declared) => declaredBundle(listed, declared)),
					),
				};
			}).pipe(Effect.provideContext(services)),
		);
	});
