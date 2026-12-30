import { assert, describe, it } from "@effect/vitest";
import type { AnyCheck, MarkdownFile, MarkdownSettings, OkfitConfig } from "@okfit/core";
import { Facts } from "@okfit/core";
import { Effect, Exit, Fiber } from "effect";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EngineChange } from "../../src/engine/events.js";
import { RepositoryConfigRefusedError } from "../../src/provenance/RepositoryGit.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { finding, probe } from "../utils/checks.js";
import {
	NO_GIT_CHECKS,
	closed,
	edited,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
	opened,
	validatedOf,
} from "../utils/engine.js";
import { testDepth } from "../utils/testDepth.js";

// The reference here is an engine that has no history: after each random event a new one is built over the same config and
// the same text, validated once on `full`, and must report the same and hold the same. It knows no rule about what a
// result depends on, where `runnerOracle.test.ts` compares with a runner that states the same rule in another way, so a
// rule that is wrong in both shows here. Some events are interrupted or refused half way. A failure names its seed.

const DEPTH = testDepth();
const SEEDS = { sample: 4, full: 30 }[DEPTH];
const TIMEOUT = { sample: 120_000, full: 600_000 }[DEPTH];
const STEPS = 25;

const DISK = ["d0.md", "d1.md", "sub/d2.md", "index.md"];
const EXTRA = ["e0.md", "sub/e1.md"];
/** What a finding may be about: a document, one that comes and goes, one that is never there, and no file. */
const NAMED = [...DISK, ...EXTRA, "missing.md", ""];
const GLOBS = ["**", "okf/d*.md", "okf/sub/**", "okf/e0.md", "okf/missing.md", "okf/none/**"];
const KINDS = ["concept", "index", "bundle-file"] as const;
const LEVELS = ["off", "info", "warn", "error"] as const;
const CODES = ["broken_links", "actor_email", "field_value_unknown", "footnote_undefined"] as const;

const random = (seed: number) => () => {
	seed = (seed * 1664525 + 1013904223) % 4294967296;
	return seed / 4294967296;
};

const textOf = (variant: number): string =>
	variant % 4 === 0 ? `# Plain ${variant}\n` : moduleConcept("T", `See [it](d1.md). ${"p".repeat(variant)}`);

/** What the check that stops an event does when it runs: nothing, unless a step armed it. */
interface Stop {
	how: Effect.Effect<never, RepositoryConfigRefusedError> | undefined;
}
const STOPS = [
	Effect.interrupt,
	Effect.fail(new RepositoryConfigRefusedError({ directory: "/repo", keys: ["core.fsmonitor"] })),
] as const;

/** Built-in checks, and one for each thing a result can take from the config: `off`, levels elsewhere, settings. */
const checksOf = (stop: Stop): ReadonlyArray<AnyCheck> => {
	const off = probe({
		id: "fr-off",
		code: "broken-links",
		alsoCodes: ["actor-email"],
		scope: "document",
		reads: {},
		give: ({ file }) => [finding(file ?? "", "actor-email", `off ${off.offs.at(-1)}`)],
	});
	return [
		...BUILTIN_CHECKS.filter((check) => check.kind === "memoized" && (check.requires ?? []).length === 0),
		off.check,
		// It names one file, another or none, as the length of the text goes.
		probe({
			id: "fr-elsewhere",
			code: "broken-links",
			alsoCodes: ["field-value-unknown"],
			scope: "document",
			reads: { markdown: Facts.Markdown },
			give: ({ file, values }) => {
				const about = NAMED[((values.markdown as MarkdownFile | undefined)?.text.length ?? 0) % (NAMED.length + 1)];
				return about === undefined
					? []
					: (["broken-links", "field-value-unknown"] as const).map((code) => finding(about, code, `from ${file}`));
			},
		}).check,
		probe({
			id: "fr-settings",
			code: "footnote-undefined",
			scope: "document",
			reads: { settings: Facts.MarkdownSettings },
			give: ({ file, values }) => [
				finding(file ?? "", "footnote-undefined", JSON.stringify([...(values.settings as MarkdownSettings)])),
			],
		}).check,
		// Last, so the runs before it have named their files by the time it stops the event.
		probe({
			id: "fr-stop",
			code: "required-key-missing",
			scope: "document",
			reads: { markdown: Facts.Markdown },
			effect: Effect.suspend(() => stop.how ?? Effect.succeed([])),
		}).check,
	];
};

const start = (stop: Stop) => makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: checksOf(stop) });

const reportOf = (engine: EngineShape, changes: ReadonlyArray<EngineChange>, tier: "edit" | "full") =>
	Effect.map(engine.dispatch(eventOf(changes, { validate: [ROOT], tier })), (outcome) => {
		const bundle = outcome.bundles.get(ROOT);
		return bundle?._tag === "Failed" ? undefined : [...validatedOf(bundle).current];
	});

const heldBy = (engine: EngineShape) => Effect.map(engine.runnerStats(), ({ held }) => held);

describe("the runner against an engine with no history", () => {
	it.effect(
		`reports and holds what a new engine does after random events, some of them cut short (${SEEDS} seeds)`,
		() =>
			Effect.gen(function* () {
				let found = 0;
				let stopped = 0;
				for (let seed = 1; seed <= SEEDS; seed++) {
					const next = random(seed);
					const pick = <A>(list: ReadonlyArray<A>): A => list[Math.floor(next() * list.length)] as A;
					const lint = () => Object.fromEntries(CODES.filter(() => next() < 0.4).map((code) => [code, pick(LEVELS)]));
					const override = () => ({
						...(next() < 0.7 ? { files: [pick(GLOBS)] } : { kinds: [pick(KINDS)] }),
						lint: lint(),
						...(next() < 0.5 ? { markdown: { rules: { line: { length: pick([1, 2]) } } } } : {}),
					});
					const stop: Stop = { how: undefined };
					const engine = yield* start(stop);
					const open = new Map<string, string>();
					let config: OkfitConfig = sessionConfig();
					const give = () => givenBundle(inputsAt(ROOT, { config }));
					yield* reportOf(engine, [give()], "full");
					for (let step = 0; step < STEPS; step++) {
						const file = `${ROOT}/${pick([...DISK, ...EXTRA])}`;
						const text = open.get(file);
						const roll = next();
						let change: EngineChange;
						if (roll < 0.35) {
							config = { ...sessionConfig(lint()), overrides: { a: override(), b: override() } };
							change = give();
						} else if (roll < 0.5 && text !== undefined) {
							open.delete(file);
							change = closed(file);
						} else {
							open.set(file, textOf(Math.floor(next() * 40)));
							change = (text === undefined ? opened : edited)(file, open.get(file) ?? "");
						}
						const tier = next() < 0.8 ? "edit" : "full";
						stop.how = next() < 0.25 ? pick(STOPS) : undefined;
						const exit = yield* reportOf(engine, [change], tier).pipe(
							Effect.forkChild,
							Effect.flatMap(Fiber.join),
							Effect.exit,
						);
						stop.how = undefined;
						let ours = Exit.isSuccess(exit) ? exit.value : undefined;
						if (ours === undefined) {
							stopped++;
							// Another change over what was cut short, or none: what is still owed must be known either way.
							if (next() < 0.5) continue;
							ours = yield* reportOf(engine, [], "edit");
						}
						const fresh = yield* start({ how: undefined });
						yield* fresh.dispatch(
							eventOf(
								[...open].map(([path, held]) => opened(path, held)),
								{ validate: "none" },
							),
						);
						const theirs = yield* reportOf(fresh, [give()], "full");
						const where = `seed ${seed} step ${step} ${tier} ${change._tag} ${JSON.stringify(config.overrides)}`;
						assert.deepStrictEqual(ours, theirs, `report, ${where}`);
						assert.deepStrictEqual(yield* heldBy(engine), yield* heldBy(fresh), `held, ${where}`);
						found += (ours ?? []).flatMap(([, entries]) => entries).length;
					}
				}
				// Control: there was something to compare, and events were cut short.
				assert.isAbove(found, SEEDS * STEPS);
				assert.isAbove(stopped, SEEDS);
			}).pipe(Effect.provide(enginePlatform(Object.fromEntries(DISK.map((file) => [`${ROOT}/${file}`, textOf(1)]))))),
		TIMEOUT,
	);
});
