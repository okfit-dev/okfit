import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { MemoryFileSystemFaults } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import type { CapturedSpan } from "@effected/plugin/testing";
import { SpanCapture } from "@effected/plugin/testing";
import { RepositoryConfigRefusedError, Trust } from "@okfit/profiles";
import type { Exit } from "effect";
import { Clock, Deferred, Effect, Fiber, Option, PlatformError } from "effect";
import { selectBundles } from "../../src/config/set.js";
import type { EngineExtra } from "../../src/engine/Engine.js";
import { makeForFolders, make as makePinned } from "../../src/engine/Engine.js";
import { runSet } from "../../src/validate/runSet.js";
import { REFUSED_TREE } from "../fixtures/folderValidate.js";
import { ROOT, SEED, sessionConfig } from "../utils/bundle.js";
import { probe } from "../utils/checks.js";
import { NOW, NO_GIT_CHECKS, committing, enginePlatform, eventOf, inputsAt, pinned } from "../utils/engine.js";
import { addAndValidateAll, realGitPlatform, setOf } from "../utils/folderValidate.js";
import { commit, git, initRepo, withDir } from "../utils/git.js";
import { setAt, writeTree } from "../utils/set.js";

// The `Validate.run` span ends exactly once, with the outcome of its bundle's step: a success, a failure when the step
// fails (its own read, or a check that fails the bundle, or a declared checkout that is refused), a defect, or an
// interruption wherever it lands. Its `okfit.diagnostics.count` is what the bundle reports, the entry's own findings
// included. The spans are counted by the kit's `SpanCapture` (`timesEnded`, since the core span ignores a second `end`),
// whose `onEnd` hook lands an interruption inside an `end`.

const NOTES = `${ROOT}/notes.md`;
/** A bundle that reports exactly one finding: a concept with a link to nowhere. */
const WITH_FINDING = {
	...SEED,
	[`${ROOT}/c.md`]: "---\ntype: Module\ntitle: C\n---\n\n# C\n\nSee [gone](gone.md).\n",
};
/** A Markdown file that is not a concept: the load opens it, and a `target` step opens it again after `Validate.run` began. */
const WITH_NOTES = { ...SEED, [NOTES]: "# Notes\n\nNo frontmatter.\n" };

/** The `Validate.run` spans of a run, which must be exactly one, ended exactly once. */
const onlyRun = (spans: ReadonlyArray<CapturedSpan>): CapturedSpan => {
	const runs = spans.filter((span) => span.name === "Validate.run");
	assert.strictEqual(runs.length, 1, `Validate.run spans: ${runs.length}`);
	const run = runs[0] as CapturedSpan;
	assert.strictEqual(run.timesEnded, 1, `Validate.run was ended ${run.timesEnded} times`);
	return run;
};

/**
 * Forks `program` under `SpanCapture` and awaits it, calling `interrupt` from the kit's `onEnd` hook, which runs inside a
 * span's `end` before the capture records it: an interruption lands at that one instant. The fiber is made inside the
 * effect given to `run`, so `onEnd` can reach it.
 */
const interruptedAt = <A, E, R>(
	program: Effect.Effect<A, E, R>,
	onEnd: (span: CapturedSpan, interrupt: () => void) => void,
): Effect.Effect<{ readonly exit: Exit.Exit<A, E>; readonly spans: ReadonlyArray<CapturedSpan> }, never, R> =>
	Effect.gen(function* () {
		let fiber: Fiber.Fiber<A, E> | undefined;
		const { exit, spans } = yield* SpanCapture.run(
			Effect.gen(function* () {
				fiber = yield* Effect.forkChild(program);
				return yield* Fiber.await(fiber);
			}),
			{ onEnd: (span) => onEnd(span, () => fiber?.interruptUnsafe()) },
		);
		if (exit._tag !== "Success") return yield* Effect.die("the awaiting of the forked run failed");
		return { exit: exit.value, spans };
	});

/** A fault that answers the second `open` of `NOTES` (the step's own read of it) with `answer`, and lets every other call through. */
const onSecondOpen = (answer: () => Effect.Effect<never, PlatformError.PlatformError>): MemoryFileSystemFaults => {
	let opens = 0;
	return { open: (path) => (path === NOTES && ++opens === 2 ? answer() : undefined) };
};

const unreadable = (): Effect.Effect<never, PlatformError.PlatformError> =>
	Effect.fail(
		PlatformError.systemError({
			_tag: "PermissionDenied",
			module: "FileSystem",
			method: "open",
			pathOrDescriptor: NOTES,
		}),
	);

/** One full event over the pinned shared root; `target` makes the step read the Markdown that is not a concept. */
const validateOnce = (extra: EngineExtra = {}, target?: string) =>
	Effect.gen(function* () {
		const engine = yield* makePinned({ disabledChecks: NO_GIT_CHECKS }, extra);
		yield* committing(engine, [pinned(inputsAt(ROOT, { config: sessionConfig() }))]);
		return yield* engine.dispatch(
			eventOf([], { validate: [ROOT], tier: "full", ...(target === undefined ? {} : { target }) }),
		);
	});

/** A check that fails the bundle the way a refused repository config fails a step. */
const refusing = () =>
	probe({
		id: "refusing",
		code: "footnote-undefined",
		scope: "bundle",
		reads: {},
		effect: Effect.fail(new RepositoryConfigRefusedError({ directory: "/repo", keys: ["core.fsmonitor"] })),
	}).check;

describe("the Validate.run span ends with its step's outcome", () => {
	it.effect("a step that succeeds ends it as a success with the count of what the bundle reports", () =>
		Effect.gen(function* () {
			const { exit, spans } = yield* SpanCapture.run(validateOnce());
			assert.isTrue(exit._tag === "Success");
			const run = onlyRun(spans);
			assert.strictEqual(run.outcome, "success");
			// The control: a clean bundle would record a zero that any constant satisfies.
			assert.strictEqual(run.attributes.get("okfit.diagnostics.count"), 1);
			assert.strictEqual(run.attributes.get("okfit.documents.count"), 3);
		}).pipe(Effect.provide(enginePlatform(WITH_FINDING))),
	);

	it.effect("a step that fails in its own read ends it as a failure, once", () =>
		Effect.gen(function* () {
			const { exit, spans } = yield* SpanCapture.run(validateOnce({}, "0.3"));
			if (exit._tag !== "Success") return assert.fail("the dispatch failed");
			assert.strictEqual(exit.value.bundles.get(ROOT)?._tag, "Failed");
			const run = onlyRun(spans);
			assert.strictEqual(run.outcome, "failure");
			assert.isFalse(run.attributes.has("okfit.diagnostics.count"));
		}).pipe(Effect.provide(enginePlatform(WITH_NOTES, { faults: onSecondOpen(unreadable) }))),
	);

	it.effect("a check that fails the bundle ends it as a failure, once", () =>
		Effect.gen(function* () {
			const { exit, spans } = yield* SpanCapture.run(validateOnce({ checks: [refusing()] }));
			if (exit._tag !== "Success") return assert.fail("the dispatch failed");
			// The outcome is a value, not a failure of the dispatch; the span says what the step came to.
			assert.strictEqual(exit.value.bundles.get(ROOT)?._tag, "Failed");
			const run = onlyRun(spans);
			assert.strictEqual(run.outcome, "failure");
			assert.isFalse(run.attributes.has("okfit.diagnostics.count"));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a defect in the step ends it as a defect, once", () =>
		Effect.gen(function* () {
			const { exit, spans } = yield* SpanCapture.run(validateOnce({}, "0.3"));
			assert.isTrue(exit._tag === "Failure");
			const run = onlyRun(spans);
			assert.strictEqual(run.outcome, "defect");
			assert.isFalse(run.attributes.has("okfit.diagnostics.count"));
		}).pipe(Effect.provide(enginePlatform(WITH_NOTES, { faults: onSecondOpen(() => Effect.die("boom")) }))),
	);

	it.effect("an interruption in the step ends it as an interrupt, once", () => {
		let opens = 0;
		const gate = MemoryFileSystem.gate({ when: (paths) => paths.includes(NOTES) && ++opens === 2 });
		return Effect.gen(function* () {
			const { spans } = yield* SpanCapture.run(
				Effect.gen(function* () {
					const fiber = yield* Effect.forkChild(validateOnce({}, "0.3"));
					yield* Deferred.await(gate.arrived);
					yield* Fiber.interrupt(fiber);
				}),
			);
			const run = onlyRun(spans);
			assert.strictEqual(run.outcome, "interrupt");
			assert.isFalse(run.attributes.has("okfit.diagnostics.count"));
		}).pipe(Effect.provide(enginePlatform(WITH_NOTES, { faults: { open: gate } })));
	});

	it.effect("an interruption in a check ends it as an interrupt, once", () =>
		Effect.gen(function* () {
			const arrived = yield* Deferred.make<void>();
			const holding = probe({
				id: "holding",
				code: "footnote-undefined",
				scope: "bundle",
				reads: {},
				effect: Effect.andThen(Deferred.succeed(arrived, undefined), Effect.never),
			}).check;
			const { spans } = yield* SpanCapture.run(
				Effect.gen(function* () {
					const fiber = yield* Effect.forkChild(validateOnce({ checks: [holding] }));
					yield* Deferred.await(arrived);
					yield* Fiber.interrupt(fiber);
				}),
			);
			const run = onlyRun(spans);
			assert.strictEqual(run.outcome, "interrupt");
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an interruption between the step's return and the engine taking the span over cannot leak it", () =>
		Effect.gen(function* () {
			// `Engine.bundleStep` ends after `Validate.run` was opened and handed back, and before the engine's own handler
			// for the span could run: the interruption lands in that gap, at the one instant the span has no owner but its step.
			const { exit, spans } = yield* interruptedAt(validateOnce(), (span, interrupt) => {
				if (span.name === "Engine.bundleStep") interrupt();
			});
			// The control: the interruption did land, so the run did not finish.
			assert.isTrue(exit._tag === "Failure" && exit.cause.reasons.some((reason) => reason._tag === "Interrupt"));
			const run = onlyRun(spans);
			assert.strictEqual(run.outcome, "interrupt");
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an interruption inside the engine's own end of the span cannot leak it", () =>
		Effect.gen(function* () {
			// The clock read that stamps the end interrupts the running fiber, once the step has ended: the interruption lands
			// between the engine's explicit end beginning and the span being ended, the one place a claim made before the end
			// could strand it.
			let armed = false;
			let interruptRun = (): void => {};
			const base = yield* Clock.Clock;
			const interrupting: Clock.Clock = Object.assign(Object.create(base) as Clock.Clock, {
				currentTimeNanos: Effect.suspend(() => {
					if (armed) {
						armed = false;
						interruptRun();
					}
					return base.currentTimeNanos;
				}),
			});
			const { exit, spans } = yield* interruptedAt(
				validateOnce().pipe(Effect.provideService(Clock.Clock, interrupting)),
				(span, interrupt) => {
					if (span.name !== "Engine.bundleStep") return;
					armed = true;
					interruptRun = interrupt;
				},
			);
			// The control: the interruption landed (the clock read disarmed itself), so the run did not finish.
			assert.isFalse(armed, "the interrupting clock was never read");
			assert.isTrue(exit._tag === "Failure" && exit.cause.reasons.some((reason) => reason._tag === "Interrupt"));
			const run = onlyRun(spans);
			assert.strictEqual(run.outcome, "interrupt");
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an interruption after the explicit end leaves the span ended once, as the success it was", () =>
		Effect.gen(function* () {
			// The interruption lands right after the engine ended the span itself, so its `onExit` end runs with an interrupt
			// exit: the guard must leave the span as it was ended, a success, and not end it a second time.
			const { exit, spans } = yield* interruptedAt(validateOnce(), (span, interrupt) => {
				if (span.name === "Validate.run") interrupt();
			});
			assert.isTrue(exit._tag === "Failure" && exit.cause.reasons.some((reason) => reason._tag === "Interrupt"));
			const run = onlyRun(spans);
			assert.strictEqual(run.outcome, "success");
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});

describe("a declared checkout that is refused", () => {
	it.effect("ends its Validate.run as a failure and leaves the other bundle's a success", () =>
		withDir("okfit-vspan-refused-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, REFUSED_TREE);
				const checkout = join(dir, "mounts", "knowledge");
				yield* Effect.sync(() => {
					initRepo(checkout);
					commit(checkout, "seed", "2020-01-02T00:00:00Z");
					git(checkout, ["config", "core.fsmonitor", "/bin/false"]);
				});
				const engine = yield* makeForFolders({ disabledChecks: NO_GIT_CHECKS });
				const { exit, spans } = yield* SpanCapture.run(addAndValidateAll(engine, dir));
				if (exit._tag !== "Success") return assert.fail("the dispatch failed");
				assert.strictEqual(exit.value.outcome.bundles.get(join(checkout, "infra"))?._tag, "Refused");
				const runs = spans.filter((span) => span.name === "Validate.run");
				assert.deepStrictEqual(
					runs.map((span) => span.timesEnded),
					[1, 1],
				);
				assert.deepStrictEqual(runs.map((span) => span.outcome).sort(), ["failure", "success"]);
			}),
		).pipe(Effect.provide(realGitPlatform)),
	);
});

describe("okfit.diagnostics.count counts the entry's own findings", () => {
	it.effect("a BundleInputs.entryIssues that is not a non-negative integer counts as none", () =>
		Effect.gen(function* () {
			const countWith = (entryIssues: number | undefined) =>
				Effect.gen(function* () {
					const engine = yield* makePinned({ disabledChecks: NO_GIT_CHECKS });
					const overrides = entryIssues === undefined ? {} : { entryIssues };
					const { spans } = yield* SpanCapture.run(
						Effect.gen(function* () {
							yield* committing(engine, [pinned(inputsAt(ROOT, { config: sessionConfig(), ...overrides }))]);
							return yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
						}),
					);
					return onlyRun(spans).attributes.get("okfit.diagnostics.count");
				});
			const none = yield* countWith(undefined);
			assert.strictEqual(none, 1);
			assert.strictEqual(yield* countWith(2), 3, "a valid count is added");
			for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
				assert.strictEqual(yield* countWith(bad), none, `entryIssues ${bad} counts as none`);
			}
		}).pipe(Effect.provide(enginePlatform(WITH_FINDING))),
	);

	const TREE = {
		"okfit.toml": '[bundles.mm]\npath = "mm"\n',
		"mm/okfit.toml": 'repo = "o/n"\n[bundle]\npath = "."\nprofile = "none"\n',
		"mm/index.md": "# Index\n",
	};

	it.effect("runSet: the span's count is the report's, the entry's config-misplaced-key included", () =>
		withDir("okfit-vspan-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, TREE);
				const set = yield* setAt(dir);
				const bundles = yield* selectBundles(set, Option.none());
				const { exit, spans } = yield* SpanCapture.run(runSet({ set, bundles, now: NOW, tier: "edit" }));
				if (exit._tag !== "Success") return assert.fail("the run failed");
				const result = Option.getOrThrow(exit.value.runs[0]?.result ?? Option.none());
				const reported =
					result.report.conformance.length + result.report.lint.length + result.profileDiagnostics.length;
				// The control: the entry's finding is in the report, so a span that missed it would be one short.
				assert.deepStrictEqual(
					result.report.lint.map((diagnostic) => diagnostic.code).filter((code) => code === "config-misplaced-key"),
					["config-misplaced-key"],
				);
				assert.strictEqual(onlyRun(spans).attributes.get("okfit.diagnostics.count"), reported);
			}),
		).pipe(Effect.provide(realGitPlatform)),
	);

	it.effect("the folder engine: the span's count is what setRun reports for the entry", () =>
		withDir("okfit-vspan-folder-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, TREE);
				const engine = yield* makeForFolders({ disabledChecks: NO_GIT_CHECKS });
				const { exit, spans } = yield* SpanCapture.run(addAndValidateAll(engine, dir));
				if (exit._tag !== "Success") return assert.fail("the run failed");
				const run = Option.getOrThrow(yield* engine.setRun(dir, (yield* setOf(engine, dir)).bundles));
				const result = Option.getOrThrow(run.runs[0]?.result ?? Option.none());
				const reported =
					result.report.conformance.length + result.report.lint.length + result.profileDiagnostics.length;
				assert.isTrue(result.report.lint.some((diagnostic) => diagnostic.code === "config-misplaced-key"));
				assert.strictEqual(onlyRun(spans).attributes.get("okfit.diagnostics.count"), reported);
			}),
		).pipe(Effect.provide(realGitPlatform)),
	);
});

describe("span volume", () => {
	it.effect("a step times its signals as one span, not one per concept", () =>
		Effect.gen(function* () {
			const { exit, spans } = yield* SpanCapture.run(validateOnce());
			assert.isTrue(exit._tag === "Success");
			const named = (name: string) => spans.filter((span) => span.name === name).length;
			assert.strictEqual(named("Trust.signals"), 1);
			assert.strictEqual(named("Trust.signal"), 0);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("control: one concept's signal asked for alone is still a span", () =>
		Effect.gen(function* () {
			const bundle = Option.getOrThrow(
				yield* Effect.gen(function* () {
					const engine = yield* makePinned({ disabledChecks: NO_GIT_CHECKS });
					yield* committing(engine, [pinned(inputsAt(ROOT, { config: sessionConfig() }))]);
					yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "edit" }));
					return yield* engine.bundle(ROOT);
				}),
			);
			const concept = [...bundle.concepts.values()][0];
			if (concept === undefined) return assert.fail("the bundle holds no concept");
			const { spans } = yield* SpanCapture.run(Trust.signal(concept, sessionConfig(), NOW));
			assert.deepStrictEqual(
				spans.map((span) => span.name),
				["Trust.signal"],
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
