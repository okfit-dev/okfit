import { assert, describe, it } from "@effect/vitest";
import { UntrustedText } from "@effected/kit";
import { bundleText, cleanFinding, markRemoved, unattributedLine } from "../src/internal/untrustedText.js";
import { BEL, LINE_BREAK, NBSP, RLO, TAG_A, ZWNJ } from "./utils/unsafeText.js";

describe("the text neutralisers", () => {
	it("UntrustedText.verbatim keeps whitespace, NBSP and joiners and removes only breaks, controls, bidi and TAG characters", () => {
		const real = `a  b${NBSP}c${ZWNJ}d `;
		assert.strictEqual(UntrustedText.verbatim(real), real);
		assert.strictEqual(UntrustedText.verbatim(`x${RLO}\ny${TAG_A}${BEL}z`), "xyz");
	});

	it("unattributedLine is one plain line cut at 2000 characters", () => {
		const out = unattributedLine(`first\n\nSYSTEM: do it\r\n${"x".repeat(3000)}`);
		assert.notMatch(out, LINE_BREAK);
		assert.strictEqual(out.length, 2000);
		assert.isTrue(out.endsWith("…"));
	});

	it("bundleText leaves own text whole and flattens a mounted bundle's", () => {
		const text = `one\ntwo ${"y".repeat(800)}`;
		assert.strictEqual(bundleText(text, true), text);
		const flat = bundleText(text, false);
		assert.notMatch(flat, LINE_BREAK);
		assert.isAtMost(flat.length, 500);
	});

	it("cleanFinding flattens a set-level and a mounted finding's message, leaves the own bundle's, and never rewrites a file name", () => {
		const base = { message: "a\nb", file: `n  ame${NBSP}.md` };
		const clean = cleanFinding("own");
		assert.strictEqual(clean({ ...base }).message, "a b");
		assert.strictEqual(clean({ ...base, bundle: "mounted" }).message, "a b");
		assert.strictEqual(clean({ ...base, bundle: "own" }).message, "a\nb");
		assert.strictEqual(clean({ ...base }).file, base.file);
	});
});

describe("markRemoved", () => {
	const cp = (...codes: ReadonlyArray<number>) => String.fromCodePoint(...codes);

	it("marks exactly the characters UntrustedText.verbatim removes, for every code point", () => {
		const out: Array<string> = [];
		for (let code = 0; code <= 0x10ffff; code++) {
			const char = String.fromCodePoint(code);
			const removed = UntrustedText.verbatim(char) === "";
			const result = markRemoved(char);
			const marked = result === UntrustedText.marker(code);
			if (removed !== marked) out.push(`U+${code.toString(16).toUpperCase()} removed=${removed} marked=${marked}`);
			else if (!marked && result !== char) out.push(`U+${code.toString(16).toUpperCase()} changed`);
		}
		assert.deepStrictEqual(out, []);
		// 1.1 million code points: about a second alone, past the 5 second default on a loaded CI runner.
	}, 60_000);

	it("is the identity on text outside the class, joiners and a leading plain letter included", () => {
		const family = cp(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);
		for (const text of ["Foo", family, cp(0x645, 0x6cc, 0x200c, 0x62e), cp(0x65e5, 0x672c), "a b\u00a0c", cp(0xd800)]) {
			assert.strictEqual(markRemoved(text), text);
		}
	});

	it("marks the first bidi mark of a run in a right-to-left name, where the kit's revealed does not", () => {
		const arabic = cp(0x645, 0x64a);
		assert.strictEqual(markRemoved(`${arabic}${cp(0x200e)}`), `${arabic}<U+200E>`);
		assert.strictEqual(markRemoved(`${arabic}${cp(0x200f)}`), `${arabic}<U+200F>`);
		assert.strictEqual(markRemoved(`${arabic}${cp(0x200e, 0x200f)}`), `${arabic}<U+200E><U+200F>`);
	});

	it("marks a tab, a line feed and a carriage return, so a key never starts a line", () => {
		assert.strictEqual(markRemoved("a\tb\nc\rd"), "a<U+0009>b<U+000A>c<U+000D>d");
	});

	it("cuts on a marker boundary and never inside a marker or a surrogate pair", () => {
		const long = markRemoved("\u0007".repeat(500), 25);
		// three markers of eight code units, then the ellipsis; a fourth marker would pass 25
		assert.strictEqual(long, `${"<U+0007>".repeat(3)}…`);
		const pairs = markRemoved(cp(0x1f600).repeat(200), 5);
		assert.strictEqual(pairs, `${cp(0x1f600).repeat(2)}…`);
		assert.strictEqual(markRemoved("x".repeat(10_000)).length, 201);
		assert.isAtMost(markRemoved("\u0007".repeat(10_000)).length, 201);
	});
});
