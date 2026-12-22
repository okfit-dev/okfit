import { mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { MemoryFileSystemFaults } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import { Derivation } from "@okfit/profiles";
import type { FileSystem } from "effect";
import { DateTime, Effect, Layer, PlatformError } from "effect";
import { MoveError } from "../../src/errors.js";
import type { LeftReference } from "../../src/move/across.js";
import type { MovePlan } from "../../src/move/run.js";
import { planMove, runMove } from "../../src/move/run.js";
import { BODY, DIGEST, bindBodies, bindFixtures } from "../utils/binding.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { entryNamed, setAt, writeTree } from "../utils/set.js";
import { concept, gitOrigin, graphAt, own } from "../utils/setGraph.js";
import { treeOf } from "../utils/tree.js";

const AT = DateTime.makeUnsafe("2026-09-16T12:00:00Z");
const INDEX = "# Index\n";
const KB_REF = '[references.kb-ref]\nrepo = "o/n"\npath = "kb"\n';
const PROJECT = '[bundles.kb]\npath = "kb"\n[bundles.aa]\npath = "aa"\n[bundles.bb]\npath = "bb"\n';

/** Three sibling bundles; `kb` holds the concept that moves and `aa` declares `kb-ref`, a root at `kb`. */
const tree: Record<string, string> = {
	"okfit.toml": PROJECT,
	"kb/okfit.toml": own(),
	"kb/index.md": INDEX,
	"kb/decisions/x.md": concept(),
	"kb/decisions/z.md": concept(),
	"aa/okfit.toml": own(KB_REF),
	"aa/index.md": INDEX,
	"bb/okfit.toml": own(),
	"bb/index.md": INDEX,
};

/** The first tree: every spelling a move rewrites, in concepts and in a file that is not one, beside links it must not touch. */
const referrers: Record<string, string> = {
	...tree,
	"aa/named.md": concept(
		"See [x](kb-ref:/decisions/x.md#why) and [again](<kb-ref:decisions/x.md>).\n",
		'resource: "kb-ref:decisions/x.md"\n',
	),
	"aa/sub/sibling.md": concept("See [x](../../kb/decisions/x) and [d].\n\n[d]: ../../kb/decisions/x.md?q\n"),
	"aa/README.md": "# Read me\n\n[x](../kb/decisions/x.md)\n",
	"aa/none.md": concept("See [z](kb-ref:decisions/z.md) and [w](https://x.dev/decisions/x.md).\n"),
};

/** A sibling link and a named reference to `x`, for a file at a bundle's root. */
const SIBLING = concept("See [x](../kb/decisions/x.md).\n");
const NAMED = concept("See [x](kb-ref:decisions/x.md).\n");

/** The options of a move of `decisions/x` in `kb`, over the set the project at `dir` resolves to. */
const optionsAt = (dir: string, to = "topics/y") =>
	Effect.map(setAt(dir, gitOrigin), (set) => {
		const entry = entryNamed(set, "kb");
		return {
			from: "decisions/x",
			to,
			cwd: entry.root,
			bundleRoot: entry.root,
			config: entry.config,
			now: AT,
			entry,
			set,
		};
	});

/** Plans that move, with `faults` on the file system of the plan alone. */
const planAt = (dir: string, options: { readonly to?: string; readonly faults?: MemoryFileSystemFaults } = {}) =>
	Effect.flatMap(optionsAt(dir, options.to), planMove).pipe(
		Effect.provide(
			options.faults === undefined
				? TestPlatform
				: Layer.provideMerge(MemoryFileSystem.layerFaulty(options.faults), TestPlatform),
		),
	);

/** The files of each other bundle the plan rewrites. */
const editedIn = (plan: MovePlan): ReadonlyArray<readonly [string, ReadonlyArray<string>]> =>
	plan.others.map((other) => [other.bundle, other.edits.map((edit) => edit.path)]);

const denied = (method: string, path: string) =>
	Effect.fail(
		PlatformError.systemError({ _tag: "PermissionDenied", module: "FileSystem", method, pathOrDescriptor: path }),
	);

/** Makes the plan's edits and the rename on the real files, as the writes of a move will. */
const apply = (dir: string, plan: MovePlan) =>
	Effect.promise(async () => {
		for (const other of plan.others)
			for (const edit of other.edits) await writeFile(join(other.root, edit.path), edit.text);
		await mkdir(join(dir, "kb/topics"), { recursive: true });
		await rename(plan.fromPath, plan.toPath);
	});

/** The concepts of `aa` with a cross edge to the concept `id` of `kb`, as files. */
const linkingTo = (dir: string, id: string) =>
	Effect.map(graphAt(dir), ({ graph }) => [
		...new Set(
			graph.cross
				.filter((edge) => edge.from.bundle === "aa" && edge.to.bundle === "kb" && edge.to.id === id)
				.map((edge) => `${edge.from.id}.md`),
		),
	]);

describe("the edits of the other bundles", () => {
	it.effect("rewrites named references and sibling links, in concepts and in other Markdown", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, referrers);
				const plan = yield* planAt(dir);
				assert.deepStrictEqual(
					plan.others.map((other) => [other.bundle, other.edits.map((edit) => [edit.path, edit.count])]),
					[
						[
							"aa",
							[
								["README.md", 1],
								["named.md", 3],
								["sub/sibling.md", 2],
							],
						],
					],
				);
				assert.strictEqual(plan.others[0]?.root, join(dir, "aa"));
				const text = (path: string) => plan.others[0]?.edits.find((edit) => edit.path === path)?.text ?? "";
				assert.include(text("named.md"), "[x](kb-ref:/topics/y.md#why) and [again](<kb-ref:topics/y.md>)");
				assert.include(text("named.md"), 'resource: "kb-ref:topics/y.md"');
				assert.include(text("sub/sibling.md"), "[x](../../kb/topics/y)");
				assert.include(text("sub/sibling.md"), "[d]: ../../kb/topics/y.md?q");
				assert.strictEqual(text("README.md"), "# Read me\n\n[x](../kb/topics/y.md)\n");
				assert.deepStrictEqual(
					plan.others[0]?.edits.map((edit) => edit.before),
					["aa/README.md", "aa/named.md", "aa/sub/sibling.md"].map((file) => referrers[file]),
				);
				assert.deepStrictEqual(plan.left, []);
				assert.deepStrictEqual(plan.notMounted, []);
			}),
		),
	);

	it.effect("the planner and the graph agree, before the move and after it", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, referrers);
				const plan = yield* planAt(dir);
				const planned = [
					...plan.others.flatMap((other) => other.edits.map((edit) => edit.path)),
					...plan.left.flatMap((row) => row.path ?? []),
				].filter((file) => file !== "README.md");
				const before = yield* linkingTo(dir, "decisions/x");
				assert.deepStrictEqual(before, ["named.md", "sub/sibling.md"]);
				assert.deepStrictEqual(planned, before);
				yield* apply(dir, plan);
				assert.deepStrictEqual(yield* linkingTo(dir, "topics/y"), before);
			}),
		),
	);

	it.effect("one bundle plans nothing more", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...tree, "okfit.toml": '[bundles.kb]\npath = "kb"\n' });
				const { others, left, notMounted } = yield* planAt(dir);
				assert.deepStrictEqual({ others, left, notMounted }, { others: [], left: [], notMounted: [] });
			}),
		),
	);

	it.effect("a declared bundle that is not mounted is named once", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...tree, "okfit.toml": `${PROJECT}[bundles.gone]\npath = "gone"\n` });
				const plan = yield* planAt(dir);
				assert.deepStrictEqual(plan.notMounted, ["gone"]);
				assert.deepStrictEqual(plan.left, []);
			}),
		),
	);

	it.effect("a reference root reached through a link is rewritten and resolves to the new path", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...tree,
					"aa/okfit.toml": own('[references.linked]\nrepo = "o/n"\npath = "kb-link"\n'),
					"aa/named.md": concept("See [x](linked:decisions/x.md).\n"),
				});
				yield* Effect.promise(() => symlink("kb", join(dir, "kb-link")));
				const plan = yield* planAt(dir);
				assert.deepStrictEqual(plan.left, []);
				assert.include(plan.others[0]?.edits[0]?.text, "[x](linked:topics/y.md)");
				yield* apply(dir, plan);
				assert.deepStrictEqual(yield* linkingTo(dir, "topics/y"), ["named.md"]);
			}),
		),
	);
});

/** A row of the table: what the tree holds beside {@link tree}, and what is left. `edited` is what is still rewritten. */
interface Case {
	readonly name: string;
	readonly files: Record<string, string>;
	/** Changes to the written tree that text cannot express: links, bytes. */
	readonly prepare?: (dir: string) => Promise<void>;
	readonly faults?: (dir: string) => MemoryFileSystemFaults;
	readonly to?: string;
	readonly left: ReadonlyArray<LeftReference>;
	readonly edited: ReadonlyArray<readonly [string, ReadonlyArray<string>]>;
}

const DEC = '[references.dec]\nrepo = "o/n"\npath = "kb/decisions"\n';
const LATIN = Buffer.concat([Buffer.from(SIBLING, "utf8"), Buffer.from([0xff, 0x0a])]);

const cases: ReadonlyArray<Case> = [
	{
		name: "a read-only bundle",
		files: {
			"okfit.toml": PROJECT.replace('path = "aa"\n', 'path = "aa"\naccess = "read"\n'),
			"aa/named.md": NAMED,
			"aa/sibling.md": SIBLING,
		},
		left: [
			{ bundle: "aa", reason: "read-only", path: "named.md", reference: "kb-ref:decisions/x.md" },
			{ bundle: "aa", reason: "read-only", path: "sibling.md", reference: "../kb/decisions/x.md" },
		],
		edited: [],
	},
	{
		name: "a bundle with a file that cannot be opened",
		files: { "aa/named.md": NAMED, "bb/b.md": SIBLING },
		faults: (dir) => ({
			open: (path) => (path === join(dir, "aa/named.md") ? denied("open", path) : undefined),
		}),
		left: [{ bundle: "aa", reason: "unreadable" }],
		edited: [["bb", ["b.md"]]],
	},
	{
		name: "a bundle whose config does not parse",
		files: { "aa/okfit.toml": "[bundle\n", "aa/sibling.md": SIBLING, "bb/b.md": SIBLING },
		left: [{ bundle: "aa", reason: "unreadable" }],
		edited: [["bb", ["b.md"]]],
	},
	{
		name: "a file with an unclosed frontmatter block",
		files: { "aa/broken.md": "---\ntype: Note\n\n[x](../kb/decisions/x.md)\n", "aa/named.md": NAMED },
		left: [{ bundle: "aa", reason: "unreadable", path: "broken.md" }],
		edited: [["aa", ["named.md"]]],
	},
	{
		name: "a directory that cannot be listed",
		files: { "aa/closed/c.md": SIBLING, "aa/named.md": NAMED },
		faults: (dir) => ({
			readDirectory: (path) => (path === join(dir, "aa/closed") ? denied("readDirectory", path) : undefined),
		}),
		left: [{ bundle: "aa", reason: "unreadable", path: "closed" }],
		edited: [["aa", ["named.md"]]],
	},
	{
		name: "a file that is not valid UTF-8",
		files: { "aa/named.md": NAMED },
		prepare: (dir) => writeFile(join(dir, "aa/latin.md"), LATIN),
		left: [{ bundle: "aa", reason: "unreadable", path: "latin.md", reference: "../kb/decisions/x.md" }],
		edited: [["aa", ["named.md"]]],
	},
	{
		name: "a new place outside the reference's root",
		files: { "aa/okfit.toml": own(DEC), "aa/dec.md": concept("See [x](dec:x.md).\n") },
		left: [{ bundle: "aa", reason: "outside-root", path: "dec.md", reference: "dec:x.md" }],
		edited: [],
	},
	{
		name: "control: a new place inside the reference's root",
		files: { "aa/okfit.toml": own(DEC), "aa/dec.md": concept("See [x](dec:x.md).\n") },
		to: "decisions/y",
		left: [],
		edited: [["aa", ["dec.md"]]],
	},
	{
		name: "a link whose own text needs an edit its target's does not carry",
		files: { "aa/real.md": concept("See [x](../../kb/decisions/x.md).\n"), "aa/sub/s.md": concept() },
		prepare: (dir) => symlink("../real.md", join(dir, "aa/sub/link.md")),
		left: [{ bundle: "aa", reason: "symlinked", path: "sub/link.md", reference: "../../kb/decisions/x.md" }],
		edited: [],
	},
	{
		name: "control: an alias beside its target",
		files: { "aa/real.md": SIBLING },
		prepare: (dir) => symlink("real.md", join(dir, "aa/alias.md")),
		left: [],
		edited: [["aa", ["real.md"]]],
	},
	{
		name: "a value whose text in the file is not the value",
		files: { "aa/escaped.md": concept("", 'resource: "kb-ref:decisions/\\x78.md"\n') },
		left: [{ bundle: "aa", reason: "unrewritable", path: "escaped.md", reference: "kb-ref:decisions/x.md" }],
		edited: [],
	},
	{
		name: "a named path that would hold a #, which a sibling link can encode",
		files: { "aa/named.md": NAMED, "aa/sibling.md": SIBLING },
		to: "topics/c#",
		left: [{ bundle: "aa", reason: "unrewritable", path: "named.md", reference: "kb-ref:decisions/x.md" }],
		edited: [["aa", ["sibling.md"]]],
	},
	{
		name: "a reference through a directory link inside the moved concept's bundle",
		files: { "aa/named.md": concept("See [x](kb-ref:shortcut/x.md).\n") },
		prepare: (dir) => symlink("decisions", join(dir, "kb/shortcut")),
		left: [{ bundle: "aa", reason: "symlinked", path: "named.md", reference: "kb-ref:shortcut/x.md" }],
		edited: [],
	},
	{
		name: "several in one file: by position, equal ones once, frontmatter first",
		files: {
			"aa/okfit.toml": own(`${KB_REF}${DEC}`),
			"aa/many.md": concept(
				"See [a](dec:/x.md), [b](dec:x.md), [c](dec:/x.md) and [d](../kb/decisions/x.md).\n",
				'resource: "kb-ref:decisions/\\x78.md"\n',
			),
		},
		left: [
			{ bundle: "aa", reason: "unrewritable", path: "many.md", reference: "kb-ref:decisions/x.md" },
			{ bundle: "aa", reason: "outside-root", path: "many.md", reference: "dec:/x.md" },
			{ bundle: "aa", reason: "outside-root", path: "many.md", reference: "dec:x.md" },
		],
		edited: [["aa", ["many.md"]]],
	},
];

describe("a reference that is left as it was, with the reason", () => {
	for (const { name, files, prepare, faults, to, left, edited } of cases) {
		it.effect(name, () =>
			withDir("okfit-across-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { ...tree, ...files });
					if (prepare !== undefined) yield* Effect.promise(() => prepare(dir));
					const plan = yield* planAt(dir, {
						...(to === undefined ? {} : { to }),
						...(faults === undefined ? {} : { faults: faults(dir) }),
					});
					assert.deepStrictEqual(plan.left, left);
					assert.deepStrictEqual(editedIn(plan), edited);
				}),
			),
		);
	}
});

describe("a file of another bundle that changes while the move is planned", () => {
	const named = "aa/named.md";
	const refusal = (effect: Effect.Effect<unknown, unknown>, detail = "named.md (bundle aa)") =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(effect);
			assert.instanceOf(error, MoveError);
			assert.strictEqual((error as MoveError).reason, "changed-during-read");
			assert.strictEqual((error as MoveError).detail, detail);
		});

	it.effect("refuses the move when it changes under the load", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...tree, [named]: NAMED });
				const file = join(dir, named);
				const resave = (fs: FileSystem.FileSystem) =>
					Effect.gen(function* () {
						yield* fs.remove(file);
						yield* fs.writeFileString(file, NAMED);
					});
				const swap = MemoryFileSystem.interleave(resave, { path: file, at: "after" });
				yield* refusal(planAt(dir, { faults: { open: swap } }));
				assert.strictEqual(swap.ran, 1);
			}),
		),
	);

	for (const [what, change] of [
		["edited", (file: string) => writeFile(file, `${NAMED}Typed by a person.\n`)],
		["removed", (file: string) => rm(file)],
	] as const) {
		it.effect(`refuses the move when it is ${what} between the load and the plan's second read`, () =>
			withDir("okfit-across-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { ...tree, [named]: NAMED });
					const file = join(dir, named);
					let opens = 0;
					const swap = MemoryFileSystem.interleave(() => Effect.promise(() => change(file)), {
						path: file,
						when: () => ++opens === 2,
					});
					yield* refusal(planAt(dir, { faults: { open: swap } }));
					assert.strictEqual(swap.ran, 1);
				}),
			),
		);
	}

	it.effect("refuses the run when a file the plan did not rewrite changes after the plan, and writes nothing", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				const other = "aa/other.md";
				yield* writeTree(dir, { ...tree, [named]: NAMED, [other]: concept() });
				const options = yield* optionsAt(dir);
				const file = join(dir, other);
				let opens = 0;
				// Its one open under the load, then the comparison before the first write.
				const swap = MemoryFileSystem.interleave(() => Effect.promise(() => writeFile(file, NAMED)), {
					path: file,
					when: () => ++opens === 2,
				});
				yield* refusal(
					runMove({ ...options, dryRun: false }).pipe(
						Effect.provide(Layer.provideMerge(MemoryFileSystem.layerFaulty({ open: swap }), TestPlatform)),
					),
					"other.md (bundle aa)",
				);
				assert.strictEqual(swap.ran, 1);
				const after = yield* Effect.promise(() => treeOf(dir));
				assert.strictEqual(after[named], NAMED);
				assert.strictEqual(after["kb/decisions/x.md"], tree["kb/decisions/x.md"]);
			}),
		),
	);
});

describe("an edited concept of another bundle", () => {
	const STALE = "0".repeat(16);
	const GENERATED = "generated:\n  by: okfit/test\n  at: 2026-02-01T00:00:00Z\n";
	const recorded = (body: string) =>
		concept("See [x](kb-ref:decisions/x.md).\n", `${GENERATED}x-okfit-integrity:\n  generated:\n    body: ${body}\n`);
	const humans = (name: string) => `[actors]\nhumans = ["human:${name}"]\n`;
	const verified = concept(
		"See [x](kb-ref:decisions/x.md).\n",
		`verified:\n  - by: human:ada\n    at: 2026-03-01T00:00:00Z\nx-okfit-integrity:\n  verified:\n    by: human:ada\n    at: 2026-03-01T00:00:00Z\n    content: ${DIGEST}\n`,
	);

	it.effect("has its body digest re-recorded when it matched, and a stale one kept", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...tree, "aa/named.md": recorded(BODY), "aa/stale.md": recorded(STALE) });
				yield* bindBodies(join(dir, "aa"), ["named.md"]).pipe(Effect.provide(TestPlatform));
				const before = yield* Effect.promise(() => readFile(join(dir, "aa/named.md"), "utf8"));
				const plan = yield* planAt(dir);
				const [named, stale] = plan.others[0]?.edits ?? [];
				const digest = yield* Derivation.bodyDigest(named?.text ?? "").pipe(Effect.provide(TestPlatform));
				assert.notInclude(before, digest);
				assert.include(named?.text, `body: ${digest}\n`);
				assert.include(stale?.text, `body: ${STALE}\n`);
				assert.include(stale?.text, "kb-ref:topics/y.md");
				assert.deepStrictEqual(plan.others[0]?.drifts, []);
			}),
		),
	);

	it.effect("whose digest matched and cannot be re-recorded is listed in drifts", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				const flow = concept(
					"See [x](kb-ref:decisions/x.md).\n",
					`x-okfit-integrity: { generated: { body: ${BODY} } }\n`,
				);
				yield* writeTree(dir, { ...tree, "aa/named.md": flow });
				yield* bindBodies(join(dir, "aa"), ["named.md"]).pipe(Effect.provide(TestPlatform));
				assert.deepStrictEqual((yield* planAt(dir)).others[0]?.drifts, ["named"]);
			}),
		),
	);

	// An empty list allows everyone, so each config lists someone: which one is asked is what decides.
	for (const [listedBy, inAa, inKb, drifts] of [
		["its own bundle", "ada", "bob", ["named"]],
		["the moved concept's bundle only", "bob", "ada", []],
	] as const) {
		it.effect(`verified by an actor listed by ${listedBy}: drifts is [${drifts.join()}]`, () =>
			withDir("okfit-across-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						...tree,
						"aa/named.md": verified,
						"aa/okfit.toml": own(`${KB_REF}${humans(inAa)}`),
						"kb/okfit.toml": own(humans(inKb)),
					});
					yield* bindFixtures(join(dir, "aa"), ["named.md"]).pipe(Effect.provide(TestPlatform));
					const plan = yield* planAt(dir);
					assert.deepStrictEqual(editedIn(plan), [["aa", ["named.md"]]]);
					assert.deepStrictEqual(plan.others[0]?.drifts, drifts);
				}),
			),
		);
	}
});
