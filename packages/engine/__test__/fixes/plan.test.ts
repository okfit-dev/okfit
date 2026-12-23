import { assert, describe, it } from "@effect/vitest";
import { MarkdownEdit } from "@effected/markdown";
import { Diagnostic, DiagnosticFix, DiagnosticRange, MarkdownFixes } from "@okfit/core";
import { Effect, Schema } from "effect";
import type { FixableFile } from "../../src/fixes/plan.js";
import { planFixes } from "../../src/fixes/plan.js";

type Edit = readonly [offset: number, length: number, content: string];

/** A finding over `text` with a fix of `edits`. */
const finding = (text: string, edits: ReadonlyArray<Edit>, options: { safe?: boolean; group?: string } = {}) =>
	Diagnostic.make({
		file: "a.md",
		code: options.group === undefined ? "broken-links" : "markdown/no-trailing-spaces",
		severity: "warning",
		message: "m",
		range: DiagnosticRange.fromOffset(text, edits[0]?.[0] ?? 0, 0),
		fix: DiagnosticFix.make({
			title: "Fix it",
			edits: edits.map(([offset, length, content]) => ({ offset, length, content })),
			safe: options.safe ?? true,
			...(options.group === undefined ? {} : { group: options.group }),
		}),
	});

/** Plans over one file; `check` gives the fixes of a text. Answers the final text, what it was asked, and the plan. */
const planOver = (text: string, check: (text: string) => ReadonlyArray<Diagnostic>) =>
	Effect.gen(function* () {
		const asked: Array<string> = [];
		const plan = yield* planFixes({
			check: (changed) =>
				Effect.sync((): ReadonlyArray<FixableFile> => {
					const now = changed.get("a.md") ?? text;
					asked.push(now);
					return [{ file: "a.md", text: now, diagnostics: check(now) }];
				}),
			applies: ({ fix }) => fix?.safe === true,
		});
		return { asked, plan, text: plan.edits[0]?.text ?? text };
	});

describe("planFixes", () => {
	it.effect("applies the fixes that do not meet in one round, and checks the result", () =>
		Effect.gen(function* () {
			const found = yield* planOver("abc", (text) =>
				text === "abc" ? [finding(text, [[2, 1, "C"]]), finding(text, [[0, 1, "A"]])] : [],
			);
			assert.deepStrictEqual(found.asked, ["abc", "AbC"]);
			assert.deepStrictEqual(found.plan, {
				edits: [{ path: "a.md", before: "abc", text: "AbC", codes: ["broken-links"] }],
				unsettled: [],
				settled: true,
			});
		}),
	);

	it.effect("the first of two that meet wins, whole; the loser waits for the next round, if it is still wanted", () =>
		Effect.gen(function* () {
			const check = (text: string) =>
				text === "abcd"
					? [
							finding(text, [[0, 2, "x"]]),
							// Two edits, one of which meets the first: neither is applied.
							finding(text, [
								[1, 1, "y"],
								[3, 1, "z"],
							]),
						]
					: text === "xcd"
						? [finding(text, [[2, 1, "z"]])]
						: [];
			const found = yield* planOver("abcd", check);
			assert.deepStrictEqual(found.asked, ["abcd", "xcd", "xcz"]);
			const dropped = yield* planOver("abcd", (text) => (text === "xcd" ? [] : check(text)));
			assert.strictEqual(dropped.text, "xcd");
		}),
	);

	it.effect("two inserts at one place are applied one a round", () =>
		Effect.gen(function* () {
			const found = yield* planOver("", (text) =>
				text.length < 2 ? [finding(text, [[0, 0, "+"]]), finding(text, [[0, 0, "+"]])] : [],
			);
			assert.deepStrictEqual(found.asked, ["", "+", "++"]);
		}),
	);

	it.effect("the markdown group is composed first and the others wait for the text it leaves", () =>
		Effect.gen(function* () {
			const found = yield* planOver("a  \nb  \n", (text) => {
				const spaces = text.indexOf("  ");
				return [
					...(text.includes("b") ? [finding(text, [[text.indexOf("b"), 1, "B"]])] : []),
					...(spaces < 0 ? [] : [finding(text, [[spaces, 2, ""]], { group: MarkdownFixes.group })]),
				];
			});
			assert.deepStrictEqual(found.asked, ["a  \nb  \n", "a\nb  \n", "a\nb\n", "a\nB\n"]);
			assert.deepStrictEqual(found.plan.edits[0]?.codes, ["broken-links", "markdown/no-trailing-spaces"]);
		}),
	);

	it.effect("a file that never settles is left out after ten rounds and named, with its codes", () =>
		Effect.gen(function* () {
			const found = yield* planOver("a", (text) => [finding(text, [[text.length, 0, "a"]])]);
			assert.lengthOf(found.asked, 11);
			assert.deepStrictEqual(found.plan, {
				edits: [],
				unsettled: [{ path: "a.md", codes: ["broken-links"] }],
				settled: false,
			});
		}),
	);

	it.effect("a file that settled is planned beside one that did not", () =>
		Effect.gen(function* () {
			const plan = yield* planFixes({
				check: (changed) =>
					Effect.sync(() => {
						const [still, done] = [changed.get("still.md") ?? "", changed.get("done.md") ?? "a"];
						return [
							{ file: "still.md", text: still, diagnostics: [finding(still, [[0, 0, "x"]])] },
							{ file: "done.md", text: done, diagnostics: done === "a" ? [finding(done, [[0, 1, "b"]])] : [] },
						];
					}),
				applies: () => true,
			});
			assert.deepStrictEqual(
				plan.edits.map(({ path, text }) => [path, text]),
				[["done.md", "b"]],
			);
			assert.deepStrictEqual(
				plan.unsettled.map(({ path }) => path),
				["still.md"],
			);
		}),
	);

	it.effect("a plan whose tenth round is its last is settled", () =>
		Effect.gen(function* () {
			const found = yield* planOver("a", (text) => (text.length > 10 ? [] : [finding(text, [[text.length, 0, "a"]])]));
			assert.isTrue(found.plan.settled);
			assert.strictEqual(found.text, "a".repeat(11));
		}),
	);

	it.effect("fixes that undo each other leave no edit and are not settled", () =>
		Effect.gen(function* () {
			const found = yield* planOver("a", (text) => [finding(text, [[0, 1, text === "a" ? "b" : "a"]])]);
			assert.isFalse(found.plan.settled);
			assert.lengthOf(found.plan.unsettled, 1);
			assert.deepStrictEqual(found.plan.edits, []);
		}),
	);

	it.effect("leaves out what `applies` refuses and a fix that does not fit its text", () =>
		Effect.gen(function* () {
			const found = yield* planOver("abc", (text) => [
				finding(text, [[0, 1, "X"]], { safe: false }),
				finding(text, [[2, 9, "X"]]),
			]);
			assert.deepStrictEqual(found.plan, { edits: [], unsettled: [], settled: true });
			assert.lengthOf(found.asked, 1);
		}),
	);

	it.effect("one fix may insert where it replaces: the inserts come first, in their order", () =>
		Effect.gen(function* () {
			const once = (edits: ReadonlyArray<Edit>) =>
				Effect.map(
					planOver("a word", (text) => (text === "a word" ? [finding(text, edits)] : [])),
					({ text }) => text,
				);
			const insert: Edit = [2, 0, "new "];
			const replace: Edit = [2, 4, "term"];
			assert.strictEqual(yield* once([insert, replace]), "a new term");
			assert.strictEqual(yield* once([replace, insert]), "a new term");
			assert.strictEqual(
				yield* once([
					[2, 0, "1"],
					[2, 0, "2"],
				]),
				"a 12word",
			);
		}),
	);

	it.effect.prop(
		"every fix that fits is applied, whole and in place, and none throws",
		[
			Schema.Array(
				Schema.Struct({
					offset: Schema.Literals([0, 1, 2, 3, 4, 5, 6]),
					length: Schema.Literals([0, 0, 1, 2]),
					content: Schema.Literals(["", "x", "yz", "1", "2"]),
				}),
			),
		],
		([edits]) =>
			Effect.gen(function* () {
				const text = "abcdef";
				if (!DiagnosticFix.fits({ edits: edits.map((edit) => MarkdownEdit.make(edit)) }, text)) return;
				let expected = "";
				for (let at = 0; at <= text.length; ) {
					for (const edit of edits) if (edit.offset === at && edit.length === 0) expected += edit.content;
					const over = edits.find((edit) => edit.offset === at && edit.length > 0);
					expected += over?.content ?? text.charAt(at);
					at += over?.length ?? 1;
				}
				const found = yield* planOver(text, (now) =>
					now === text
						? [
								finding(
									text,
									edits.map(({ offset, length, content }) => [offset, length, content] as const),
								),
							]
						: [],
				);
				assert.strictEqual(found.asked[1] ?? text, expected);
			}),
		{ arbitrary: { runs: 2000, size: 5 } },
	);

	it.effect(
		"tens of thousands of fixes in one file take one pass, whatever order they come in",
		() =>
			Effect.gen(function* () {
				const count = 40_000;
				const text = "a ".repeat(count);
				for (const order of [(index: number) => index, (index: number) => count - 1 - index]) {
					// Each has a second edit that only touches the next fix's place, so none meets another.
					const fixes = Array.from({ length: count }, (_, index) => {
						const at = order(index) * 2;
						return Diagnostic.make({
							file: "a.md",
							code: "broken-links",
							severity: "warning",
							message: "m",
							fix: DiagnosticFix.make({
								title: "Fix it",
								edits: [
									{ offset: at, length: 1, content: "b" },
									{ offset: at + 1, length: 1, content: "-" },
								],
								safe: true,
							}),
						});
					});
					const found = yield* planOver(text, (now) => (now === text ? fixes : []));
					assert.isTrue(found.text === "b-".repeat(count));
				}
			}),
		15_000,
	);
});
