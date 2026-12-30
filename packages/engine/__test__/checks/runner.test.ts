import { assert, describe, it } from "@effect/vitest";
import { FactGraph } from "@effected/facts";
import { SpanCapture } from "@effected/plugin/testing";
import type { Actor, AnyCheck, Diagnostic, FactKey, LintCode, OkfitConfig } from "@okfit/core";
import {
	Bundle,
	Check,
	CoreChecks,
	Facts,
	OkfitConfig as OkfitConfigNS,
	loadTimeLint,
	replacedKeyMessages,
} from "@okfit/core";
import { Context, DateTime, Effect, Logger, Option } from "effect";
import { makeRunner } from "../../src/checks/runner.js";
import { makeDocuments } from "../../src/engine/documents.js";
import type { EngineExtra, EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { BundleInputs, EventOutcome } from "../../src/engine/events.js";
import { memberKey } from "../../src/facts/keys.js";
import type { RepositoryTrustValue } from "../../src/provenance/RepositoryGit.js";
import {
	RepositoryConfigRefusedError,
	RepositoryTrust,
	asDeclaredCheckout,
} from "../../src/provenance/RepositoryGit.js";
import { INTERLEAVED_TREE } from "../fixtures/engine/codes.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { finding, hostile, probe } from "../utils/checks.js";
import {
	BROKEN_SEED,
	NOW,
	NO_GIT_CHECKS,
	committing,
	countingGit,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
	stepInputs,
	validatedOf,
} from "../utils/engine.js";
import { macrotask, snapshotNodes } from "../utils/factGraph.js";
import { gitProbe, revisionGit, tolerantGitProbe, worktreeProbe } from "../utils/outside.js";

// The check runner, driven through `dispatch` over memfs trees: which checks an event reran (`checkRuns`), what a code set
// to `off` does, what a failed run stores and what a planned check leaves. The checks are fixtures registered through the
// internal `make`'s `checks` option, except where a test is about `broken-links` itself.

const A = `${ROOT}/a.md`;
const B = `${ROOT}/b.md`;

const SEED = {
	[A]: moduleConcept("A", "See [B](b.md#intro)."),
	[B]: moduleConcept("B", "## Intro\n\nText."),
};

/** One event on the shared root: `tier` and `changes`, validating only the root. */
const validateRoot = (engine: EngineShape, tier: "edit" | "full", changes: Parameters<typeof eventOf>[0] = []) =>
	engine.dispatch(eventOf(changes, { validate: [ROOT], tier }));

/** An engine over `checks` with the shared root added and validated once on the `full` tier. */
const started = (extra: EngineExtra, config = sessionConfig(), inputs: Partial<BundleInputs> = {}) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, extra);
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config, ...inputs }))]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return engine;
	});

const ran = (outcome: EventOutcome) => outcome.checkRuns.map(({ id, file }) => `${id}:${file ?? ""}`);

describe("the check runner", () => {
	it.effect("a document edit reruns only that document's document-scope checks", () =>
		Effect.gen(function* () {
			const perDocument = probe({
				id: "per-document",
				code: "footnote-undefined",
				scope: "document",
				reads: { document: Facts.Document },
			});
			const perBundle = probe({
				id: "per-bundle",
				code: "footnote-source-unknown",
				scope: "bundle",
				reads: { targets: Facts.LinkTargets },
			});
			const engine = yield* started({ checks: [perDocument.check, perBundle.check] });
			// The first event runs everything once, and the control: the probes do record their runs.
			assert.deepStrictEqual(perDocument.runs, ["a.md", "b.md"]);
			assert.deepStrictEqual(perBundle.runs, [""]);
			const outcome = yield* validateRoot(engine, "edit", [
				{ _tag: "DocumentOpened", path: A, text: moduleConcept("A", "See [B](b.md#intro). More prose.") },
			]);
			// The bundle-scope check read the link targets, which the prose did not move.
			assert.deepStrictEqual(ran(outcome), ["per-document:a.md"]);
			assert.deepStrictEqual(outcome.checkRuns[0]?.root, ROOT);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	describe("the trust a check runs under", () => {
		const CONSUMER: RepositoryTrustValue = { consumer: true, sealed: false };
		const SEALED: RepositoryTrustValue = { consumer: false, sealed: true };
		const STRICT: RepositoryTrustValue = { consumer: false, sealed: false };

		/** A check that notes the trust it ran under. */
		const noting = () => {
			const seen: Array<RepositoryTrustValue> = [];
			const made = probe({
				id: "noting",
				code: "footnote-undefined",
				scope: "bundle",
				reads: { bundle: Facts.Bundle },
				effect: Effect.map(RepositoryTrust, (trust) => {
					seen.push(trust);
					return [];
				}),
			});
			return { ...made, seen };
		};

		/** The trust the check ran under in an engine built under `building`, for a bundle with `inputs`. */
		const trustSeen = (
			building: <A, E, R>(self: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>,
			inputs: Partial<BundleInputs>,
		) =>
			Effect.gen(function* () {
				const reader = noting();
				// The engine is built under `building` and driven outside it: what it captured is all it has of it.
				const engine = yield* building(makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [reader.check] }));
				yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig(), ...inputs }))]);
				yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
				return reader.seen;
			});

		const under = (trust: RepositoryTrustValue) => Effect.provideService(RepositoryTrust, trust);

		it.effect("a declared checkout's seal holds when the engine was built inside the consumer's trust", () =>
			Effect.gen(function* () {
				const seen = yield* trustSeen(under(CONSUMER), { checkout: Option.some("shared") });
				assert.deepStrictEqual(seen, [SEALED]);
				// Control: the same engine, for a bundle in the consumer's own repository, keeps the consumer's trust.
				assert.deepStrictEqual(yield* trustSeen(under(CONSUMER), { checkout: Option.none() }), [CONSUMER]);
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);

		it.effect(
			"a bundle placed in no checkout of the consumer's gets the consumer's trust, whatever the engine captured",
			() =>
				Effect.gen(function* () {
					assert.deepStrictEqual(yield* trustSeen((self) => self, { checkout: Option.none() }), [CONSUMER]);
					assert.deepStrictEqual(yield* trustSeen(under(STRICT), { checkout: Option.none() }), [CONSUMER]);
					// A bundle whose placement is not known reads under what the caller granted around the engine, as `run` does.
					assert.deepStrictEqual(yield* trustSeen(asDeclaredCheckout, {}), [SEALED]);
					assert.deepStrictEqual(yield* trustSeen(under(CONSUMER), {}), [CONSUMER]);
					assert.deepStrictEqual(yield* trustSeen((self) => self, {}), [STRICT]);
				}).pipe(Effect.provide(enginePlatform(SEED))),
		);
	});

	describe("broken-links", () => {
		it.effect(
			"a prose-only keystroke reruns it for that document only, and a heading keystroke for every document",
			() =>
				Effect.gen(function* () {
					const engine = yield* started({ checks: [CoreChecks.brokenLinks] });
					const first = yield* validateRoot(engine, "edit");
					assert.deepStrictEqual(ran(first), []);
					const prose = yield* validateRoot(engine, "edit", [
						{ _tag: "DocumentOpened", path: A, text: moduleConcept("A", "See [B](b.md#intro). More prose.") },
					]);
					assert.deepStrictEqual(ran(prose), ["broken-links:a.md"]);
					assert.isFalse(validatedOf(prose.bundles.get(ROOT)).current.has("a.md"));
					// B's heading changes: the slugs A's link resolves against move, so A reruns too, and its anchor finding appears.
					const heading = yield* validateRoot(engine, "edit", [
						{ _tag: "DocumentOpened", path: B, text: moduleConcept("B", "## Other\n\nText.") },
					]);
					assert.deepStrictEqual(ran(heading), ["broken-links:a.md", "broken-links:b.md"]);
					const found = validatedOf(heading.bundles.get(ROOT)).current.get("a.md") ?? [];
					assert.deepStrictEqual(
						found.map(({ code }) => code),
						["broken-links"],
					);
					assert.include(found[0]?.message ?? "", 'has no heading "#intro"');
					// Back: the finding leaves with the next event.
					const back = yield* validateRoot(engine, "edit", [
						{ _tag: "DocumentOpened", path: B, text: moduleConcept("B", "## Intro\n\nText.") },
					]);
					assert.deepStrictEqual(ran(back), ["broken-links:a.md", "broken-links:b.md"]);
					assert.isFalse(validatedOf(back.bundles.get(ROOT)).current.has("a.md"));
				}).pipe(Effect.provide(enginePlatform(SEED))),
		);

		it.effect("changing another code's severity reruns nothing", () =>
			Effect.gen(function* () {
				const engine = yield* started({ checks: [CoreChecks.brokenLinks] });
				const at = (lint: Parameters<typeof sessionConfig>[0]) =>
					validateRoot(engine, "edit", [givenBundle(inputsAt(ROOT, { config: sessionConfig(lint) }))]);
				// Control: a code the check reports does rerun it.
				assert.deepStrictEqual(ran(yield* at({ broken_links: "error" })), ["broken-links:a.md", "broken-links:b.md"]);
				// `stale` is not one of its codes: neither its severity nor its being turned off moves what the check read.
				assert.deepStrictEqual(ran(yield* at({ broken_links: "error", stale: "error" })), []);
				assert.deepStrictEqual(ran(yield* at({ broken_links: "error", stale: "warn" })), []);
				const files = yield* engine.bundleDiagnostics(ROOT);
				assert.deepStrictEqual(
					(files.get("a.md") ?? []).map(({ code, severity }) => `${code}:${severity}`),
					["broken-links:error"],
				);
			}).pipe(Effect.provide(enginePlatform({ ...BROKEN_SEED(), [B]: moduleConcept("B", "## Intro\n\nText.") }))),
		);

		it.effect("a code set to off stops its check and drops its diagnostics; set back, it runs", () =>
			Effect.gen(function* () {
				const engine = yield* started({ checks: [CoreChecks.brokenLinks] });
				const at = (lint: Parameters<typeof sessionConfig>[0]) =>
					validateRoot(engine, "edit", [givenBundle(inputsAt(ROOT, { config: sessionConfig(lint) }))]);
				const codesOf = (outcome: EventOutcome) =>
					(validatedOf(outcome.bundles.get(ROOT)).current.get("a.md") ?? []).map(
						({ code, severity }) => `${code}:${severity}`,
					);
				const files = yield* engine.bundleDiagnostics(ROOT);
				assert.deepStrictEqual(
					(files.get("a.md") ?? []).map(({ code }) => code),
					["broken-links"],
				);
				// The default is `warn`: a severity that moves reruns the check, and the finding takes it.
				const strict = yield* at({ broken_links: "error" });
				assert.deepStrictEqual(ran(strict), ["broken-links:a.md", "broken-links:b.md"]);
				assert.deepStrictEqual(codesOf(strict), ["broken-links:error"]);
				const off = yield* at({ broken_links: "off" });
				assert.deepStrictEqual(ran(off), []);
				assert.deepStrictEqual(codesOf(off), []);
				// While it is off, a keystroke still runs nothing.
				const typed = yield* validateRoot(engine, "edit", [
					{ _tag: "DocumentOpened", path: A, text: moduleConcept("A", "See [C](c.md). Typed.") },
				]);
				assert.deepStrictEqual(ran(typed), []);
				const back = yield* at({});
				assert.deepStrictEqual(ran(back), ["broken-links:a.md", "broken-links:b.md"]);
				assert.deepStrictEqual(codesOf(back), ["broken-links:warning"]);
			}).pipe(Effect.provide(enginePlatform({ ...BROKEN_SEED(), [B]: moduleConcept("B", "## Intro\n\nText.") }))),
		);
	});

	it.effect("a failed run is one diagnostic naming the check, and the other checks still report", () =>
		Effect.gen(function* () {
			const failing = probe({
				id: "failing",
				code: "footnote-undefined",
				scope: "bundle",
				reads: {},
				effect: Effect.fail("boom"),
			});
			const dying = probe({
				id: "dying",
				code: "footnote-source-unknown",
				scope: "bundle",
				reads: {},
				effect: Effect.die(new Error("kaboom")),
			});
			const reporting = probe({
				id: "reporting",
				code: "actor-email",
				scope: "bundle",
				reads: {},
				give: () => [finding("a.md", "actor-email", "still here")],
			});
			const engine = yield* started({ checks: [failing.check, dying.check, reporting.check] });
			const files = yield* engine.bundleDiagnostics(ROOT);
			const messages = (files.get("") ?? []).map(({ code, severity, message }) => `${code}:${severity}:${message}`);
			assert.deepStrictEqual(messages, [
				'footnote-source-unknown:warning:check "dying" failed: kaboom',
				'footnote-undefined:warning:check "failing" failed: boom',
			]);
			assert.deepStrictEqual(
				(files.get("a.md") ?? []).map(({ message }) => message),
				["still here"],
			);
			// A stored failure is a result: the next event does not run the check again.
			const again = yield* validateRoot(engine, "edit", [
				{ _tag: "DocumentOpened", path: A, text: moduleConcept("A", "Typed.") },
			]);
			assert.deepStrictEqual(ran(again), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	describe("a check that is wrong in a way its types forbid", () => {
		const nothing = Object.create(null) as unknown;
		const rows: ReadonlyArray<readonly [string, () => unknown]> = [
			[
				"a run that throws",
				() => {
					throw new Error("boom");
				},
			],
			["a run that returns undefined", () => undefined],
			["a run that returns a Promise", () => Promise.resolve([])],
			["a success of undefined", () => Effect.succeed(undefined)],
			["a success that is not an array", () => Effect.succeed({ length: 0 })],
			["a success of [null]", () => Effect.succeed([null])],
			[
				"an entry whose code is not a string",
				() => Effect.succeed([{ file: "a.md", code: 7, severity: "error", message: "x" }]),
			],
			["a failure with no string form", () => Effect.fail(nothing)],
			["a defect with no string form", () => Effect.die(nothing)],
			// The two controls: what always worked.
			["a failure with a string", () => Effect.fail("string")],
			["a failure with an Error", () => Effect.fail(new Error("typed"))],
		];
		for (const [label, run] of rows) {
			it.effect(`${label} is one finding naming the check, and the other checks still report`, () =>
				Effect.gen(function* () {
					const wrong = hostile({ id: "wrong", code: "footnote-undefined", run });
					const reporting = probe({
						id: "reporting",
						code: "actor-email",
						scope: "bundle",
						reads: {},
						give: () => [finding("a.md", "actor-email", "still here")],
					});
					const engine = yield* started({ checks: [wrong, reporting.check] });
					const files = yield* engine.bundleDiagnostics(ROOT);
					const about = (files.get("") ?? []).map(({ code, message }) => `${code}:${message}`);
					assert.strictEqual(about.length, 1, about.join(" | "));
					assert.isTrue(about[0]?.startsWith('footnote-undefined:check "wrong" failed: '), about[0]);
					assert.deepStrictEqual(
						(files.get("a.md") ?? []).map(({ message }) => message),
						["still here"],
					);
				}).pipe(Effect.provide(enginePlatform(SEED))),
			);
		}
	});

	it.effect(
		"a refresh policy that reads a fact which throws leaves one failure diagnostic per document, without the root or a control character",
		() =>
			Effect.gen(function* () {
				const read = yield* Bundle.read({ root: ROOT });
				const facts = FactGraph.make();
				const real = makeDocuments(facts);
				// A fact that throws, a member keyed `root\0file` as every per-document fact is.
				const broken = facts.family<never>("broken", () => () => {
					throw new Error("the compute");
				});
				const documents = { ...real, supersededBy: (root: string, file: string) => broken.get(memberKey(root, file)) };
				const inputs = facts.source("inputs", Option.some(stepInputs(ROOT, { config: sessionConfig() })));
				const asking = probe({
					id: "asking",
					code: "footnote-undefined",
					scope: "document",
					reads: {},
					kind: "opaque",
					refresh: { reads: { superseded: Facts.SupersededByTarget }, check: () => false },
				});
				const runner = makeRunner({
					facts,
					documents,
					checks: [asking.check],
					context: Context.empty() as never,
					inputsOf: () => inputs,
				});
				facts.commit(real.commitRead(ROOT, read));
				const files = [...(real.files(ROOT) ?? [])];
				const event = { now: NOW, refresh: false };
				const first = runner.due(ROOT, "full", files, event);
				facts.commit(yield* runner.run(first, NOW));
				runner.settle(first);
				// Control: with no result yet the policy is never asked, so the first run is clean.
				assert.deepStrictEqual(runner.diagnosticsOf(ROOT, "full"), []);
				// The second event asks the policy, whose read throws: the check runs again with the failure as a diagnostic.
				const again = runner.due(ROOT, "full", files, event);
				facts.commit(yield* runner.run(again, NOW));
				const messages = runner.diagnosticsOf(ROOT, "full").map(({ message }) => message);
				// The failed fact names its member, whose key holds the root and a NUL: neither reaches the diagnostic.
				assert.deepStrictEqual(messages, [
					'check "asking" refresh policy failed: the fact "broken[<bundle> a.md]" failed',
					'check "asking" refresh policy failed: the fact "broken[<bundle> b.md]" failed',
				]);
				for (const message of messages) {
					assert.notInclude(message, ROOT);
					assert.isFalse(/\p{Cc}/u.test(message), "no control character");
				}
			}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a failed run ends its span in failure, a defect in defect, and each is logged with its cause", () => {
		const logged: Array<{ readonly level: string; readonly message: string; readonly defect: boolean }> = [];
		const capture = Logger.make<unknown, void>(({ logLevel, message, cause }) => {
			logged.push({
				level: logLevel,
				message: String(Array.isArray(message) ? message[0] : message),
				defect: cause.reasons.some((reason) => reason._tag === "Die"),
			});
		});
		return Effect.gen(function* () {
			const failing = probe({
				id: "failing",
				code: "footnote-undefined",
				scope: "bundle",
				reads: {},
				effect: Effect.fail("boom"),
			});
			const dying = probe({
				id: "dying",
				code: "footnote-source-unknown",
				scope: "bundle",
				reads: {},
				effect: Effect.die(new Error("kaboom")),
			});
			const reporting = probe({ id: "reporting", code: "actor-email", scope: "bundle", reads: {} });
			const { spans } = yield* SpanCapture.run(started({ checks: [failing.check, dying.check, reporting.check] }));
			const outcomes = spans
				.filter((span) => span.name === "Check.run")
				.map((span) => `${String(span.attributes.get("okfit.check.id"))}:${span.outcome}`)
				.toSorted();
			// Control: the check that ran well ends its span well, so the other two outcomes are the failures' own.
			assert.deepStrictEqual(outcomes, ["dying:defect", "failing:failure", "reporting:success"]);
			const warnings = logged.filter(({ message }) => message.startsWith("check"));
			assert.deepStrictEqual(warnings.map(({ level, message, defect }) => `${level}:${message}:${defect}`).toSorted(), [
				'Warn:check "dying" failed:true',
				'Warn:check "failing" failed:false',
			]);
		}).pipe(Effect.provide(Logger.layer([capture])), Effect.provide(enginePlatform(SEED)));
	});

	it.effect("a diagnostic with a code the check did not declare is dropped for one failure naming the check", () =>
		Effect.gen(function* () {
			const straying = probe({
				id: "straying",
				code: "footnote-undefined",
				scope: "bundle",
				reads: {},
				give: () => [
					finding("a.md", "footnote-undefined", "declared"),
					finding("a.md", "actor-email", "undeclared"),
					finding("b.md", "stale", "undeclared too"),
				],
			});
			const engine = yield* started({ checks: [straying.check] });
			const files = yield* engine.bundleDiagnostics(ROOT);
			assert.deepStrictEqual(
				(files.get("a.md") ?? []).map(({ code, message }) => `${code}:${message}`),
				["footnote-undefined:declared"],
			);
			assert.isUndefined(files.get("b.md"));
			assert.deepStrictEqual(
				(files.get("") ?? []).map(({ code, message }) => `${code}:${message}`),
				['footnote-undefined:check "straying" gave a diagnostic with a code it did not declare: actor-email, stale'],
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("the failure diagnostic takes the first code that is not off, at that code's configured severity", () =>
		Effect.gen(function* () {
			// A second code, so the check still runs with its first one off.
			const failing = probe({
				id: "failing",
				code: "footnote-undefined",
				alsoCodes: ["footnote-source-unknown"],
				scope: "bundle",
				reads: {},
				effect: Effect.fail("boom"),
			});
			const engine = yield* started(
				{ checks: [failing.check] },
				sessionConfig({ footnote_undefined: "off", footnote_source_unknown: "info" }),
			);
			const files = yield* engine.bundleDiagnostics(ROOT);
			assert.deepStrictEqual(
				(files.get("") ?? []).map(({ code, severity, message }) => `${code}:${severity}:${message}`),
				['footnote-source-unknown:info:check "failing" failed: boom'],
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a refused repository config is no diagnostic: it fails the bundle, as it failed the step", () =>
		Effect.gen(function* () {
			const refused = new RepositoryConfigRefusedError({ directory: "/repo", keys: ["core.fsmonitor"] });
			const refusing = probe({
				id: "refusing",
				code: "footnote-undefined",
				scope: "bundle",
				reads: {},
				effect: Effect.fail(refused),
			});
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [refusing.check] });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
			const outcome = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			const bundle = outcome.bundles.get(ROOT);
			assert.strictEqual(bundle?._tag, "Failed");
			if (bundle?._tag === "Failed") assert.strictEqual(bundle.error._tag, "RepositoryConfigRefusedError");
			// Control: the check ran, and the failure above is its own.
			assert.deepStrictEqual(refusing.runs, [""]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a planned check never runs and stores nothing", () =>
		Effect.gen(function* () {
			const planned = probe({
				id: "planned",
				code: "footnote-undefined",
				scope: "document",
				reads: { document: Facts.Document },
				status: "planned",
			});
			const live = probe({
				id: "live",
				code: "footnote-source-unknown",
				scope: "document",
				reads: { document: Facts.Document },
			});
			const engine = yield* started({ checks: [planned.check, live.check] });
			const again = yield* validateRoot(engine, "full");
			assert.deepStrictEqual(planned.runs, []);
			// Control: the implemented check beside it ran and stored, and a memoized check is not rerun by an unchanged event.
			assert.deepStrictEqual(live.runs, ["a.md", "b.md"]);
			assert.deepStrictEqual(ran(again), []);
			const labels = snapshotNodes(yield* engine.snapshot()).map(FactGraph.label);
			assert.isTrue(labels.some((label) => label.startsWith("result[live\0")));
			assert.isFalse(labels.some((label) => label.startsWith("result[planned\0")));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	describe("an opaque check", () => {
		it.effect("is not run by a keystroke, and runs on every full event", () =>
			Effect.gen(function* () {
				const opaque = probe({ id: "opaque", code: "footnote-undefined", scope: "bundle", reads: {}, kind: "opaque" });
				const engine = yield* started({ checks: [opaque.check] });
				assert.deepStrictEqual(opaque.runs, [""]);
				const typed = yield* validateRoot(engine, "edit", [
					{ _tag: "DocumentOpened", path: A, text: moduleConcept("A", "Typed.") },
				]);
				assert.deepStrictEqual(ran(typed), []);
				// Nothing it could read moved, and a full event runs it all the same.
				const full = yield* validateRoot(engine, "full");
				assert.deepStrictEqual(ran(full), ["opaque:"]);
				assert.deepStrictEqual(opaque.runs, ["", ""]);
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);
	});

	it.effect("the results of a document that leaves the bundle are released with it", () =>
		Effect.gen(function* () {
			const C = `${ROOT}/c.md`;
			const perDocument = probe({
				id: "per-document",
				code: "actor-email",
				scope: "document",
				reads: { document: Facts.Document },
				give: ({ file }) => [finding(file ?? "", "actor-email", "here")],
			});
			const engine = yield* started({ checks: [perDocument.check] });
			const opened = yield* validateRoot(engine, "edit", [
				{ _tag: "DocumentOpened", path: C, text: moduleConcept("C") },
			]);
			assert.isTrue(validatedOf(opened.bundles.get(ROOT)).current.has("c.md"));
			const closed = yield* validateRoot(engine, "edit", [{ _tag: "DocumentClosed", path: C }]);
			assert.isFalse(validatedOf(closed.bundles.get(ROOT)).current.has("c.md"));
			assert.isTrue(validatedOf(closed.bundles.get(ROOT)).current.has("a.md"));
			yield* Effect.promise(macrotask);
			const labels = snapshotNodes(yield* engine.snapshot()).map(FactGraph.label);
			assert.isFalse(labels.some((label) => label === `result[per-document\0${ROOT}\0c.md]`));
			assert.isTrue(labels.some((label) => label === `result[per-document\0${ROOT}\0a.md]`));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a document that comes back with different content is owed a run, not served its old result", () =>
		Effect.gen(function* () {
			const facts = FactGraph.make();
			const documents = makeDocuments(facts);
			const perDocument = probe({
				id: "per-document",
				code: "footnote-undefined",
				scope: "document",
				reads: { document: Facts.Document },
			});
			const inputs = facts.source("inputs", Option.some(stepInputs(ROOT)));
			const runner = makeRunner({
				facts,
				documents,
				checks: [perDocument.check],
				context: Context.empty() as never,
				inputsOf: () => inputs,
			});
			const event = { now: NOW, refresh: false };
			const read = (body: string) => ({
				root: ROOT,
				files: ["a.md"],
				walk: [],
				entries: [{ file: "a.md", text: moduleConcept("A", body) }],
			});
			facts.commit(documents.commitRead(ROOT, read("One.")));
			const first = runner.due(ROOT, "full", ["a.md"], event);
			assert.deepStrictEqual(
				first.map(({ file }) => file),
				["a.md"],
			);
			facts.commit(yield* runner.run(first, DateTime.nowUnsafe()));
			// Control: stored and unmoved, nothing is owed.
			assert.deepStrictEqual(runner.due(ROOT, "full", ["a.md"], event), []);
			// The member leaves the graph (a step that released it failed before the runner could prune its result) ...
			documents.release(ROOT, new Set());
			yield* Effect.promise(macrotask);
			// ... and returns with different text: a revision the earlier lifetime never held, so the result is owed.
			facts.commit(documents.commitRead(ROOT, read("Two.")));
			assert.deepStrictEqual(
				runner.due(ROOT, "full", ["a.md"], event).map(({ file }) => file),
				["a.md"],
			);
		}),
	);

	describe("the clock", () => {
		const LATER = DateTime.makeUnsafe("2026-10-02T00:00:00Z");
		const LATEST = DateTime.makeUnsafe("2026-10-03T00:00:00Z");
		const millis = (now: DateTime.Utc) => DateTime.toEpochMillis(now);

		/** One event on the shared root at `now`. */
		const at = (
			engine: EngineShape,
			now: DateTime.Utc,
			tier: "edit" | "full",
			changes: Parameters<typeof eventOf>[0] = [],
		) => engine.dispatch({ ...eventOf(changes, { validate: [ROOT], tier }), now });

		/** A memoized check that reads the clock and records the instant it was run at. */
		const clocked = () => {
			const seen: Array<number> = [];
			const made = probe({
				id: "clocked",
				code: "generated-at-future",
				scope: "bundle",
				reads: { now: Facts.Now },
				give: ({ values }) => {
					seen.push(millis(values.now as DateTime.Utc));
					return [];
				},
			});
			return { ...made, seen };
		};

		it.effect("a memoized check reruns when a full event moves the clock, and on no other event", () =>
			Effect.gen(function* () {
				const reader = clocked();
				const engine = yield* started({ checks: [reader.check] });
				assert.deepStrictEqual(reader.seen, [millis(NOW)]);
				// A keystroke with a later clock leaves the clock where the last full event put it.
				const typed = yield* at(engine, LATER, "edit", [
					{ _tag: "DocumentOpened", path: A, text: moduleConcept("A", "See [B](b.md#intro). Typed.") },
				]);
				assert.deepStrictEqual(ran(typed), []);
				// A full event at the clock it already has moves nothing.
				assert.deepStrictEqual(ran(yield* at(engine, NOW, "full")), []);
				assert.deepStrictEqual(reader.seen, [millis(NOW)]);
				// Control: a full event at a later clock does move it, and the check runs with that clock.
				const moved = yield* at(engine, LATER, "full");
				assert.deepStrictEqual(ran(moved), ["clocked:"]);
				assert.deepStrictEqual(reader.seen, [millis(NOW), millis(LATER)]);
				assert.deepStrictEqual(ran(yield* at(engine, LATEST, "edit")), []);
				assert.deepStrictEqual(reader.seen, [millis(NOW), millis(LATER)]);
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);

		it.effect("the first event an engine sees commits a clock whatever its tier, so a lone edit run has one", () =>
			Effect.gen(function* () {
				const reader = clocked();
				const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [reader.check] });
				const first = yield* engine.dispatch(
					eventOf([givenBundle(inputsAt(ROOT, { config: sessionConfig() }))], { validate: [ROOT], tier: "edit" }),
				);
				assert.deepStrictEqual(ran(first), ["clocked:"]);
				// The clock is the event's, never the epoch the source starts at.
				assert.deepStrictEqual(reader.seen, [millis(NOW)]);
				// Only the first event commits on the edit tier: a later keystroke does not move it.
				assert.deepStrictEqual(ran(yield* at(engine, LATER, "edit")), []);
				assert.deepStrictEqual(reader.seen, [millis(NOW)]);
				assert.deepStrictEqual(ran(yield* at(engine, LATER, "full")), ["clocked:"]);
				assert.deepStrictEqual(reader.seen, [millis(NOW), millis(LATER)]);
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);

		it.effect("only an opaque check's input carries the event's clock", () =>
			Effect.gen(function* () {
				const keys: Record<string, ReadonlyArray<string>> = {};
				let opaqueNow: DateTime.Utc | undefined;
				const base = {
					codes: ["generated-at-future"],
					source: "core.lint",
					scope: "bundle",
					status: "implemented",
					reads: {},
				} as const;
				const memoized = Check.make({
					...base,
					id: "memoized-input",
					kind: "memoized",
					run: (input) =>
						Effect.sync(() => {
							keys.memoized = Object.keys(input).sort();
							return [];
						}),
				});
				const opaque = Check.make({
					...base,
					id: "opaque-input",
					kind: "opaque",
					run: (input) =>
						Effect.sync(() => {
							keys.opaque = Object.keys(input).sort();
							opaqueNow = input.now;
							return [];
						}),
				});
				yield* started({ checks: [memoized, opaque] });
				// A memoized result is kept until a fact it read moves, so a clock in its input would go stale unseen.
				assert.deepStrictEqual(keys.memoized, ["file", "off", "root", "values"]);
				assert.deepStrictEqual(keys.opaque, ["file", "now", "off", "root", "values"]);
				assert.strictEqual(opaqueNow === undefined ? undefined : millis(opaqueNow), millis(NOW));
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);
	});

	describe("the narrow config facts", () => {
		interface Case {
			readonly name: string;
			readonly key: FactKey<unknown>;
			readonly base: OkfitConfig;
			readonly inputs?: Partial<BundleInputs>;
			readonly expected: unknown;
			/** Changes to the config that this fact does not hold. */
			readonly unrelated: ReadonlyArray<{ readonly config: OkfitConfig; readonly inputs?: Partial<BundleInputs> }>;
			/** Changes to what it holds, each with the value it then reads. */
			readonly moved: ReadonlyArray<{
				readonly config: OkfitConfig;
				readonly inputs?: Partial<BundleInputs>;
				readonly expected: unknown;
			}>;
		}

		const withLint = (config: OkfitConfig, lint: OkfitConfig["lint"]): OkfitConfig => ({
			...config,
			lint: { ...config.lint, ...lint },
		});
		const agent = "agent:claude" as Actor;
		const typesBase: OkfitConfig = { ...sessionConfig(), concepts: { required: ["title"] } };
		const actorsBase: OkfitConfig = { ...sessionConfig(), actors: { agent, humans: [] } };
		const fileBase: OkfitConfig = { ...sessionConfig(), okf_version: "0.3", extensions: { alpha: 1, beta: 2 } };
		const globsBase: OkfitConfig = { ...sessionConfig(), bundle: { non_concepts: ["**/README.md"] } };

		const cases: ReadonlyArray<Case> = [
			{
				name: "TypeRules",
				key: Facts.TypeRules,
				base: typesBase,
				expected: { types: { Module: {} }, concepts: { required: ["title"] } },
				unrelated: [
					{ config: withLint(typesBase, { stale: "error" }) },
					{ config: { ...typesBase, bundle: { path: "elsewhere" } } },
					{ config: { ...typesBase, actors: { agent, humans: [] } } },
				],
				moved: [
					{
						config: { ...typesBase, types: { Module: { required: ["resource"] } } },
						expected: { types: { Module: { required: ["resource"] } }, concepts: { required: ["title"] } },
					},
					{
						config: { ...typesBase, concepts: { required: ["title", "owner"] } },
						expected: { types: { Module: {} }, concepts: { required: ["title", "owner"] } },
					},
				],
			},
			{
				name: "Actors",
				key: Facts.Actors,
				base: actorsBase,
				expected: { agent, humans: [] },
				unrelated: [
					{ config: withLint(actorsBase, { stale: "error" }) },
					{ config: { ...actorsBase, types: { Module: { required: ["resource"] } } } },
					// The same table, built again: equal by what it holds, not by being the same object.
					{ config: { ...actorsBase, actors: { agent, humans: [] } } },
				],
				moved: [
					{
						config: { ...actorsBase, actors: { agent: "agent:other" as Actor, humans: [] } },
						expected: { agent: "agent:other", humans: [] },
					},
				],
			},
			{
				name: "ConfigFile",
				key: Facts.ConfigFile,
				base: fileBase,
				inputs: { configPath: "/repo/okfit.toml" },
				expected: {
					extensionKeys: ["alpha", "beta"],
					unknownPaths: [],
					replaced: [],
					okfVersion: "0.3",
					path: "/repo/okfit.toml",
				},
				unrelated: [
					{ config: withLint(fileBase, { stale: "error" }), inputs: { configPath: "/repo/okfit.toml" } },
					{
						config: { ...fileBase, types: { Module: { required: ["resource"] } } },
						inputs: { configPath: "/repo/okfit.toml" },
					},
					// The same ignored paths, in a record built again: equal by what it holds.
					{
						config: { ...fileBase, unknownPaths: {} },
						inputs: { configPath: "/repo/okfit.toml" },
					},
					// A value of an unknown key is not a key: only the names count.
					{ config: { ...fileBase, extensions: { alpha: 9, beta: 8 } }, inputs: { configPath: "/repo/okfit.toml" } },
				],
				moved: [
					{
						config: { ...fileBase, extensions: { alpha: 1, beta: 2, gamma: 3 } },
						inputs: { configPath: "/repo/okfit.toml" },
						expected: {
							extensionKeys: ["alpha", "beta", "gamma"],
							unknownPaths: [],
							replaced: [],
							okfVersion: "0.3",
							path: "/repo/okfit.toml",
						},
					},
					{
						config: { ...fileBase, unknownPaths: { "lint.brokn_links": true } },
						inputs: { configPath: "/repo/okfit.toml" },
						expected: {
							extensionKeys: ["alpha", "beta"],
							unknownPaths: ["lint.brokn_links"],
							replaced: [],
							okfVersion: "0.3",
							path: "/repo/okfit.toml",
						},
					},
					{
						config: { ...fileBase, replaced: { allow_code: true } },
						inputs: { configPath: "/repo/okfit.toml" },
						expected: {
							extensionKeys: ["alpha", "beta"],
							unknownPaths: [],
							replaced: replacedKeyMessages({ ...OkfitConfigNS.DEFAULTS, replaced: { allow_code: true } }),
							okfVersion: "0.3",
							path: "/repo/okfit.toml",
						},
					},
					{
						config: { ...fileBase, okf_version: "0.2" },
						inputs: { configPath: "/repo/okfit.toml" },
						expected: {
							extensionKeys: ["alpha", "beta"],
							unknownPaths: [],
							replaced: [],
							okfVersion: "0.2",
							path: "/repo/okfit.toml",
						},
					},
					{
						config: fileBase,
						inputs: { configPath: "/repo/.config/okfit.toml" },
						expected: {
							extensionKeys: ["alpha", "beta"],
							unknownPaths: [],
							replaced: [],
							okfVersion: "0.3",
							path: "/repo/.config/okfit.toml",
						},
					},
				],
			},
			{
				name: "NonConcepts",
				key: Facts.NonConcepts,
				base: globsBase,
				expected: ["**/README.md"],
				unrelated: [
					{ config: withLint(globsBase, { stale: "error" }) },
					{ config: { ...globsBase, bundle: { path: "elsewhere", non_concepts: ["**/README.md"] } } },
				],
				moved: [
					{
						config: { ...globsBase, bundle: { non_concepts: ["**/README.md", "**/AGENTS.md"] } },
						expected: ["**/README.md", "**/AGENTS.md"],
					},
					{ config: sessionConfig(), expected: undefined },
				],
			},
		];

		for (const { name, key, base, inputs, expected, unrelated, moved } of cases) {
			it.effect(`${name} moves with what it holds and with nothing else in the config`, () =>
				Effect.gen(function* () {
					const seen: Array<unknown> = [];
					const reader = probe({
						id: "reader",
						code: "footnote-undefined",
						scope: "bundle",
						reads: { value: key },
						give: ({ values }) => {
							seen.push(values.value);
							return [];
						},
					});
					const engine = yield* started({ checks: [reader.check] }, base, inputs);
					assert.deepStrictEqual(seen, [expected]);
					const send = (config: OkfitConfig, more: Partial<BundleInputs> = {}) =>
						validateRoot(engine, "edit", [givenBundle(inputsAt(ROOT, { config, ...more }))]);
					for (const change of unrelated) {
						const before = yield* engine.configRevision(ROOT);
						const outcome = yield* send(change.config, change.inputs);
						// Control: the inputs did move, so the check was spared by the fact's equality and not by an unmoved source.
						assert.isAbove(yield* engine.configRevision(ROOT), before);
						assert.deepStrictEqual(ran(outcome), []);
					}
					assert.deepStrictEqual(seen, [expected]);
					// Back to the base, then each change of what it holds.
					assert.deepStrictEqual(ran(yield* send(base, inputs)), []);
					for (const change of moved) {
						const outcome = yield* send(change.config, change.inputs);
						assert.deepStrictEqual(ran(outcome), ["reader:"]);
						assert.deepStrictEqual(seen.at(-1), change.expected);
						assert.deepStrictEqual(ran(yield* send(base, inputs)), ["reader:"]);
						assert.deepStrictEqual(seen.at(-1), expected);
					}
				}).pipe(Effect.provide(enginePlatform(SEED))),
			);
		}

		it.effect("a root with no inputs reads each of them as empty", () =>
			Effect.gen(function* () {
				const facts = FactGraph.make();
				const documents = makeDocuments(facts);
				const reads = {
					typeRules: Facts.TypeRules,
					actors: Facts.Actors,
					configFile: Facts.ConfigFile,
					nonConcepts: Facts.NonConcepts,
				};
				const seen: Array<Record<string, unknown>> = [];
				const reader = probe({
					id: "reader",
					code: "footnote-undefined",
					scope: "bundle",
					reads,
					give: ({ values }) => {
						seen.push(values);
						return [];
					},
				});
				const inputs = facts.source("inputs", Option.none<BundleInputs>());
				const runner = makeRunner({
					facts,
					documents,
					checks: [reader.check],
					context: Context.empty() as never,
					inputsOf: () => inputs,
				});
				facts.commit(documents.commitRead(ROOT, { root: ROOT, files: [], walk: [], entries: [] }));
				// A run is owed only for a root whose severities are not off, which a root with no inputs never has: run it directly.
				const owed = [
					{ check: reader.check, root: ROOT, file: undefined, refresh: false, reason: undefined, failure: undefined },
				];
				yield* runner.run(owed, DateTime.nowUnsafe());
				assert.deepStrictEqual(seen, [
					{
						typeRules: { types: undefined, concepts: undefined },
						actors: undefined,
						configFile: { extensionKeys: [], unknownPaths: [], replaced: [], okfVersion: undefined, path: undefined },
						nonConcepts: undefined,
					},
				]);
			}),
		);
	});

	describe("the layout and the declared version", () => {
		const INDEX = `${ROOT}/index.md`;
		const rootIndex = (version: string, body = "") => `---\nokf_version: "${version}"\n---\n\n# Index\n\n${body}\n`;
		const seen = <A>() => {
			const values: Array<A> = [];
			return {
				values,
				give: ({ values: read }: { readonly values: Readonly<Record<string, unknown>> }) => {
					values.push(read.value as A);
					return [];
				},
			};
		};

		it.effect("Layout moves with the files and the directories that owe an index, and not with a keystroke", () =>
			Effect.gen(function* () {
				const { values, give } = seen<{
					files: ReadonlyArray<string>;
					indexDirs: ReadonlySet<string>;
					readChangedIndexes: ReadonlySet<string>;
				}>();
				const reader = probe({
					id: "layout",
					code: "footnote-undefined",
					scope: "bundle",
					reads: { value: Facts.Layout },
					give,
				});
				const engine = yield* started({ checks: [reader.check] });
				// The root holds concepts, and so do `deep/er` and, by being its ancestor, `deep`.
				assert.deepStrictEqual(values, [
					{
						files: ["a.md", "b.md", "deep/er/x.md"],
						indexDirs: new Set(["", "deep", "deep/er"]),
						readChangedIndexes: new Set<string>(),
					},
				]);
				// Prose moves no file and no directory.
				assert.deepStrictEqual(
					ran(
						yield* validateRoot(engine, "edit", [
							{ _tag: "DocumentOpened", path: A, text: moduleConcept("A", "See [B](b.md#intro). Typed.") },
						]),
					),
					[],
				);
				// A new file moves the file list.
				const added = yield* validateRoot(engine, "edit", [
					{ _tag: "DocumentOpened", path: `${ROOT}/deep/er/c.md`, text: moduleConcept("C") },
				]);
				assert.deepStrictEqual(ran(added), ["layout:"]);
				assert.deepStrictEqual(values.at(-1)?.files, ["a.md", "b.md", "deep/er/c.md", "deep/er/x.md"]);
				// A file that leaves it moves the list back.
				const closed = yield* validateRoot(engine, "edit", [{ _tag: "DocumentClosed", path: `${ROOT}/deep/er/c.md` }]);
				assert.deepStrictEqual(ran(closed), ["layout:"]);
				assert.deepStrictEqual(values.at(-1)?.files, ["a.md", "b.md", "deep/er/x.md"]);
			}).pipe(Effect.provide(enginePlatform({ ...SEED, [`${ROOT}/deep/er/x.md`]: moduleConcept("X") }))),
		);

		it("Layout names the index files a read refused as read-changed", () => {
			const facts = FactGraph.make();
			const documents = makeDocuments(facts);
			const changed = finding("index.md", "read-changed", "changed while it was read");
			const elsewhere = finding("a.md", "read-changed", "changed while it was read");
			facts.commit(
				documents.commitRead(ROOT, {
					root: ROOT,
					files: ["a.md", "index.md"],
					walk: [],
					entries: [
						{ file: "a.md", refused: elsewhere },
						{ file: "index.md", refused: changed },
					],
				}),
			);
			const read = facts.get(documents.layout(ROOT));
			assert.isTrue(read._tag === "Success");
			// A refused file leaves `files`; only an index counts as a refused index.
			assert.deepStrictEqual(read._tag === "Success" ? read.success : undefined, {
				files: [],
				indexDirs: new Set<string>(),
				readChangedIndexes: new Set(["index.md"]),
			});
		});

		it.effect("DeclaredVersion is what the root index declares, and moves only when that does", () =>
			Effect.gen(function* () {
				const { values, give } = seen<Option.Option<string>>();
				const reader = probe({
					id: "declared",
					code: "config-okf-version-stale",
					scope: "bundle",
					reads: { value: Facts.DeclaredVersion },
					give,
				});
				const engine = yield* started({ checks: [reader.check] });
				assert.deepStrictEqual(values, [Option.some("0.2")]);
				// The index text moves and the version does not.
				assert.deepStrictEqual(
					ran(
						yield* validateRoot(engine, "edit", [
							{ _tag: "DocumentChanged", path: INDEX, text: rootIndex("0.2", "More.") },
						]),
					),
					[],
				);
				const raised = yield* validateRoot(engine, "edit", [
					{ _tag: "DocumentChanged", path: INDEX, text: rootIndex("0.3") },
				]);
				assert.deepStrictEqual(ran(raised), ["declared:"]);
				assert.deepStrictEqual(values.at(-1), Option.some("0.3"));
			}).pipe(Effect.provide(enginePlatform({ ...SEED, [INDEX]: rootIndex("0.2") }))),
		);

		it.effect("DeclaredVersion is None for a bundle with no root index", () =>
			Effect.gen(function* () {
				const { values, give } = seen<Option.Option<string>>();
				const reader = probe({
					id: "declared",
					code: "config-okf-version-stale",
					scope: "bundle",
					reads: { value: Facts.DeclaredVersion },
					give,
				});
				yield* started({ checks: [reader.check] });
				assert.deepStrictEqual(values, [Option.none()]);
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);
	});

	describe("Walk", () => {
		it("is the walk's findings, then the finding of each refused read, in load order", () => {
			const facts = FactGraph.make();
			const documents = makeDocuments(facts);
			const unreadable = finding("locked", "walk-unreadable", "could not be read");
			const escaped = finding("leak.md", "symlink-escape", "leaves the bundle");
			const changed = finding("b.md", "read-changed", "changed while it was read");
			facts.commit(
				documents.commitRead(ROOT, {
					root: ROOT,
					files: ["a.md", "b.md", "c.md"],
					walk: [unreadable, escaped],
					entries: [
						{ file: "a.md", text: moduleConcept("A") },
						{ file: "b.md", refused: changed },
						{ file: "c.md", text: moduleConcept("C") },
					],
				}),
			);
			const read = facts.get(documents.walkFindings(ROOT));
			assert.isTrue(read._tag === "Success");
			assert.deepStrictEqual(read._tag === "Success" ? read.success : undefined, [unreadable, escaped, changed]);
		});

		it.effect("moves with the walk and the reads that were refused, and not with a keystroke", () =>
			Effect.gen(function* () {
				const seen: Array<ReadonlyArray<Diagnostic>> = [];
				const reader = probe({
					id: "walk",
					code: "walk-unreadable",
					scope: "bundle",
					reads: { value: Facts.Walk },
					give: ({ values }) => {
						seen.push(values.value as ReadonlyArray<Diagnostic>);
						return [];
					},
				});
				const engine = yield* started({ checks: [reader.check] });
				assert.deepStrictEqual(seen, [[]]);
				const typed = yield* validateRoot(engine, "edit", [
					{ _tag: "DocumentOpened", path: A, text: moduleConcept("A", "See [B](b.md#intro). Typed.") },
				]);
				assert.deepStrictEqual(ran(typed), []);
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);
	});

	describe("the load-time checks", () => {
		const TREE = Object.fromEntries(
			Object.entries(INTERLEAVED_TREE.committed)
				.filter(([path]) => path.startsWith("okf/"))
				.map(([path, text]) => [`/repo/${path}`, text]),
		);
		const WITHOUT_BOTH = { ...sessionConfig(), lint: {} } satisfies OkfitConfig;

		/** The runner alone over `checks`: the bundle read from memory, every check run, the diagnostics it stored. */
		const reportOf = (checks: ReadonlyArray<AnyCheck>, config: OkfitConfig) =>
			Effect.gen(function* () {
				const read = yield* Bundle.read({ root: ROOT });
				const facts = FactGraph.make();
				const documents = makeDocuments(facts);
				const inputs = facts.source("inputs", Option.some(stepInputs(ROOT, { config })));
				const runner = makeRunner({
					facts,
					documents,
					checks,
					context: Context.empty() as never,
					inputsOf: () => inputs,
				});
				facts.commit(documents.commitRead(ROOT, read));
				const files = [...(documents.files(ROOT) ?? [])];
				const owed = runner.due(ROOT, "full", files, { now: NOW, refresh: false });
				facts.commit(yield* runner.run(owed, NOW));
				const bundle = Bundle.assemble(read, new Map());
				return { bundle, stored: runner.diagnosticsOf(ROOT, "full") };
			});
		const byFile = (list: ReadonlyArray<Diagnostic>) => {
			const groups = new Map<string, Array<string>>();
			for (const entry of list)
				groups.set(entry.file, [...(groups.get(entry.file) ?? []), `${entry.code}:${entry.severity}:${entry.message}`]);
			return Object.fromEntries(groups);
		};

		it.effect(
			"the checks alone give the load-time group of the interleaved bundle: each file's findings in the load's order, at the configured severity",
			() =>
				Effect.gen(function* () {
					const config = { ...WITHOUT_BOTH, lint: { legacy_timestamp: "error" } } satisfies OkfitConfig;
					const { bundle, stored } = yield* reportOf([CoreChecks.loadWalk, CoreChecks.loadDocument], config);
					const expected = loadTimeLint(bundle, (code: LintCode) => OkfitConfigNS.severityFor(config, code));
					// Non-vacuity: the fixture has load-time findings of two codes in three files, one at the severity it was moved to.
					assert.deepStrictEqual(expected.map(({ file, code }) => `${file}:${code}`).sort(), [
						"a-b.md:value-unknown",
						"a.b.md:legacy-timestamp",
						"a.md:value-unknown",
					]);
					assert.strictEqual(expected.find(({ code }) => code === "legacy-timestamp")?.severity, "error");
					// Cross-file order is not binding; the order inside a file is.
					assert.deepStrictEqual(byFile(stored), byFile(expected));
				}).pipe(Effect.provide(enginePlatform(TREE))),
		);

		it.effect("a code set off drops its findings and leaves the other codes of load-document in place", () =>
			Effect.gen(function* () {
				const config = { ...WITHOUT_BOTH, lint: { value_unknown: "off" } } satisfies OkfitConfig;
				const { stored } = yield* reportOf([CoreChecks.loadWalk, CoreChecks.loadDocument], config);
				assert.deepStrictEqual(
					stored.map(({ file, code }) => `${file}:${code}`),
					["a.b.md:legacy-timestamp"],
				);
				// Every code of a check off stops it altogether.
				const none = yield* reportOf([CoreChecks.loadWalk, CoreChecks.loadDocument], {
					...WITHOUT_BOTH,
					lint: { value_unknown: "off", legacy_timestamp: "off" },
				} satisfies OkfitConfig);
				assert.deepStrictEqual(none.stored, []);
			}).pipe(Effect.provide(enginePlatform(TREE))),
		);

		it.effect(
			"the engine's own report carries the group once: the coarse step leaves out the codes the checks run",
			() =>
				Effect.gen(function* () {
					const engine = yield* started({ checks: [CoreChecks.loadWalk, CoreChecks.loadDocument] });
					const files = yield* engine.bundleDiagnostics(ROOT);
					const load = [...files.values()]
						.flat()
						.filter(({ code }) => code === "value-unknown" || code === "legacy-timestamp");
					assert.deepStrictEqual(load.map(({ file, code }) => `${file}:${code}`).sort(), [
						"a-b.md:value-unknown",
						"a.b.md:legacy-timestamp",
						"a.md:value-unknown",
					]);
				}).pipe(Effect.provide(enginePlatform(TREE))),
		);
	});

	describe("a check that requires git", () => {
		it.effect("an edit event on a fresh engine runs no git command and does not run the check", () => {
			const dying = countingGit();
			const runs: Array<string> = [];
			return Effect.gen(function* () {
				const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [gitProbe(runs)] });
				yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
				// The first event the engine sees is an edit (`--skip-provenance`, or a keystroke before any `full` event).
				const outcome = yield* validateRoot(engine, "edit");
				assert.strictEqual(validatedOf(outcome.bundles.get(ROOT)).bundle.concepts.size, 2);
				assert.deepStrictEqual(ran(outcome), []);
				assert.deepStrictEqual(runs, []);
				assert.strictEqual(dying.calls(), 0);
			}).pipe(Effect.provide(enginePlatform(SEED, { git: dying.git, history: dying.history })));
		});

		it.effect("a full event reads the git revision and runs it (the control for the edit event above)", () => {
			const working = revisionGit();
			const runs: Array<string> = [];
			return Effect.gen(function* () {
				yield* started({ checks: [gitProbe(runs)] });
				assert.deepStrictEqual(runs, ["a.md", "b.md"]);
				assert.isTrue(working.recorder.called("treeIdentity"));
				assert.isTrue(working.recorder.called("stamp"));
			}).pipe(Effect.provide(enginePlatform(SEED, { git: working.layer })));
		});

		it.effect("a full event with an unchanged git revision reuses its result; a moved HEAD runs it again", () => {
			const working = revisionGit();
			const runs: Array<string> = [];
			return Effect.gen(function* () {
				const engine = yield* started({ checks: [gitProbe(runs)] });
				assert.deepStrictEqual(runs, ["a.md", "b.md"]);
				const unchanged = yield* validateRoot(engine, "full");
				assert.deepStrictEqual(ran(unchanged), []);
				assert.lengthOf(runs, 2);
				// Control: the revision is what held it back, not a check that cannot run again.
				working.head.value = "bbbb";
				const moved = yield* validateRoot(engine, "full");
				assert.deepStrictEqual(ran(moved), ["git-probe:a.md", "git-probe:b.md"]);
				assert.lengthOf(runs, 4);
			}).pipe(Effect.provide(enginePlatform(SEED, { git: working.layer })));
		});

		it.effect("a keystroke after a full event does not read git and keeps the result", () => {
			const working = revisionGit();
			const runs: Array<string> = [];
			return Effect.gen(function* () {
				const engine = yield* started({ checks: [gitProbe(runs)] });
				working.recorder.clear();
				working.head.value = "bbbb";
				const keystroke = yield* validateRoot(engine, "edit", [
					{ _tag: "DocumentOpened", path: A, text: moduleConcept("A", "See [B](b.md#intro). More prose.") },
				]);
				// The document the check read moved, but a git check is owed on a `full` event only.
				assert.deepStrictEqual(ran(keystroke), []);
				assert.deepStrictEqual(working.recorder.calls, []);
				// The save reads the new revision and runs the check for the document whose text moved and for the rest.
				const save = yield* validateRoot(engine, "full");
				assert.deepStrictEqual(ran(save), ["git-probe:a.md", "git-probe:b.md"]);
			}).pipe(Effect.provide(enginePlatform(SEED, { git: working.layer })));
		});

		it.effect("a full event over a bundle no check asks git about spawns no git at all", () => {
			const dying = countingGit();
			const runs: Array<string> = [];
			return Effect.gen(function* () {
				const engine = yield* started({ checks: [gitProbe(runs, "git-probe", () => false)] });
				// The check ran for both documents and asked git nothing; the git revision was never read, so a bundle that
				// needs no git cannot be refused by the repository's config either.
				assert.deepStrictEqual(runs, ["a.md", "b.md"]);
				assert.strictEqual(dying.calls(), 0);
				const again = yield* validateRoot(engine, "full");
				assert.deepStrictEqual(ran(again), []);
				assert.strictEqual(dying.calls(), 0);
				const files = yield* engine.bundleDiagnostics(ROOT);
				assert.isFalse([...files.values()].flat().some(({ message }) => message.includes("git-probe")));
			}).pipe(Effect.provide(enginePlatform(SEED, { git: dying.git, history: dying.history })));
		});

		it.effect(
			"only a document that asked git is owed again when the revision moves, and git is read once an event",
			() => {
				const working = revisionGit();
				const runs: Array<string> = [];
				return Effect.gen(function* () {
					const engine = yield* started({ checks: [gitProbe(runs, "git-probe", (file) => file === "a.md")] });
					assert.lengthOf(working.recorder.callsTo("stamp"), 1);
					// Nothing moved: the revision is read (a result made at one is held), and nothing reruns.
					const unchanged = yield* validateRoot(engine, "full");
					assert.deepStrictEqual(ran(unchanged), []);
					assert.lengthOf(working.recorder.callsTo("stamp"), 2);
					working.head.value = "bbbb";
					const moved = yield* validateRoot(engine, "full");
					assert.deepStrictEqual(ran(moved), ["git-probe:a.md"]);
					assert.lengthOf(working.recorder.callsTo("stamp"), 3);
				}).pipe(Effect.provide(enginePlatform(SEED, { git: working.layer })));
			},
		);

		it.effect("a file created with HEAD and the index unchanged is seen by the next full event", () => {
			const working = revisionGit();
			const seen: Array<ReadonlyArray<string>> = [];
			return Effect.gen(function* () {
				const engine = yield* started({ checks: [worktreeProbe(seen)] });
				assert.deepStrictEqual(seen, [[], []]);
				working.untracked.push("okf/new.md");
				const stamps = working.recorder.callsTo("stamp").length;
				const later = yield* validateRoot(engine, "full");
				// The git revision did not move, yet the check that reads the work tree runs again and sees the new file.
				assert.deepStrictEqual(ran(later), ["worktree-probe:a.md", "worktree-probe:b.md"]);
				assert.deepStrictEqual(seen.slice(2), [["okf/new.md"], ["okf/new.md"]]);
				assert.lengthOf(working.recorder.callsTo("stamp"), stamps + 1);
			}).pipe(Effect.provide(enginePlatform(SEED, { git: working.layer })));
		});

		it.effect(
			"a git that cannot answer owes the check again on every full event, and a git that answers keeps it",
			() => {
				const working = revisionGit();
				const runs: Array<string> = [];
				return Effect.gen(function* () {
					const engine = yield* started({ checks: [tolerantGitProbe(runs)] });
					assert.deepStrictEqual(runs, ["a.md", "b.md"]);
					working.down.value = true;
					// Each event reads a revision no other read gave, so a result made at one is never held for the next.
					for (const event of [1, 2, 3]) {
						const down = yield* validateRoot(engine, "full");
						assert.deepStrictEqual(ran(down), ["git-probe:a.md", "git-probe:b.md"], `unavailable event ${event}`);
					}
					assert.lengthOf(runs, 8);
					// It answers again: the result made while it could not is not the repository's, so it is owed once more.
					working.down.value = false;
					const back = yield* validateRoot(engine, "full");
					assert.deepStrictEqual(ran(back), ["git-probe:a.md", "git-probe:b.md"]);
					// Control: at a revision git did answer, the result is held.
					assert.deepStrictEqual(ran(yield* validateRoot(engine, "full")), []);
				}).pipe(Effect.provide(enginePlatform(SEED, { git: working.layer })));
			},
		);

		it.effect("a check that declares git is not owed when every code it gives is off", () => {
			const working = revisionGit();
			const runs: Array<string> = [];
			return Effect.gen(function* () {
				yield* started({ checks: [gitProbe(runs)] }, sessionConfig({ footnote_undefined: "off" }));
				assert.deepStrictEqual(runs, []);
				assert.isFalse(working.recorder.called("treeIdentity"));
			}).pipe(Effect.provide(enginePlatform(SEED, { git: working.layer })));
		});
	});

	describe("a registry the engine cannot run is refused when the runner is made", () => {
		const build = (checks: Parameters<typeof makeRunner>[0]["checks"]) => {
			const facts = FactGraph.make();
			return () =>
				makeRunner({
					facts,
					documents: makeDocuments(facts),
					checks,
					context: Context.empty() as never,
					inputsOf: () => facts.source("inputs", Option.none()),
				});
		};

		it("a read the engine cannot supply", () => {
			const foreign: FactKey<unknown> = { _tag: "FactKey", name: "Foreign", scope: "bundle" };
			const { check } = probe({ id: "foreign", code: "footnote-undefined", scope: "bundle", reads: { foreign } });
			assert.throws(build([check]), /reads "foreign" \(Foreign\), which the engine cannot supply/);
			// Control: the same check reading a fact the engine supplies is accepted.
			const supplied = probe({
				id: "supplied",
				code: "footnote-undefined",
				scope: "bundle",
				reads: { bundle: Facts.Bundle },
			});
			assert.doesNotThrow(build([supplied.check]));
		});

		it("a set-scope check that is implemented, and two checks with one id", () => {
			const wide = probe({ id: "wide", code: "footnote-undefined", scope: "set", reads: {} });
			assert.throws(build([wide.check]), /scope "set"/);
			// A planned one never runs, so it is accepted.
			const planned = probe({ id: "wide", code: "footnote-undefined", scope: "set", reads: {}, status: "planned" });
			assert.doesNotThrow(build([planned.check]));
			const twin = probe({ id: "twin", code: "footnote-undefined", scope: "bundle", reads: {} });
			assert.throws(build([twin.check, twin.check]), /Two checks are registered under the id "twin"/);
		});
	});
});
