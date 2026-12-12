import type { BundleLoadError, LoadedBundle } from "@okfit/core";
import { Validate } from "@okfit/core";
import { Trust } from "@okfit/profiles";
import type { DateTime, Tracer } from "effect";
import { Clock, Effect, Exit, Result } from "effect";
import type { Change, Fact, FactGraph, Recomputed } from "../facts/FactGraph.js";
import { set } from "../facts/FactGraph.js";
import type { MigrationFinding } from "../migrate/findings.js";
import { migrationFindings, readsOlderThan } from "../migrate/findings.js";
import { readMarkdownSources } from "../move/sources.js";
import type { RevalidateError, RevalidateTier } from "../session/tier.js";
import type { RunResult } from "../validate/run.js";
import type { EngineServices } from "./Engine.js";
import type { BundleInputs } from "./events.js";
import type { ReportFacts } from "./reportFacts.js";
import { migrationKey } from "./reportFacts.js";

/**
 * What one validation of a bundle came to before the checks ran: the run as `run` returns it, with no lint findings yet
 * (the engine adds what its checks report), and the session-style migration findings.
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

/** A fact's value; a compute that threw is a bug in the engine, not a result. */
const factValue = <A>(facts: FactGraph, fact: Fact<A>): A => {
	const read = facts.get(fact);
	if (Result.isFailure(read)) throw read.failure;
	return read.success;
};

/**
 * What one step needs besides the bundle's inputs.
 *
 * @internal
 */
export interface StepRequest {
	readonly inputs: BundleInputs;
	readonly now: DateTime.Utc;
	readonly tier: RevalidateTier;
	/**
	 * How the step gets the bundle of `inputs.root`: the engine's documents, brought up to date through the overlay file
	 * system. It runs inside the step's span and fails as `Bundle.load` does.
	 */
	readonly readBundle: Effect.Effect<LoadedBundle, BundleLoadError>;
	/** `validate --target`: `RunResult.migration` lists what reads differently under it. */
	readonly target?: string | undefined;
	/** The graph the report facts live in, the facts themselves, and where the step appends what its commit recomputed. */
	readonly facts: FactGraph;
	readonly report: ReportFacts;
	readonly recomputed: Array<Recomputed>;
}

/**
 * Validates one bundle from its inputs, on whatever `FileSystem` the caller provides (the engine provides the overlay
 * one). It runs outside the fact graph's commit turn: the caller commits the result as a source. The report is assembled
 * from the bundle fact, the conformance tier (`Validate.conformance`, not a check) and the report facts (profile
 * diagnostics, legacy keys, signals, migration); the lint findings are the checks', which the engine adds after. A typed
 * failure is the caller's to turn into a value.
 *
 * @internal
 */
export const bundleStep = Effect.fn("Engine.bundleStep")(function* (
	request: StepRequest,
): Effect.fn.Return<StepResult, RevalidateError, EngineServices> {
	yield* Effect.annotateCurrentSpan("okfit.tier", request.tier);
	const { inputs, facts, report } = request;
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
		const root = inputs.root;
		// What reads differently under a target: the Markdown that is not a concept is read for it.
		const findingsUnder = Effect.fnUntraced(function* (target: string) {
			const markdown = yield* readMarkdownSources(bundle, { reserved: true });
			return migrationFindings(bundle, inputs.config, target, markdown.sources, markdown.escaped);
		});
		// The run's own work stays a child of `Validate.run`; the session's migration report is the step's.
		const signals = yield* Trust.signals(bundle, inputs.config, request.now).pipe(Effect.withParentSpan(span));
		const runMigration =
			request.target === undefined ? undefined : yield* findingsUnder(request.target).pipe(Effect.withParentSpan(span));
		const target = inputs.migrationTarget;
		// Recomputed from the bundle just loaded, so a buffer edit to the root index flips the report on or off.
		const migration = target !== undefined && readsOlderThan(bundle, target) ? yield* findingsUnder(target) : [];
		// What the step worked out is stored as sources, then the report is read back from the graph with the facts.
		const stored: Array<Change> = [set(report.signals.get(root), signals)];
		if (request.target !== undefined && runMigration !== undefined) {
			stored.push(set(report.migration.get(migrationKey(root, request.target)), runMigration));
		}
		request.recomputed.push(...facts.commit(stored).recomputed);
		const run: RunResult = {
			bundle,
			report: { conformance: Validate.conformance(bundle), lint: [] },
			profileDiagnostics: factValue(facts, report.profileDiagnostics(root)),
			signals: facts.current(report.signals.get(root)),
			migration:
				request.target === undefined ? [] : facts.current(report.migration.get(migrationKey(root, request.target))),
			legacyKeys: factValue(facts, report.legacyKeys(root)),
		};
		return { run, migration, span };
	}).pipe(
		Effect.onExit((exit) =>
			Exit.isSuccess(exit)
				? Effect.void
				: Effect.flatMap(Clock.currentTimeNanos, (nanos) => Effect.sync(() => span.end(nanos, exit))),
		),
	);
});
