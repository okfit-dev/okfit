import type { BundleLoadError, LoadedBundle } from "@okfit/core";
import { Validate } from "@okfit/core";
import { Trust } from "@okfit/profiles";
import type { DateTime, Exit, Tracer } from "effect";
import { Clock, Effect, Result } from "effect";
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
}

/** The `Validate.run` span's name attribute: a bundle name is an id, never a path, and a run without one records none. */
const bundleNameAttribute = (name: string | undefined): Record<string, string> =>
	name === undefined ? {} : { "okfit.bundle.name": name };

/** How many diagnostics a bundle reports: the conformance findings, the lint findings and the profile's. */
export const reportedCount = (run: RunResult): number =>
	run.report.conformance.length + run.report.lint.length + run.profileDiagnostics.length;

/**
 * The findings the caller adds for the bundle's own entry, as the span counts them: `BundleInputs.entryIssues` when it
 * is a non-negative integer, and none otherwise. A count that is only telemetry must not fail a run or skew the span.
 */
export const entryIssueCount = (inputs: BundleInputs): number => {
	const { entryIssues } = inputs;
	return entryIssues !== undefined && Number.isInteger(entryIssues) && entryIssues >= 0 ? entryIssues : 0;
};

/**
 * The owner of one step's `Validate.run` span, from the instant the span opens until it ends, exactly once, whatever
 * way the step leaves.
 *
 * @remarks
 * The span is opened by the bundle step and ended by the engine after its checks ran, so it stays a child of the step
 * while its count is final. Handing a span from one to the other leaves a gap an interruption could land in, so the
 * engine creates this before the step runs and ends it from a finalizer that covers the step, the checks and the
 * hand-off between them: the span is recorded here in the same uninterruptible block that opens it, so the engine's
 * finalizer can always find what the step opened. `end` is idempotent: the first call wins.
 *
 * @internal
 */
export interface ValidateSpan {
	/** Opens the `Validate.run` span as a child of the current one and records it here; no interruption lands between the two. */
	readonly open: (attributes: Record<string, unknown>) => Effect.Effect<Tracer.Span>;
	/**
	 * Ends the span with `exit`, setting `okfit.diagnostics.count` first when `count` is given. A span that was never
	 * opened (the step failed before it) and one that already ended are left alone.
	 */
	readonly end: (exit: Exit.Exit<unknown, unknown>, count?: number) => Effect.Effect<void>;
}

/**
 * A new, empty owner for one step's span.
 *
 * @internal
 */
export const makeValidateSpan = (): ValidateSpan => {
	let span: Tracer.Span | undefined;
	let ended = false;
	return {
		open: (attributes) =>
			Effect.uninterruptible(
				Effect.flatMap(Effect.makeSpan("Validate.run", { attributes }), (opened) =>
					Effect.sync(() => {
						span = opened;
						return opened;
					}),
				),
			),
		// The clock is read first: the claim, the count and the end then run as one synchronous step, which no
		// interruption can split, so a span that is claimed is always ended.
		end: (exit, count) =>
			Effect.flatMap(Clock.currentTimeNanos, (nanos) =>
				Effect.sync(() => {
					if (span === undefined || ended) return;
					ended = true;
					if (count !== undefined) span.attribute("okfit.diagnostics.count", count);
					span.end(nanos, exit);
				}),
			),
	};
};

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
	/**
	 * Where the step's `Validate.run` span is opened: the engine's, so it can end the span whatever way the step leaves,
	 * and so it counts what the caller appends to the report afterwards.
	 */
	readonly span: ValidateSpan;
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
	// The span is opened here and ended by the engine, which owns it from the instant it opens (see `ValidateSpan`): it
	// ends after the engine's checks ran, so its count is final, and whichever way this step leaves, including a failure.
	const span = yield* request.span.open({
		...bundleNameAttribute(inputs.name ?? inputs.config.bundle?.name),
		"okfit.documents.count": bundle.concepts.size,
	});
	const root = inputs.root;
	// What reads differently under a target: the Markdown that is not a concept is read for it.
	const findingsUnder = Effect.fnUntraced(function* (target: string) {
		const markdown = yield* readMarkdownSources(bundle, { reserved: true });
		return migrationFindings(bundle, inputs.config, target, markdown.sources, markdown.escaped);
	});
	// The run's own work stays a child of `Validate.run`; the session's migration report is the step's.
	const signals = yield* Trust.signals(bundle, inputs.config, request.now).pipe(Effect.withParentSpan(span));
	const runMigration =
		request.target === undefined ? [] : yield* findingsUnder(request.target).pipe(Effect.withParentSpan(span));
	const target = inputs.migrationTarget;
	// Recomputed from the bundle just loaded, so a buffer edit to the root index flips the report on or off.
	const migration = target !== undefined && readsOlderThan(bundle, target) ? yield* findingsUnder(target) : [];
	// What the step worked out is stored as sources, then the report is read back from the graph with the facts.
	const runMigrationAt =
		request.target === undefined ? undefined : report.migration.get(migrationKey(root, request.target));
	const stored: Array<Change> = [set(report.signals.get(root), signals)];
	if (runMigrationAt !== undefined) stored.push(set(runMigrationAt, runMigration));
	request.recomputed.push(...facts.commit(stored).recomputed);
	const run: RunResult = {
		bundle,
		report: { conformance: Validate.conformance(bundle), lint: [] },
		profileDiagnostics: factValue(facts, report.profileDiagnostics(root)),
		signals: facts.current(report.signals.get(root)),
		migration: runMigrationAt === undefined ? [] : facts.current(runMigrationAt),
		legacyKeys: factValue(facts, report.legacyKeys(root)),
	};
	return { run, migration };
});
