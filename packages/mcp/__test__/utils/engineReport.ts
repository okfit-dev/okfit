import { Git } from "@effected/git";
import { Timestamp } from "@okfit/core";
import {
	GitHistory,
	JsonEnvelope,
	StaleEnvelope,
	collectSet,
	forDiagnostics,
	runSet,
	runStale,
	selectBundles,
	setEnvelope,
	staleSetReport,
} from "@okfit/engine";
import { Effect, Layer, Option, Path, Schema } from "effect";
import { resolveSet } from "../../src/internal/servedSet.js";
import { PlatformLayer } from "./harness.js";

const gitLayer = Layer.mergeAll(Git.layer, GitHistory.layer);

/** What `validate_bundle` leaves out of the comparison: the fields that name the producing front end. */
const withoutProducer = <A extends Record<string, unknown>>(envelope: A) => {
	const { okfit_version: _version, producer: _producer, distribution: _distribution, ...rest } = envelope;
	return rest;
};

/**
 * The report `okfit validate --format json` prints for the same project, built by the functions the CLI's handler
 * calls (`resolveBundleSet`, `selectBundles`, `runSet`, `collectSet`, `setEnvelope`), minus the producer fields. `bundle`
 * names one bundle (the CLI's `--bundle`); omitted, the run is over the whole set.
 */
export const cliValidateReport = (projectRoot: string, options: { readonly bundle?: string; readonly now: string }) =>
	Effect.gen(function* () {
		const now = yield* Schema.decodeUnknownEffect(Timestamp)(options.now);
		const set = yield* resolveSet(projectRoot);
		const bundles = yield* selectBundles(set, Option.fromNullishOr(options.bundle));
		const result = yield* runSet({ set, bundles, now });
		const named = options.bundle !== undefined;
		const collected = collectSet({ ...result, issues: named ? [] : result.issues }, yield* Path.Path);
		const envelope = setEnvelope({
			okfitVersion: "cli",
			producer: "okfit",
			set,
			result,
			collected,
			diagnostics: collected.diagnostics,
			exitCode: forDiagnostics(collected.diagnostics),
		});
		return withoutProducer(Schema.encodeSync(JsonEnvelope)(envelope) as Record<string, unknown>);
	}).pipe(Effect.provide(gitLayer), Effect.provide(PlatformLayer), Effect.orDie);

/**
 * What `okfit stale --format json` prints for the whole set, driven as the CLI's handler drives it: `runStale` for each
 * present entry of the set, then the engine's `staleSetReport` over them, minus the producer fields.
 */
export const cliStaleSetReport = (projectRoot: string, nowText: string) =>
	Effect.gen(function* () {
		const now = yield* Schema.decodeUnknownEffect(Timestamp)(nowText);
		const set = yield* resolveSet(projectRoot);
		const ran = [];
		for (const entry of set.bundles) {
			if (entry.state === "present") ran.push({ entry, result: yield* runStale({ root: entry.root, now }) });
		}
		const envelope = staleSetReport({
			okfitVersion: "cli",
			producer: "okfit",
			set,
			entries: set.bundles,
			ran,
			now,
			named: false,
			path: yield* Path.Path,
		});
		return withoutProducer(Schema.encodeSync(StaleEnvelope)(envelope) as Record<string, unknown>);
	}).pipe(Effect.provide(Git.layer), Effect.provide(PlatformLayer), Effect.orDie);
