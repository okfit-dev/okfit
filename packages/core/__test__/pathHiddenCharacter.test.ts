import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { Effect, Layer, Path } from "effect";
import { Bundle } from "../src/Bundle.js";
import { CoreChecks } from "../src/CoreChecks.js";
import { Derive } from "../src/Derive.js";
import type { Diagnostic } from "../src/Diagnostic.js";
import { hiddenPathMessages } from "../src/index.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { CHECK_NOW } from "./utils/checkRun.js";

const CODE = "path-hidden-character";
const NOTE = "---\ntype: Note\n---\n\n# Note\n";

/** The findings in a bundle whose files have these names, through the real walk. */
const found = (...files: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const seed = Object.fromEntries(files.map((file) => [`/b/${file}`, NOTE]));
		const bundle = yield* Bundle.load({ root: "/b" }).pipe(
			Effect.provide(Layer.mergeAll(MemoryFileSystem.layerWith(seed), Path.layer)),
		);
		return yield* CoreChecks.pathHiddenCharacter.run({
			root: "/b",
			file: undefined,
			values: { layout: Derive.layout(bundle) },
			now: CHECK_NOW,
		});
	});
const messages = (diagnostics: ReadonlyArray<Diagnostic>) => diagnostics.map(({ message }) => message);

describe("path-hidden-character", () => {
	it.effect("shows a zero-width space of a file name, and carries it raw nowhere", () =>
		Effect.gen(function* () {
			const diagnostics = yield* found("index.md", "notes/a\u200bb.md", "notes/ab.md");
			assert.lengthOf(diagnostics, 1);
			assert.strictEqual(diagnostics[0]?.code, CODE);
			assert.strictEqual(diagnostics[0]?.file, "");
			assert.isUndefined(diagnostics[0]?.range);
			assert.include(diagnostics[0]?.message, 'The file name "a<U+200B>b.md" in "notes" holds');
			assert.notInclude(JSON.stringify(diagnostics), "\u200b");
		}),
	);

	it.effect("reports a directory once, however many files and directories are under it", () =>
		Effect.gen(function* () {
			const diagnostics = yield* found(
				"a\u202eb/one.md",
				"a\u202eb/two.md",
				"a\u202eb/deep/three.md",
				"a\u202eb/pic.png",
			);
			assert.lengthOf(diagnostics, 1);
			assert.include(diagnostics[0]?.message, 'The directory name "a<U+202E>b"');
			assert.notInclude(JSON.stringify(diagnostics), "\u202e");
		}),
	);

	it.effect("is not undone by missing-index, whose message shows the directory's character too", () =>
		Effect.gen(function* () {
			const layout = {
				files: ["a\u202eb/x.md"],
				indexDirs: new Set(["a\u202eb"]),
				readChangedIndexes: new Set<string>(),
			};
			const [one] = yield* CoreChecks.missingIndex.run({
				root: "/b",
				file: undefined,
				values: { layout },
				now: CHECK_NOW,
			});
			assert.strictEqual(one?.message, 'Directory "a<U+202E>b" has no index.md');
		}),
	);

	it.effect("reports a file and the directory it is in when each has one, and shows both characters", () =>
		Effect.gen(function* () {
			const shown = messages(yield* found("d\u200b/f\u2060.md"));
			assert.lengthOf(shown, 2);
			assert.include(shown[0], '"d<U+200B>"');
			assert.include(shown[1], '"f<U+2060>.md" in "d<U+200B>"');
		}),
	);

	it.effect("reports what a file path may not hold: tags, joiners, direction marks, controls, a selector", () =>
		Effect.gen(function* () {
			for (const [point, marker] of [
				[0xe0041, "<U+E0041>"],
				[0x200d, "<U+200D>"],
				[0x200f, "<U+200F>"],
				[0x1b, "<U+001B>"],
				[0x0a, "<U+000A>"],
				[0x09, "<U+0009>"],
				[0x2028, "<U+2028>"],
				[0xfe0f, "<U+FE0F>"],
				[0xe000, "<U+E000>"],
			] as const) {
				const hidden = String.fromCodePoint(point);
				const diagnostics = yield* found(`x${hidden}y.png`);
				assert.lengthOf(diagnostics, 1, marker);
				assert.include(diagnostics[0]?.message, marker);
				assert.notInclude(diagnostics[0]?.message, hidden);
			}
		}),
	);

	it.effect("shows a joiner or a selector that does its work: a path may hold neither", () =>
		Effect.gen(function* () {
			for (const [name, marker] of [
				["\u{1F469}\u200d\u{1F4BB}.md", "<U+200D>"],
				["\u0645\u06cc\u200c\u0631\u0648\u0645.md", "<U+200C>"],
				["\u2764\ufe0f.md", "<U+FE0F>"],
			] as const) {
				const diagnostics = yield* found(name);
				assert.lengthOf(diagnostics, 1);
				assert.include(diagnostics[0]?.message, marker);
				assert.notMatch(JSON.stringify(diagnostics), /\u200c|\u200d|\ufe0f/u);
			}
		}),
	);

	it.effect("shows the character at the end of a long name in a deep directory", () =>
		Effect.gen(function* () {
			const deep = Array.from({ length: 12 }, () => "d".repeat(200)).join("/");
			const [message = ""] = messages(yield* found(`${deep}/${"n".repeat(240)}\u200b.md`));
			// Within the 500 characters another repository's finding is cut at.
			assert.include(message.slice(0, 500), "<U+200B>.md");
			assert.isBelow(message.length, 700);
		}),
	);

	it.effect("says nothing of an accent, composed or decomposed, of CJK, Persian, spaces or a plain emoji", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(
				yield* found("caf\u00e9.md", "cafe\u0301s.md", "知識/概念.md", "دانش.md", "two words.md", "🚀.md", "index.md"),
				[],
			);
		}),
	);

	it.effect("gives the messages of one path, each directory of it included, as the whole bundle gives them", () =>
		Effect.gen(function* () {
			const path = "a\u202eb/c/d\u200b.md";
			assert.lengthOf(hiddenPathMessages(path), 2);
			assert.deepStrictEqual(hiddenPathMessages(path), messages(yield* found("ab/e.md", path)));
			assert.deepStrictEqual(hiddenPathMessages("ab/c/d.md"), []);
		}),
	);

	it("is a warning by default, set in [lint] like any other code", () => {
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, CODE), "warning");
		const off = { ...OkfitConfig.DEFAULTS, lint: { path_hidden_character: "off" as const } };
		assert.strictEqual(OkfitConfig.severityFor(off, CODE), "off");
	});
});
