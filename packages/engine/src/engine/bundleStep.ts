import type { BundleLoadError, LoadedBundle } from "@okfit/core";
import type { DateTime, Tracer } from "effect";
import { Clock, Effect, Exit } from "effect";
import { repositoryTrustFor } from "../config/repositoryTrust.js";
import type { MigrationFinding } from "../migrate/findings.js";
import { migrationFindings, readsOlderThan } from "../migrate/findings.js";
import { readMarkdownSources } from "../move/sources.js";
import type { RevalidateError, RevalidateTier } from "../session/tier.js";
import { coarseRun } from "../validate/coarse.js";
import type { ReferenceContext } from "../validate/references.js";
import type { RunResult } from "../validate/run.js";
import type { EngineServices } from "./Engine.js";
import type { BundleInputs } from "./events.js";

/**
 * What one validation of a bundle came to: the run as `run` returned it, and the session-style migration findings.
 *
 * @internal
 */
export interface StepResult {
	readonly run: RunResult;
	/** Only when the bundle's `migrationTarget` is set and the bundle just loaded reads as older than it. */
	readonly migration: ReadonlyArray<MigrationFinding>;
	/**
	 * The step's `Validate.run` span, still open: the checks' findings are not stored yet, so the engine ends it with
	 * {@link endValidateSpan} once they are merged and the count it records is the bundle's reported diagnostics. Absent
	 * for a step that ended it already (a failed one).
	 */
	readonly span?: Tracer.Span | undefined;
}

/** The `Validate.run` span's name attribute: a bundle name is an id, never a path, and a run without one records none. */
const bundleNameAttribute = (name: string | undefined): Record<string, string> =>
	name === undefined ? {} : { "okfit.bundle.name": name };

/** How many diagnostics a bundle reports: the conformance findings, the lint findings and the profile's. */
const reportedCount = (run: RunResult): number =>
	run.report.conformance.length + run.report.lint.length + run.profileDiagnostics.length;

/**
 * Ends a step's `Validate.run` span with the count of the diagnostics `finalRun` reports, which is after the engine's
 * checks have added theirs. A step with no open span is left alone.
 *
 * @internal
 */
export const endValidateSpan = (
	step: StepResult,
	finalRun: RunResult,
	exit: Exit.Exit<unknown, unknown>,
): Effect.Effect<void> =>
	step.span === undefined
		? Effect.void
		: Effect.flatMap(Clock.currentTimeNanos, (nanos) =>
				Effect.sync(() => {
					step.span?.attribute("okfit.diagnostics.count", reportedCount(finalRun));
					step.span?.end(nanos, exit);
				}),
			);

/**
 * What one step needs besides the bundle's inputs.
 *
 * @internal
 */
export interface StepRequest {
	readonly inputs: BundleInputs;
	readonly now: DateTime.Utc;
	readonly tier: RevalidateTier;
	/** The codes the engine runs as registered checks: the coarse run leaves them out. */
	readonly moved: ReadonlySet<string>;
	readonly references?: ReferenceContext | undefined;
	/**
	 * How the step gets the bundle of `inputs.root`: the engine's documents, brought up to date through the overlay file
	 * system. It runs inside the step's span and fails as `Bundle.load` does.
	 */
	readonly readBundle: Effect.Effect<LoadedBundle, BundleLoadError>;
	/** `validate --target`: `RunResult.migration` lists what reads differently under it. */
	readonly target?: string | undefined;
}

/**
 * Validates one bundle from its inputs, on whatever `FileSystem` the caller provides (the engine provides the overlay
 * one). It runs outside the fact graph: the caller commits the result as a source. A typed failure is the caller's to
 * turn into a value.
 *
 * @internal
 */
export const bundleStep = Effect.fn("Engine.bundleStep")(function* (
	request: StepRequest,
): Effect.fn.Return<StepResult, RevalidateError, EngineServices> {
	yield* Effect.annotateCurrentSpan("okfit.tier", request.tier);
	const { inputs } = request;
	const bundle = yield* request.readBundle;
	// The span is opened here and ended by the engine after its checks ran (see `StepResult.span`), so it stays a child of
	// this step while its count is final. A failure of the step itself ends it here.
	const span = yield* Effect.makeSpan("Validate.run", {
		attributes: {
			...bundleNameAttribute(inputs.name ?? inputs.config.bundle?.name),
			"okfit.documents.count": bundle.concepts.size,
		},
	});
	return yield* Effect.gen(function* () {
		const result = yield* coarseRun({
			root: inputs.root,
			projectRoot: inputs.projectRoot,
			config: inputs.config,
			profile: inputs.profile,
			...(inputs.configPath === undefined ? {} : { configPath: inputs.configPath }),
			now: request.now,
			skipProvenance: request.tier === "edit",
			skipUntracked: request.tier === "edit",
			moved: request.moved,
			bundle,
			...(request.references === undefined ? {} : { references: request.references }),
			...(request.target === undefined ? {} : { target: request.target }),
		}).pipe(
			repositoryTrustFor(inputs.checkout === undefined ? undefined : { checkout: inputs.checkout }),
			Effect.withParentSpan(span),
		);
		const target = inputs.migrationTarget;
		// Recomputed from the bundle just loaded, so a buffer edit to the root index flips the report on or off.
		const markdown =
			target !== undefined && readsOlderThan(result.bundle, target)
				? yield* readMarkdownSources(result.bundle, { reserved: true })
				: undefined;
		const migration =
			target !== undefined && markdown !== undefined
				? migrationFindings(result.bundle, inputs.config, target, markdown.sources, markdown.escaped)
				: [];
		return { run: result, migration, span };
	}).pipe(
		Effect.onExit((exit) =>
			Exit.isSuccess(exit)
				? Effect.void
				: Effect.flatMap(Clock.currentTimeNanos, (nanos) => Effect.sync(() => span.end(nanos, exit))),
		),
	);
});
