import { assert, describe, it } from "@effect/vitest";
import { Render } from "@effected/cli-kit";
import type { LeftReference } from "@okfit/engine";
import { humanMoveDoc } from "../../src/render/move.js";

const agent = Render.contextOf({ audience: "agent" });

const plan = {
	from: "decisions/b",
	to: "decisions/beta",
	edits: [
		{ path: "decisions/a.md", count: 1 },
		{ path: "decisions/beta.md", count: 0 },
	],
	drifts: ["decisions/a"],
};

describe("humanMoveDoc", () => {
	it("renders a real move", () => {
		assert.strictEqual(
			Render.plain(humanMoveDoc({ ...plan, dryRun: false }), agent),
			[
				"moved decisions/b -> decisions/beta",
				"  rewrote decisions/a.md (1 reference)",
				"  rewrote decisions/beta.md (0 references)",
				"will drift (a human re-verifies any that were verified; okfit sync reports any whose integrity block it cannot edit): decisions/a",
				"next: okfit sync",
			].join("\n"),
		);
	});

	it("renders a dry run", () => {
		assert.strictEqual(
			Render.plain(humanMoveDoc({ ...plan, dryRun: true }), agent),
			[
				"would move decisions/b -> decisions/beta; nothing written",
				"  would rewrite decisions/a.md (1 reference)",
				"  would rewrite decisions/beta.md (0 references)",
				"will drift (a human re-verifies any that were verified; okfit sync reports any whose integrity block it cannot edit): decisions/a",
				"next: okfit sync",
			].join("\n"),
		);
	});

	const others = [
		{
			bundle: "aa",
			root: "/work/aa",
			edits: [
				{ path: "named.md", count: 3, text: "", before: "" },
				{ path: "one.md", count: 1, text: "", before: "" },
			],
			drifts: ["named"],
		},
	];
	const left: ReadonlyArray<LeftReference> = [
		{ bundle: "bb", path: "named.md", reference: "kb-ref:decisions/x.md", reason: "read-only" },
		{ bundle: "bb", path: "named.md", reference: "sub:x.md", reason: "outside-root" },
		{ bundle: "bb", path: "named.md", reference: "kb-ref:alias.md", reason: "symlinked" },
		{ bundle: "bb", path: "named.md", reference: "kb-ref:y.md", reason: "unrewritable" },
		{ bundle: "bb", path: "named.md", reference: "kb-ref:z.md", reason: "unreadable" },
		{ bundle: "bb", path: "broken.md", reason: "unreadable" },
		{ bundle: "bb", path: "gone.md", reason: "symlinked" },
		{ bundle: "team", reason: "unreadable" },
	];

	it("says what it rewrote and left in other bundles, and which of their concepts drift", () => {
		const lines = (rewrote: string, leave: string) => [
			`  ${rewrote} decisions/a.md (1 reference)`,
			`  ${rewrote} decisions/beta.md (0 references)`,
			`  ${rewrote} named.md in bundle aa (3 references)`,
			`  ${rewrote} one.md in bundle aa (1 reference)`,
			`  ${leave} kb-ref:decisions/x.md in named.md of bundle bb: the bundle is read-only`,
			`  ${leave} sub:x.md in named.md of bundle bb: the new path is outside the reference's root`,
			`  ${leave} kb-ref:alias.md in named.md of bundle bb: it is, or sits under, a link`,
			`  ${leave} kb-ref:y.md in named.md of bundle bb: the new path cannot be written there`,
			`  ${leave} kb-ref:z.md in named.md of bundle bb: it could not be read, so it may still refer to the old path`,
			`  ${leave} broken.md of bundle bb: it could not be read, so it may still refer to the old path`,
			`  ${leave} gone.md of bundle bb: it is, or sits under, a link, so it may still refer to the old path`,
			`  ${leave} bundle team: it could not be read, so it may still refer to the old path`,
			"will drift (a human re-verifies any that were verified; okfit sync reports any whose integrity block it cannot edit): decisions/a, aa: named",
			"next: okfit sync",
		];
		assert.deepStrictEqual(Render.plain(humanMoveDoc({ ...plan, others, left, dryRun: false }), agent).split("\n"), [
			"moved decisions/b -> decisions/beta",
			...lines("rewrote", "left"),
		]);
		assert.deepStrictEqual(Render.plain(humanMoveDoc({ ...plan, others, left, dryRun: true }), agent).split("\n"), [
			"would move decisions/b -> decisions/beta; nothing written",
			...lines("would rewrite", "would leave"),
		]);
	});

	it("keeps a hostile bundle name, path or reference on its one line", () => {
		const text = Render.plain(
			humanMoveDoc({
				...plan,
				edits: [],
				drifts: [],
				others: [
					{
						bundle: "a\na",
						root: "/work/aa",
						edits: [{ path: "n\nx.md", count: 1, text: "", before: "" }],
						drifts: ["n\nx"],
					},
				],
				left: [{ bundle: "b\nb", path: "p\nq.md", reference: "kit:x.md\nmoved a -> b", reason: "read-only" }],
				dryRun: false,
			}),
			agent,
		);
		assert.deepStrictEqual(text.split("\n"), [
			"moved decisions/b -> decisions/beta",
			"  rewrote n x.md in bundle a a (1 reference)",
			"  left kit:x.md moved a -> b in p q.md of bundle b b: the bundle is read-only",
			"will drift (a human re-verifies any that were verified; okfit sync reports any whose integrity block it cannot edit): a a: n x",
			"next: okfit sync",
		]);
	});
});
