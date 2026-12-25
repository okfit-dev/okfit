import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt } from "../utils/engine.js";
import { hostileBuiltin } from "../utils/profiles.js";

// A profile is third-party code, and a front end opens the file a finding names (the language server joins it to the
// bundle's root). So a finding's `file` is a place inside the bundle, or the check's findings are one failure.

const cp = String.fromCodePoint;
const tree = { [`${ROOT}/a.md`]: moduleConcept("A") };

/** Every diagnostic of `hx/c` after a full event over a profile whose check does `run`, by the file it names. */
const filesOf = (run: Parameters<typeof hostileBuiltin>[0]) =>
	Effect.gen(function* () {
		const profile = yield* ProfileResolver.use((resolver) => resolver.resolve("hx"));
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig(), profile }))]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return new Map(
			[...(yield* engine.bundleDiagnostics(ROOT)).entries()]
				.map(([file, found]) => [file, found.filter(({ code }) => code === "hx/c")] as const)
				.filter(([, found]) => found.length > 0),
		);
	}).pipe(
		Effect.provide(Layer.mergeAll(enginePlatform(tree), ProfileResolver.layer({ builtins: [hostileBuiltin(run)] }))),
	);

const HOSTILE_FILES: ReadonlyArray<readonly [string, string]> = [
	["an absolute path", "/etc/passwd"],
	["a path that climbs out", "../../etc/passwd"],
	["a path that climbs in the middle", "notes/../../x.md"],
	["an empty segment", "notes//a.md"],
	["a trailing slash", "notes/"],
	["a dot segment", "./a.md"],
	["a backslash", "notes\\a.md"],
	["a drive", "C:\\x.md"],
	["an escape character", `a${cp(0x1b)}[31m.md`],
	["a right-to-left override", `a${cp(0x202e)}md.exe`],
	["a line break", "a\nb.md"],
	["a NUL", `a${cp(0)}.md`],
	["a zero-width space", `a${cp(0x200b)}.md`],
];

describe("the file of a profile check's finding", () => {
	for (const [label, file] of HOSTILE_FILES) {
		it.effect(`${label} makes the check's findings one failure finding`, () =>
			Effect.gen(function* () {
				const files = yield* filesOf((api) =>
					Effect.succeed([
						api.Diagnostic.make({ file: "a.md", code: "hx/c", severity: "error", message: "fine" }),
						api.Diagnostic.make({ file, code: "hx/c", severity: "error", message: "elsewhere" }),
					]),
				);
				assert.deepStrictEqual([...files.keys()], [""]);
				const [failure, ...rest] = files.get("") ?? [];
				assert.lengthOf(rest, 0);
				assert.strictEqual(failure?.severity, "error");
				assert.isTrue(
					(failure?.message ?? "").startsWith(
						'check "hx/c" gave a diagnostic for a file that is no place in the bundle: ',
					),
				);
				// Nothing of the file leaves raw: the message is one plain line.
				assert.notMatch(failure?.message ?? "", /[\p{Cc}\u202e\u200b]/u);
			}),
		);
	}

	it.effect("a file under the bundle's root names the bundle, never the root", () =>
		Effect.gen(function* () {
			const files = yield* filesOf((api) =>
				Effect.succeed([
					api.Diagnostic.make({ file: `${ROOT}/a.md`, code: "hx/c", severity: "error", message: "elsewhere" }),
				]),
			);
			const [failure] = files.get("") ?? [];
			assert.isTrue((failure?.message ?? "").includes("<bundle>/a.md"), failure?.message);
			assert.isFalse((failure?.message ?? "").includes(ROOT), failure?.message);
		}),
	);

	it.effect("a place inside the bundle, and the empty file of a bundle-level finding, stand", () =>
		Effect.gen(function* () {
			const files = yield* filesOf((api) =>
				Effect.succeed(
					["", "a.md", "notes/deep/a.md", "not yet written.md", "caf\u00e9.md"].map((file) =>
						api.Diagnostic.make({ file, code: "hx/c", severity: "error", message: `at ${file}` }),
					),
				),
			);
			assert.deepStrictEqual([...files.keys()].toSorted(), [
				"",
				"a.md",
				"caf\u00e9.md",
				"not yet written.md",
				"notes/deep/a.md",
			]);
		}),
	);
});
