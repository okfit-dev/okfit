import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { finding, hostile } from "../utils/checks.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt } from "../utils/engine.js";
import { hostileBuiltin, resolvedProfile, resolverOver } from "../utils/profiles.js";

// What a profile check says reaches every front end, and a profile is third-party code. The runner cleans the text of a
// finding of a check that is not built in where it admits it, so no front end has to know which bundle it ran over.

/** ESC, a right-to-left override and a line break, built from code points. */
const HOSTILE = `plain ${String.fromCodePoint(0x1b)}[31mred ${String.fromCodePoint(0x202e)} rlo\nline2`;
const NOTHING = Object.create(null) as unknown;

const assertPlain = (text: string) => {
	assert.isFalse(text.includes(String.fromCodePoint(0x1b)), "no ESC");
	assert.isFalse(text.includes(String.fromCodePoint(0x202e)), "no RLO");
	assert.isFalse(text.includes("\n"), "no line break");
	assert.isTrue(text.includes("plain") && text.includes("line2"), text);
};

const tree = { [`${ROOT}/a.md`]: moduleConcept("A") };

/** The messages of the bundle-level findings of `hx/c` after a full event over a profile whose check does `run`. */
const messagesOf = (run: Parameters<typeof hostileBuiltin>[0]) =>
	Effect.gen(function* () {
		const profile = yield* resolvedProfile("hx");
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig(), profile }))]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return ((yield* engine.bundleDiagnostics(ROOT)).get("") ?? [])
			.filter((diagnostic) => diagnostic.code === "hx/c")
			.map((diagnostic) => diagnostic.message);
	}).pipe(Effect.provide(Layer.mergeAll(enginePlatform(tree), resolverOver([hostileBuiltin(run)]))));

describe("the text of a profile check's findings", () => {
	it.effect("a returned message is one plain line", () =>
		Effect.gen(function* () {
			const messages = yield* messagesOf((api) =>
				Effect.succeed([api.Diagnostic.make({ file: "", code: "hx/c", severity: "error", message: HOSTILE })]),
			);
			assert.strictEqual(messages.length, 1);
			assertPlain(messages[0] ?? "");
		}),
	);

	it.effect(
		"a long message keeps its whole tail, and a hostile one of the same length is clean all the way through",
		() =>
			Effect.gen(function* () {
				const TAIL = "; re-render it, then run okfit sync --publication publications/page";
				const long = `${"stale ".repeat(200)}${TAIL}`;
				const hostileLong = `${HOSTILE} ${long.replaceAll("stale", `st${String.fromCodePoint(0x1b)}al${String.fromCodePoint(0x202e)}e`)}`;
				assert.isAbove(long.length, 1000);
				const [kept] = yield* messagesOf((api) =>
					Effect.succeed([api.Diagnostic.make({ file: "", code: "hx/c", severity: "error", message: long })]),
				);
				assert.strictEqual(kept, long.trim());
				const [cleaned] = yield* messagesOf((api) =>
					Effect.succeed([api.Diagnostic.make({ file: "", code: "hx/c", severity: "error", message: hostileLong })]),
				);
				assert.isAbove((cleaned ?? "").length, 1000);
				assert.isTrue((cleaned ?? "").endsWith(TAIL), (cleaned ?? "").slice(-80));
				assertPlain(cleaned ?? "");
				// Unlike the first, a failure's own text (an `aboutCheck` finding) is not cut either.
				const [failed] = yield* messagesOf(() => Effect.fail(long));
				assert.isTrue((failed ?? "").endsWith(TAIL), (failed ?? "").slice(-80));
			}),
	);

	it.effect("a failure with a string, and a failure with an Error, are one plain line each", () =>
		Effect.gen(function* () {
			for (const failure of [HOSTILE, new Error(HOSTILE)]) {
				const messages = yield* messagesOf(() => Effect.fail(failure));
				assert.strictEqual(messages.length, 1);
				assert.isTrue((messages[0] ?? "").startsWith('check "hx/c" failed: '), messages[0]);
				assertPlain(messages[0] ?? "");
			}
		}),
	);

	it.effect("a diagnostic it could not build names the field and the values it takes, on one bounded line", () =>
		Effect.gen(function* () {
			const messages = yield* messagesOf((api) =>
				Effect.sync(() => [
					api.Diagnostic.make({ file: "", code: "hx/c", severity: "warn" as "warning", message: "x" }),
				]),
			);
			assert.deepStrictEqual(messages, [
				'check "hx/c" failed: Schema validation failed: severity: Expected "error" | "warning" | "info"',
			]);
			// A code that is none is judged against every code there is, and one key is the plugin's own text.
			const [long = ""] = yield* messagesOf((api) =>
				Effect.sync(() => [
					api.Diagnostic.make({ file: "", code: `No${HOSTILE}` as "stale", severity: "warning", message: "x" }),
				]),
			);
			assert.include(long, "Schema validation failed: code: Expected");
			assert.isBelow(long.length, 600);
			assert.isFalse(long.includes("\n"), long);
		}),
	);

	it.effect("a failure with a value that is no Error names the bundle, never the root", () =>
		Effect.gen(function* () {
			const messages = yield* messagesOf(() => Effect.fail(`cannot read ${ROOT}/a.md`));
			assert.deepStrictEqual(messages, ['check "hx/c" failed: cannot read <bundle>/a.md']);
		}),
	);

	it.effect("the finding for an undeclared code names the bundle, never the root", () =>
		Effect.gen(function* () {
			const messages = yield* messagesOf((api) =>
				Effect.succeed([
					api.Diagnostic.make({ file: "", code: "hx/c", severity: "error", message: "fine" }),
					{ file: "", code: `${ROOT}/a.md`, severity: "error", message: "stray" } as never,
				]),
			);
			assert.isTrue(
				messages.some((message) => message.includes("did not declare: <bundle>/a.md")),
				messages.join(" | "),
			);
			assert.isFalse(
				messages.some((message) => message.includes(ROOT)),
				messages.join(" | "),
			);
		}),
	);

	it.effect("a check that throws, and one that fails with an Error, name the bundle and never the root", () =>
		Effect.gen(function* () {
			const thrown = yield* messagesOf((() => {
				throw new Error(`cannot read ${ROOT}/a.md`);
			}) as never);
			assert.deepStrictEqual(thrown, ['check "hx/c" failed: cannot read <bundle>/a.md']);
			const failed = yield* messagesOf(() => Effect.fail(new Error(`cannot read ${ROOT}/b.md`)));
			assert.deepStrictEqual(failed, ['check "hx/c" failed: cannot read <bundle>/b.md']);
		}),
	);

	it.effect("a message that already says <bundle> reads the same once scrubbed again", () =>
		Effect.gen(function* () {
			const messages = yield* messagesOf(() => Effect.fail(new Error(`cannot read <bundle>/a.md under ${ROOT}`)));
			assert.deepStrictEqual(messages, ['check "hx/c" failed: cannot read <bundle>/a.md under <bundle>']);
		}),
	);

	it.effect("the finding for a result that is not a list names the check and quotes nothing of it", () =>
		Effect.gen(function* () {
			const messages = yield* messagesOf(() => Effect.succeed(NOTHING as never));
			assert.strictEqual(messages.length, 1);
			assert.isTrue((messages[0] ?? "").startsWith('check "hx/c" failed: '), messages[0]);
		}),
	);

	it.effect(
		"an absolute path in what it throws or fails with is not in the finding, and the bundle's own paths are",
		() =>
			Effect.gen(function* () {
				for (const run of [
					() => Effect.fail(new Error(`no /Users/someone/x/y.js for ${ROOT}/sub/dir/a.md (file:///opt/z.js)`)),
					(() => {
						throw `no /Users/someone/x/y.js for ${ROOT}/sub/dir/a.md (file:///opt/z.js)`;
					}) as never,
				]) {
					const [message = ""] = yield* messagesOf(run);
					assert.include(message, "no <path> for <bundle>/sub/dir/a.md (<path>");
					assert.notInclude(message, "/Users");
					assert.notInclude(message, "/opt");
				}
			}),
	);

	it.effect("what it gives instead of an Effect or a list is one finding, a rejected promise among them", () =>
		Effect.gen(function* () {
			const late = () => Promise.reject(new Error("late"));
			for (const [run, says] of [
				[() => 42, "its run did not return an Effect"],
				[late, "its run returned a promise, not an Effect"],
				[() => Effect.succeed(late() as unknown), "not a list of diagnostics"],
				[() => Effect.succeed([late()]), "malformed"],
			] as const) {
				const messages = yield* messagesOf(run as never);
				assert.lengthOf(messages, 1);
				assert.include(messages[0], says);
			}
		}),
	);

	it.effect("a diagnostic is read once, and one that throws while it is read fails the check alone", () =>
		Effect.gen(function* () {
			const given = (message: () => string) =>
				Effect.succeed([
					{
						file: "",
						code: "hx/c",
						severity: "error",
						get message() {
							return message();
						},
					},
				]);
			const [thrown = ""] = yield* messagesOf(() =>
				given(() => {
					throw new Error("getter boom");
				}),
			);
			assert.include(thrown, 'check "hx/c" failed: ');
			assert.include(thrown, "getter boom");
			let reads = 0;
			const once = yield* messagesOf(() =>
				given(() => {
					reads += 1;
					if (reads > 1) throw new Error("read twice");
					return "fine";
				}),
			);
			assert.deepStrictEqual(once, ["fine"]);
		}),
	);

	it.effect("a built-in check's message is left as it wrote it", () =>
		Effect.gen(function* () {
			const engine = yield* makeGivenEngine(
				{ disabledChecks: NO_GIT_CHECKS },
				{
					checks: [
						hostile({
							id: "builtin",
							code: "footnote-undefined",
							run: () => Effect.succeed([finding("", "footnote-undefined", HOSTILE)]),
						}),
					],
				},
			);
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig(), profile: Option.none() }))]);
			yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			const messages = ((yield* engine.bundleDiagnostics(ROOT)).get("") ?? []).map(({ message }) => message);
			assert.deepStrictEqual(messages, [HOSTILE]);
		}).pipe(Effect.provide(enginePlatform(tree))),
	);
});
