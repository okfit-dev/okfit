import { UntrustedText } from "@effected/kit";
/**
 * `registerConcepts`: the `okfit/concepts` request, answering from every live
 * session's last-loaded bundle with what an editor's concept explorer needs
 * (type, status, staleness, definition URI), and the `okfit/bundleChanged`
 * notification the server sends after a revalidate or a dropped session.
 *
 * `okfit/concepts` warms up: it builds a session for every workspace folder
 * that has never been resolved and runs a first `full` revalidate for any
 * bundle root that has never loaded, so a client that asks before opening a
 * document still gets its concepts. Nothing warms up on its own -- a server
 * with no workspace folders open and no client ever sending this request
 * builds no session, exactly as before, so Claude Code's lazy-by-default
 * startup is unaffected.
 *
 * Both are okfit extensions to the protocol: method names carry the
 * `okfit/` prefix, as the LSP specification reserves `$/` for its own
 * extensions and leaves vendor prefixes to implementations.
 *
 * @packageDocumentation
 */

import { LspUri } from "@effected/lsp";

import type { DerivedStatus, LoadedBundle, TrustTier } from "@okfit/core";
import { Derive } from "@okfit/core";

import { profileLabel, rawStatusOf, untrustedLine } from "@okfit/engine";
import type { ConceptSignal, IntegrityState } from "@okfit/profiles";
import { DateTime, Effect, Option, Ref } from "effect";

import { URI_OPTIONS } from "../convert/platform.js";

import type { LspTransportShape } from "../protocol/LspTransport.js";
import type { SessionHandle, SessionRegistryShape } from "../session/registry.js";
import { definitionOf } from "./locate.js";

/** One concept as the explorer needs it. @public */
export interface ConceptSummary {
	readonly id: string;
	readonly uri: string;
	readonly title: string;
	readonly type: string;
	/** `Derive.status`: an absent status is `stable`, one outside the vocabulary is `unknown` (OKF 0.3 section 5.4). */
	readonly status: DerivedStatus;
	/** The `status` as written, as text, when `status` is `unknown`; `undefined` otherwise. */
	readonly rawStatus: string | undefined;
	/** Whether the concept writes a `status` (not absent, `null`, `""` or `[]`), so an editor can offer `stable` on an implicit one. */
	readonly explicitStatus: boolean;
	readonly stale: boolean;
	/** The trust tier as of the last revalidate. */
	readonly tier: TrustTier;
	/** Whether a human verification still binds the content, as of the last revalidate. */
	readonly integrity: IntegrityState;
}

/** One bundle root's concepts. @public */
export interface BundleSummary {
	readonly root: string;
	readonly rootUri: string;
	/** The bundle's name in the project's set, as one plain line. */
	readonly name: string;
	/** Whether it is the project's own bundle, not one mounted from another repository. */
	readonly own: boolean;
	/** `read` for a bundle the server refuses to edit: any workspace folder resolves it into a read checkout. */
	readonly access: "read" | "read-write";
	readonly profile: string | undefined;
	readonly concepts: ReadonlyArray<ConceptSummary>;
}

/** Result of `okfit/concepts`. @public */
export interface ConceptsResult {
	readonly bundles: ReadonlyArray<BundleSummary>;
}

/** Params of `okfit/bundleChanged`. @public */
export interface BundleChangedParams {
	/** The bundle root; for `set`, the workspace folder whose set changed. */
	readonly rootUri: string;
	/**
	 * `revalidated`: the bundle was validated again. `dropped`: it is served no more. `set`: the folder's set gained or lost
	 * a bundle, or a mounted one became present, not mounted or invalid.
	 */
	readonly reason: "revalidated" | "dropped" | "set";
}

/** The request method name. @public */
export const CONCEPTS_REQUEST = "okfit/concepts";
/** The notification method name. @public */
export const BUNDLE_CHANGED_NOTIFICATION = "okfit/bundleChanged";

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const summarise = (
	bundle: LoadedBundle,
	now: DateTime.Utc,
	signals: ReadonlyMap<string, ConceptSignal> | undefined,
	own: boolean,
): ReadonlyArray<ConceptSummary> => {
	// Another repository's text: one plain line, and an id with no control or bidi characters.
	const line = own ? (value: string) => value : untrustedLine;
	const out: Array<ConceptSummary> = [];
	for (const [id, concept] of bundle.concepts) {
		const location = definitionOf(bundle, id);
		if (Option.isNone(location)) continue;
		const rawStatus = rawStatusOf(concept);
		out.push({
			id: own ? id : UntrustedText.verbatim(id),
			uri: location.value.uri,
			title: line(Derive.title(concept)),
			type: line(concept.frontmatter.type),
			status: Derive.status(concept.frontmatter),
			rawStatus: rawStatus === null || rawStatus === undefined ? undefined : line(rawStatus),
			explicitStatus: Derive.rawStatus(concept.frontmatter) !== undefined,
			stale: Derive.isStale(concept.frontmatter, now),
			tier: signals?.get(id)?.tier ?? Derive.trustTier(concept.frontmatter),
			integrity: signals?.get(id)?.integrity ?? "none",
		});
	}
	return out.sort((a, b) => compare(a.type, b.type) || compare(a.title, b.title) || compare(a.id, b.id));
};

/** `config.bundle.profile`, mapping the documented `"none"` sentinel (profile merging disabled) to `undefined`. */
const profileOf = (handle: SessionHandle): string | undefined => {
	const profile = handle.session.config().bundle?.profile;
	return profile === undefined || profile === "none" ? undefined : profileLabel(profile);
};

const bundleSummary = (handle: SessionHandle, now: DateTime.Utc): Effect.Effect<Option.Option<BundleSummary>> =>
	Effect.gen(function* () {
		const bundle = yield* handle.session.bundle();
		const signals = Option.getOrUndefined(yield* handle.session.signals());
		return Option.map(bundle, (loaded) => ({
			root: handle.bundleRoot,
			rootUri: LspUri.fromPath(handle.bundleRoot, URI_OPTIONS),
			name: untrustedLine(handle.name),
			own: handle.own,
			access: handle.access,
			profile: profileOf(handle),
			concepts: summarise(loaded, now, signals, handle.own),
		}));
	});

/**
 * The `okfit/concepts` feature: the request handler, plus `forgetWarmup` --
 * the hook `server.ts` wires into the registry's `onDispose`, `onEntryChanged`
 * and `onConfigAccepted` callbacks so a bundle root whose entry changed, whose
 * config was accepted, or whose last workspace folder went away and a new one
 * arrived gets a fresh warm-up attempt instead of being permanently skipped by
 * the guard below.
 *
 * @public
 */
export interface ConceptsFeature {
	/** Clears `root` from the warmed-roots set, if present; a no-op otherwise. */
	readonly forgetWarmup: (root: string) => Effect.Effect<void>;
}

/**
 * Wires `okfit/concepts` onto `transport`. First a warm-up: for every
 * current workspace folder (`registry.folders`), `registry.sessionFor`
 * builds its session if it has never been resolved (no `retryFailed` -- a
 * folder whose config already failed to load stays failed). `sessionFor`
 * answers `None` for a folder whose resolved bundle root does not itself
 * contain the folder path (a workspace folder one level above its `okf/`
 * bundle root, say) even once the session is built, so the handles to warm
 * are read back from `registry.sessions` -- already deduped one per bundle
 * root -- rather than collected from `sessionFor`'s own return values. For
 * each handle whose `session.bundle()` is still `None` **and** whose
 * `bundleRoot` has never been warmed this session,
 * `handle.scheduler.schedule("full")` then `handle.scheduler.settle` runs a
 * first revalidate through the normal scheduler path, so diagnostics publish and
 * `okfit/bundleChanged` fires exactly as a real edit would trigger them --
 * and the root is recorded as warmed before the schedule runs, so a root
 * whose bundle still fails to load after this is never re-scheduled by a
 * later request; only a change to the root (via `forgetWarmup`) gives it
 * another attempt. Only then does it answer, exactly as before, from every live
 * session's last-loaded bundle; a session whose bundle still never loaded
 * (no config, or one that failed) contributes no entry. Concepts within a
 * bundle are sorted by type, then title, then id; bundles are sorted by
 * root.
 *
 * @public
 */
export const registerConcepts = (
	transport: LspTransportShape,
	registry: SessionRegistryShape,
): Effect.Effect<ConceptsFeature> =>
	Effect.gen(function* () {
		const warmed = yield* Ref.make<ReadonlySet<string>>(new Set());

		const forgetWarmup = (root: string): Effect.Effect<void> =>
			Ref.update(warmed, (set) => {
				if (!set.has(root)) return set;
				const next = new Set(set);
				next.delete(root);
				return next;
			});

		yield* transport.onRequest<Record<string, never>, ConceptsResult>(CONCEPTS_REQUEST, () =>
			Effect.gen(function* () {
				const now = yield* DateTime.now;
				const folders = yield* registry.folders;
				yield* Effect.forEach(folders, (folder) => registry.warm(folder), { discard: true });
				const handles = yield* registry.sessions;
				yield* Effect.forEach(
					handles,
					(handle) =>
						Effect.gen(function* () {
							if (Option.isSome(yield* handle.session.bundle())) return;
							// A folder that joined the root while the folders were warmed can have scheduled it: that run is the warm-up.
							yield* handle.scheduler.settle;
							if (Option.isSome(yield* handle.session.bundle())) return;
							const alreadyWarmed = yield* Ref.modify(warmed, (set) => {
								if (set.has(handle.bundleRoot)) return [true, set] as const;
								return [false, new Set(set).add(handle.bundleRoot)] as const;
							});
							if (alreadyWarmed) return;
							yield* handle.scheduler.schedule("full");
							yield* handle.scheduler.settle;
						}),
					{ discard: true },
				);
				const summaries = yield* Effect.forEach(handles, (handle) => bundleSummary(handle, now));
				// One session per root in the registry, so no dedupe is needed here.
				return {
					bundles: summaries.flatMap((s) => Option.toArray(s)).sort((a, b) => compare(a.root, b.root)),
				};
			}),
		);

		return { forgetWarmup };
	});

/**
 * Sends `okfit/bundleChanged` for `root`: the server calls this from the
 * registry's `onRevalidate` and `onDispose` callbacks, after `publish`/`clear`
 * respectively, so a client's re-fetch of `okfit/concepts` sees the
 * already-published diagnostics, and from `onSetChanged`, with the workspace
 * folder as `root`.
 *
 * @public
 */
export const notifyBundleChanged = (
	transport: LspTransportShape,
	root: string,
	reason: BundleChangedParams["reason"],
): Effect.Effect<void> =>
	transport.sendNotification<BundleChangedParams>(BUNDLE_CHANGED_NOTIFICATION, {
		rootUri: LspUri.fromPath(root, URI_OPTIONS),
		reason,
	});
