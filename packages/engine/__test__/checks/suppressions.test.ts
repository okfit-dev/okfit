import { assert, describe, it } from "@effect/vitest";
import type { AnyCheck, OkfitConfig } from "@okfit/core";
import { DiagnosticRange, Facts } from "@okfit/core";
import type { Layer, Scope } from "effect";
import { Duration, Effect, Option } from "effect";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EngineChange } from "../../src/engine/events.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { finding, probe } from "../utils/checks.js";
import {
	NO_GIT_CHECKS,
	committing,
	edited,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
	opened,
	validatedOf,
} from "../utils/engine.js";

// The `okfit-disable` comments of a file through the engine: which findings leave the report, on either tier, and what the
// comments themselves earn when a check has not answered.

type Tables = Pick<OkfitConfig, "bundle" | "overrides" | "lint">;

const A = `${ROOT}/a.md`;
const LINK = "See [gone](gone.md) and https://example.com.";
const ON = { markdown: { no_bare_urls: "warn" } } as const;
const BOTH = "<!-- okfit-disable-next-line markdown/no-bare-urls, broken-links -->";

interface Options {
	readonly checks?: ReadonlyArray<AnyCheck>;
	readonly disabled?: ReadonlyArray<string>;
	readonly tier?: "edit" | "full";
}

/** An engine over `a.md` with `body`, validated once; what it answers after more changes, as `file code` and the text named. */
const started = (body: string, tables: Tables = { lint: ON }, options: Options = {}) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine(
			{ disabledChecks: new Set([...NO_GIT_CHECKS, ...(options.disabled ?? [])]) },
			options.checks === undefined ? {} : { checks: options.checks },
		);
		const inputs = (with_: Tables) =>
			givenBundle(inputsAt(ROOT, { config: { ...sessionConfig(), ...with_ }, projectRoot: "/repo" }));
		const text = { now: moduleConcept("A", body) };
		yield* committing(engine, [inputs(tables), opened(A, text.now)]);
		const after = (changes: ReadonlyArray<EngineChange>, tier: "edit" | "full" = "full") =>
			Effect.map(engine.dispatch(eventOf(changes, { validate: [ROOT], tier })), (outcome) =>
				[...validatedOf(outcome.bundles.get(ROOT)).current.values()].flat().map(({ code, message, severity }) => {
					const named = /names "([^"]*)"/.exec(message)?.[1];
					return `${code} ${severity}${named === undefined ? "" : ` ${named}`}`;
				}),
			);
		const edit = (next: string, tier: "edit" | "full" = "edit") => {
			text.now = moduleConcept("A", next);
			return after([edited(A, text.now)], tier);
		};
		return { after, edit, regive: (next: Tables) => after([inputs(next)]), first: yield* after([], options.tier) };
	});

const SEED = { [A]: moduleConcept("A"), [`${ROOT}/index.md`]: "# Index\n" };
const scoped = <A_, E>(effect: Effect.Effect<A_, E, Layer.Success<ReturnType<typeof enginePlatform>> | Scope.Scope>) =>
	effect.pipe(Effect.provide(enginePlatform(SEED)));
const BOTH_FOUND = ["broken-links warning", "markdown/no-bare-urls warning"];

describe("suppression comments, through the engine", () => {
	it.effect("one comment covers a core code and a markdown code on the next line, and nothing after it", () =>
		scoped(
			Effect.gen(function* () {
				const { first, edit } = yield* started(LINK);
				assert.deepStrictEqual(first, BOTH_FOUND);
				assert.deepStrictEqual(yield* edit(`${BOTH}\n${LINK}`), []);
				assert.deepStrictEqual(yield* edit(`${BOTH}\n${LINK}\n\n${LINK}`), BOTH_FOUND);
				assert.deepStrictEqual(yield* edit(LINK), BOTH_FOUND);
			}),
		),
	);

	it.effect("markdownlint's own comment still holds and is never called unused", () =>
		scoped(
			Effect.gen(function* () {
				const { first, edit } = yield* started(`<!-- markdownlint-disable-next-line MD034 -->\n${LINK}`);
				assert.deepStrictEqual(first, ["broken-links warning"]);
				assert.deepStrictEqual(yield* edit("<!-- markdownlint-disable MD034 -->\n\nText."), []);
			}),
		),
	);

	for (const tier of ["edit", "full"] as const) {
		it.effect(`says a comment is unused once what it covered is gone, and takes it back (${tier})`, () =>
			scoped(
				Effect.gen(function* () {
					const { edit } = yield* started(`${BOTH}\n${LINK}`);
					const unused = "suppression-unused warning";
					assert.deepStrictEqual(yield* edit(`${BOTH}\nSee [gone](gone.md).`, tier), [
						`${unused} markdown/no-bare-urls`,
					]);
					assert.deepStrictEqual(yield* edit(`${BOTH}\n${LINK}`, tier), []);
				}),
			),
		);
	}

	it.effect("reports a conformance code and an unknown one as invalid, at the levels the config gives", () =>
		scoped(
			Effect.gen(function* () {
				const body = "<!-- okfit-disable frontmatter-unclosed, nope, stale, broken-links -->";
				const { first, regive } = yield* started(body, { lint: { stale: "off" } });
				assert.deepStrictEqual(first, [
					"suppression-invalid warning frontmatter-unclosed",
					"suppression-invalid warning nope",
					"suppression-unused warning broken-links",
				]);
				assert.deepStrictEqual(
					yield* regive({ lint: { suppression_unused: "off", suppression_invalid: "error", stale: "off" } }),
					["suppression-invalid error frontmatter-unclosed", "suppression-invalid error nope"],
				);
				const gone = { files: ["okf/a.md"], lint: { suppression_unused: "off", suppression_invalid: "off" } } as const;
				assert.deepStrictEqual(yield* regive({ overrides: { gone } }), []);
			}),
		),
	);

	it.effect("still suppresses when both codes about comments are off", () =>
		scoped(
			Effect.gen(function* () {
				const { first, edit } = yield* started(LINK, {
					lint: { ...ON, suppression_unused: "off", suppression_invalid: "off" },
				});
				assert.deepStrictEqual(first, BOTH_FOUND);
				assert.deepStrictEqual(yield* edit(`${BOTH}\n${LINK}`), []);
				assert.deepStrictEqual(yield* edit(LINK), BOTH_FOUND);
			}),
		),
	);

	it.effect("does not call a comment unused for a check the front end switched off, or one that has not run", () =>
		scoped(
			Effect.gen(function* () {
				const body = "<!-- okfit-disable-file resource-untracked, broken-links -->\n\nText.";
				const off = yield* started(body, { lint: { resource_untracked: "warn" } });
				assert.deepStrictEqual(off.first, ["suppression-unused warning broken-links"]);
				// An opaque check waits for a `full` event.
				const opaque = probe({ id: "o", code: "resource-untracked", scope: "document", kind: "opaque", reads: {} });
				const { first, after } = yield* started(
					"<!-- okfit-disable-file resource-untracked -->\n\nText.",
					{ lint: { resource_untracked: "warn" } },
					{ checks: [...BUILTIN_CHECKS.filter(({ id }) => id !== "untracked"), opaque.check], tier: "edit" },
				);
				assert.deepStrictEqual(first, []);
				assert.deepStrictEqual(yield* after([]), ["suppression-unused warning resource-untracked"]);
			}),
		),
	);

	it.effect("holds its judgment while a keystroke withholds the finding a comment covered", () =>
		scoped(
			Effect.gen(function* () {
				const text = (lead: string) => `${lead}<!-- okfit-disable-next-line resource-untracked -->\nHere.`;
				const slow = probe({
					id: "o",
					code: "resource-untracked",
					scope: "document",
					kind: "opaque",
					reads: { document: Facts.Document },
					refresh: { maxAge: Duration.days(1) },
					give: ({ file = "", values }) => {
						if (file !== "a.md") return [];
						const source =
							(values.document as { concept?: { document: { source: string } } }).concept?.document.source ?? "";
						const range = DiagnosticRange.fromOffset(source, source.indexOf("Here"), 4);
						return [{ ...finding(file, "resource-untracked", "slow"), range }] as never;
					},
				});
				const { first, edit } = yield* started(
					text(""),
					{ lint: { resource_untracked: "warn" } },
					{ checks: [...BUILTIN_CHECKS.filter(({ id }) => id !== "untracked"), slow.check] },
				);
				assert.deepStrictEqual(first, []);
				assert.deepStrictEqual(yield* edit(text("One more.\n\n")), []);
				assert.deepStrictEqual(yield* edit(text("One more.\n\n"), "full"), []);
			}),
		),
	);

	it.effect("never hides that a check failed, and does not call its comment unused", () =>
		scoped(
			Effect.gen(function* () {
				const fails = probe({
					id: "p",
					code: "resource-untracked",
					scope: "document",
					reads: {},
					failWith: () => new Error("no luck"),
				});
				const { first } = yield* started(
					"<!-- okfit-disable-file resource-untracked -->\n\nText.",
					{ lint: { resource_untracked: "warn" } },
					{ checks: [...BUILTIN_CHECKS.filter(({ id }) => id !== "untracked"), fails.check] },
				);
				// One for each document: `a.md`, whose comment names the code, and the index.
				assert.deepStrictEqual(first, ["resource-untracked warning", "resource-untracked warning"]);
			}),
		),
	);

	it.effect("leaves a profile's code alone while the profile the config names is not loaded", () =>
		scoped(
			Effect.gen(function* () {
				const body = "<!-- okfit-disable recipes/no-photo -->";
				const missing = yield* started(body, { bundle: { path: "okf", profile: "recipes" } });
				assert.deepStrictEqual(missing.first, []);
				const none = yield* started(body, { bundle: { path: "okf", profile: "none" } });
				assert.deepStrictEqual(none.first, ["suppression-invalid warning recipes/no-photo"]);
				assert.isTrue(Option.isNone(inputsAt(ROOT).profile));
			}),
		),
	);

	it.effect("random edits of comments and text leave what an engine that starts on the last text reports", () =>
		scoped(
			Effect.gen(function* () {
				const pieces = [
					"Text.",
					LINK,
					BOTH,
					"<!-- okfit-disable broken-links -->",
					"<!-- okfit-enable broken-links -->",
					"<!-- okfit-disable-file markdown/* -->",
					"<!-- okfit-disable-next-line stale -->",
					"<!-- okfit-disable nope -->",
				];
				let seed = 7;
				const next = (below: number) => {
					seed = (seed * 1664525 + 1013904223) % 4294967296;
					return Math.floor((seed / 4294967296) * below);
				};
				const { edit, after } = yield* started("Text.");
				let suppressed = 0;
				for (let step = 0; step < 60; step++) {
					const body = Array.from(
						{ length: 1 + next(6) },
						() => `${pieces[next(pieces.length)]}\n${"\n".repeat(next(2))}`,
					).join("");
					const typed = yield* edit(body);
					const { first } = yield* started(body);
					// Every check here answers on a keystroke, so all three say the same.
					assert.deepStrictEqual(typed, first, `edit, step ${step}: ${JSON.stringify(body)}`);
					assert.deepStrictEqual(yield* after([]), first, `full, step ${step}: ${JSON.stringify(body)}`);
					if (body.includes("gone.md") && !first.some((entry) => entry.startsWith("broken-links"))) suppressed++;
				}
				// The comments did hide every broken link of some of the texts.
				assert.isAbove(suppressed, 2);
			}),
		),
	);
});
