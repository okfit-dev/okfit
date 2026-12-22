import { mkdir, realpath, symlink } from "node:fs/promises";
import { join, posix } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Bundle } from "@okfit/core";
import { Effect } from "effect";
import { siblingTarget } from "../../src/graph/runSet.js";
import type { Reference } from "../../src/move/references.js";
import { fitsAt, respellNamed, respellSibling } from "../../src/move/spelling.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { writeTree } from "../utils/set.js";
import { concept } from "../utils/setGraph.js";

const KB = "/p/repo/kb";
const target = `${KB}/topics/y.md`;

describe("respellNamed", () => {
	it("keeps the name, the lead, the fragment and the query", () => {
		const rows = [
			["kit:decisions/x.md", KB, "kit:topics/y.md"],
			["kit:/decisions/x.md#why", KB, "kit:/topics/y.md#why"],
			["kit:./decisions/x.md?a#b", KB, "kit:./topics/y.md?a#b"],
			["app:kb/decisions/x.md", "/p/repo", "app:kb/topics/y.md"],
		] as const;
		for (const [raw, base, expected] of rows)
			assert.strictEqual(respellNamed(raw, { base, target }, posix), expected, raw);
	});

	it("answers undefined when the new path is outside the root", () => {
		assert.isUndefined(respellNamed("dec:x.md", { base: `${KB}/decisions`, target }, posix));
	});
});

describe("respellSibling", () => {
	const at = { from: "/p/aa", file: "notes/idea.md", target: "/p/pv/topics/y.md", id: "topics/y", angle: false };

	it("keeps ./, the dropped .md, a rooted spelling, the fragment and the query", () => {
		const rows = [
			["../../pv/decisions/x.md#why", "../../pv/topics/y.md#why"],
			["../../pv/decisions/x", "../../pv/topics/y"],
			["./../../pv/decisions/x.md", "./../../pv/topics/y.md"],
			["/../pv/decisions/x.md?q", "/../pv/topics/y.md?q"],
		] as const;
		for (const [raw, expected] of rows) assert.strictEqual(respellSibling(raw, at, posix), expected, raw);
	});

	it("writes .md when the new id holds a dot, since a bare spelling would not resolve", () => {
		const dotted = { ...at, file: "idea.md", target: "/p/pv/v1.2.md", id: "v1.2" };
		assert.strictEqual(respellSibling("../pv/x", dotted, posix), "../pv/v1.2.md");
	});

	it("percent-encodes a space or a parenthesis, except inside angle brackets", () => {
		const spaced = { ...at, file: "idea.md", target: "/p/my kb/a (b)/y.md", id: "a (b)/y" };
		assert.strictEqual(respellSibling("../my%20kb/x.md", spaced, posix), "../my%20kb/a%20%28b%29/y.md");
		assert.strictEqual(respellSibling("../my kb/x.md", { ...spaced, angle: true }, posix), "../my kb/a (b)/y.md");
	});

	it("percent-encodes what would read as a fragment, a query or an escape, even inside angle brackets", () => {
		const odd = { ...at, file: "idea.md", target: "/p/pv/50% #1?.md", id: "50% #1?", angle: true };
		const written = respellSibling("../pv/x.md#why", odd, posix);
		assert.strictEqual(written, "../pv/50%25%20%231%3F.md#why");
		assert.strictEqual(decodeURIComponent(written.slice(0, -"#why".length)), "../pv/50% #1?.md");
	});

	it("keeps an encoded spelling encoded, and reads a dropped .md from the decoded path", () => {
		const accented = { ...at, file: "idea.md", target: "/p/pv/caf\u00e9.md", id: "caf\u00e9" };
		assert.strictEqual(respellSibling("../pv/x.md", accented, posix), "../pv/caf\u00e9.md");
		assert.strictEqual(respellSibling("../pv/%78", accented, posix), "../pv/caf%C3%A9");
		assert.strictEqual(respellSibling("../pv/x%2Emd", accented, posix), "../pv/caf%C3%A9.md");
	});
});

describe("siblingTarget", () => {
	it.effect("answers the roots the link was matched by, which respell it to the new path", () =>
		withDir("okfit-sibling-", (created) =>
			Effect.gen(function* () {
				const dir = yield* Effect.promise(() => realpath(created));
				yield* writeTree(dir, { "aa/idea.md": concept(), "repo/pv/decisions/x.md": concept() });
				// `pv` is declared through a link, so a link written against its real place matches by the real roots only.
				yield* Effect.promise(async () => {
					await mkdir(join(dir, "checkouts"));
					await symlink(join(dir, "repo"), join(dir, "checkouts/repo"));
				});
				const entry = { root: join(dir, "aa") };
				const declared = join(dir, "checkouts/repo/pv");
				const bundle = yield* Bundle.load({ root: declared });
				const set = { loaded: new Map([[declared, { name: "pv", bundle }]]), localOnly: new Set<string>() };
				const rows = [
					["../checkouts/repo/pv/decisions/x.md", declared, "../checkouts/repo/pv/topics/y.md"],
					["../repo/pv/decisions/x.md", join(dir, "repo/pv"), "../repo/pv/topics/y.md"],
				] as const;
				for (const [raw, root, expected] of rows) {
					const found = yield* siblingTarget(entry, "idea.md", raw, set);
					assert.deepStrictEqual(found, { ref: { bundle: "pv", id: "decisions/x" }, root, from: entry.root }, raw);
					const to = {
						from: entry.root,
						file: "idea.md",
						target: join(root, "topics/y.md"),
						id: "topics/y",
						angle: false,
					};
					assert.strictEqual(respellSibling(raw, to, posix), expected);
				}
				assert.isUndefined(yield* siblingTarget(entry, "idea.md", "../repo/pv/decisions/z.md", set));
			}).pipe(Effect.provide(TestPlatform)),
		),
	);
});

describe("fitsAt", () => {
	const at = (extra: Partial<Reference> = {}): Reference => ({
		file: "a.md",
		offset: 0,
		length: 0,
		raw: "",
		quote: "",
		...extra,
	});
	const rows = [
		{
			place: "a body link with no angle brackets",
			reference: at(),
			body: true,
			refuses: ["kit:a b.md", "kit:a(b.md", "kit:a<b.md", "kit:a\\_b.md", "kit:a&amp;b.md", "kit:a|b.md", "kit:a`b.md"],
			accepts: ["kit:a.md#why", "kit:r&d.md"],
		},
		{
			place: "a body link inside angle brackets",
			reference: at({ angle: true }),
			body: true,
			refuses: ["kit:a>b.md", "kit:a\nb.md", "kit:a\\_b.md"],
			accepts: ["kit:a b.md", "kit:a(b.md"],
		},
		{
			place: "a plain YAML scalar",
			reference: at(),
			body: false,
			refuses: ["kit:a, b.md", "kit:a]b.md", "kit:a #b.md", "kit:a: b.md", "kit:a\nb.md"],
			accepts: ["kit:a.md#why", "kit:it's.md", "kit:a b.md"],
		},
		{
			place: "a single-quoted YAML scalar",
			reference: at({ quote: "'" }),
			body: false,
			refuses: ["kit:it's.md", "kit:a\nb.md"],
			accepts: ["kit:a, b.md"],
		},
		{
			place: "a double-quoted YAML scalar",
			reference: at({ quote: '"' }),
			body: false,
			refuses: ['kit:a"b.md', "kit:a\\b.md", "kit:a\nb.md"],
			accepts: ["kit:it's.md"],
		},
	];
	for (const { place, reference, body, refuses, accepts } of rows) {
		it(`judges ${place}`, () => {
			for (const text of refuses) assert.isFalse(fitsAt(text, reference, body), JSON.stringify(text));
			for (const text of accepts) assert.isTrue(fitsAt(text, reference, body), JSON.stringify(text));
		});
	}
});
