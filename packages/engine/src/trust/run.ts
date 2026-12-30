import type { BundleLoadError, OkfitConfig } from "@okfit/core";
import { Bundle } from "@okfit/core";
import type { DateTime, FileSystem, Path, PlatformError } from "effect";
import { Effect } from "effect";
import type { Digest } from "effect/crypto";
import { citedSignals } from "../cited/signal.js";
import type { BundleEntry } from "../config/set.js";
import { Trust } from "../provenance/Trust.js";
import type { ContextTrust } from "../render/context.js";

/** @public */
export interface ContextTrustOptions {
	readonly bundleRoot: string;
	/** The merged config the bundle was loaded under; its `[actors].humans` gates the drift signal. */
	readonly config: OkfitConfig;
	/** The bundle as its set resolved it: what its cited files are found through. Absent, no cited file is read. */
	readonly entry: BundleEntry | undefined;
	/** `OKFIT_NOW` or `DateTime.now`, from the caller's own `Now` service. */
	readonly now: DateTime.Utc;
}

const FIRST = 5;

/**
 * The opt-in half of `context`: load the bundle and fold `Trust.signals`
 * into counts plus the first five drifted and stale ids. Kept apart from
 * {@link runContext} so the default path never loads the bundle; only
 * `--trust` pays for it. Hashing happens inside `Trust.signals`, and only
 * for concepts a human verification binds.
 *
 * @public
 */
export const runContextTrust = (
	options: ContextTrustOptions,
): Effect.Effect<
	ContextTrust,
	BundleLoadError | PlatformError.PlatformError,
	FileSystem.FileSystem | Path.Path | Digest.Digest
> =>
	Effect.gen(function* () {
		const bundle = yield* Bundle.load({ root: options.bundleRoot });
		const signals = yield* Trust.signals(bundle, options.config, options.now);
		const cited =
			options.entry === undefined ? [] : [...(yield* citedSignals(options.entry, bundle, signals)).values()];
		const entries = [...signals.entries()].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		const driftedIds = entries.filter(([, s]) => s.integrity === "drifted").map(([id]) => id);
		const staleIds = entries.filter(([, s]) => s.stale).map(([id]) => id);
		return {
			concepts: entries.length,
			drifted: driftedIds.length,
			stale: staleIds.length,
			unverified: entries.filter(([, s]) => s.tier === "unverified").length,
			drifted_ids: driftedIds.slice(0, FIRST),
			stale_ids: staleIds.slice(0, FIRST),
			code_changed: cited.filter(({ state }) => state === "changed").length,
			code_not_recorded: cited.filter(({ state }) => state === "not-recorded").length,
		};
	});
