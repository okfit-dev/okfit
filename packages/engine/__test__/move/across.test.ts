import { mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { MemoryFileSystemFaults } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import type { FileSystem } from "effect";
import { DateTime, Effect, Layer, PlatformError } from "effect";
import { MoveError, MoveWriteError } from "../../src/errors.js";
import type { LeftReference } from "../../src/move/across.js";
import type { MovePlan } from "../../src/move/run.js";
import { planMove, runMove } from "../../src/move/run.js";
import { Derivation } from "../../src/provenance/Derivation.js";
import { BODY, DIGEST, bindBodies, bindFixtures } from "../utils/binding.js";
import { faultEveryCall } from "../utils/everyCall.js";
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

	/** Files whose text holds one destination several times: an image in a link, equal links side by side. */
	const REPEATED = (to: string): string =>
		[
			`[![a](kb-ref:${to})](kb-ref:${to}) [b](kb-ref:${to})`,
			`[![a](../kb/${to})](../kb/${to}) [b](../kb/${to})`,
			`[![a](kb-ref:${to}) and ![b](../kb/${to})](<kb-ref:${to}> "kb-ref:${to}")`,
			`> [![a](../kb/${to} "t")](../kb/${to}\n> "t")`,
			"",
		]
			.join("\n\n")
			.replace(/"kb-ref:[^"]*"/, '"kb-ref:decisions/x.md"');

	it.effect("rewrites the image and the link when a link holds an image with the same destination", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...tree, "aa/badge.md": concept(REPEATED("decisions/x.md")) });
				const plan = yield* planAt(dir);
				assert.deepStrictEqual(plan.left, []);
				assert.deepStrictEqual(
					plan.others.map(({ edits }) => edits.map(({ path, count, text }) => ({ path, count, text }))),
					[[{ path: "badge.md", count: 11, text: concept(REPEATED("topics/y.md")) }]],
				);
			}),
		),
	);

	it.effect("a leading byte-order mark is kept, in a concept and in other Markdown", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				const BOM = "\uFEFF";
				const readme = "# Read me\n\n[x](../kb/decisions/x.md)\n";
				yield* writeTree(dir, { ...tree, "aa/named.md": BOM + NAMED, "aa/README.md": BOM + readme });
				const options = yield* optionsAt(dir);
				yield* runMove({ ...options, dryRun: false }).pipe(Effect.provide(TestPlatform));
				const after = yield* Effect.promise(() => treeOf(dir));
				assert.strictEqual(after["aa/named.md"], BOM + NAMED.replace("decisions/x", "topics/y"));
				assert.strictEqual(after["aa/README.md"], BOM + readme.replace("decisions/x", "topics/y"));
			}),
		),
	);

	it.effect("a linking bundle reached through a link has its links written from its real place", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				const { "aa/okfit.toml": config = "", "aa/index.md": index = "", ...rest } = tree;
				yield* writeTree(dir, {
					...rest,
					"store/deep/aa/okfit.toml": config,
					"store/deep/aa/index.md": index,
					// Only from `store/deep/aa` does this climb to `kb`: from `aa`, the way the bundle is declared, it does not.
					"store/deep/aa/sub/s.md": concept("See [x](../../../../kb/decisions/x.md).\n"),
				});
				yield* Effect.promise(() => symlink("store/deep/aa", join(dir, "aa")));
				const options = yield* optionsAt(dir);
				assert.strictEqual(entryNamed(options.set, "aa").root, join(dir, "aa"));
				const { plan } = yield* runMove({ ...options, dryRun: false }).pipe(Effect.provide(TestPlatform));
				assert.deepStrictEqual(plan.left, []);
				const after = yield* Effect.promise(() => treeOf(dir));
				assert.include(after["store/deep/aa/sub/s.md"], "[x](../../../../kb/topics/y.md)");
				assert.deepStrictEqual(yield* linkingTo(dir, "topics/y"), ["sub/s.md"]);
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
		name: "a reference whose own path cannot be read, beside one that can",
		files: { "aa/named.md": concept("See [s](kb-ref:shut/x.md) and [x](kb-ref:decisions/x.md).\n") },
		faults: (dir) => ({
			realPath: (path) => (path === join(dir, "kb/shut/x.md") ? denied("realPath", path) : undefined),
		}),
		left: [{ bundle: "aa", reason: "unreadable", path: "named.md", reference: "kb-ref:shut/x.md" }],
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

	for (const [access, config] of [
		["writable", PROJECT],
		["read-only", PROJECT.replace('path = "aa"\n', 'path = "aa"\naccess = "read"\n')],
	] as const) {
		it.effect(`refuses the move when it changes under the load of a ${access} bundle`, () =>
			withDir("okfit-across-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { ...tree, "okfit.toml": config, [named]: NAMED });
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
	}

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

	// A Markdown file that is no concept is read once more after the load, and nothing compares it with the load's text.
	const saved = "# Read me, saved again\n";
	for (const [what, at, change] of [
		["removed before", "before", (file: string) => rm(file)],
		[
			"saved again during",
			"after",
			async (file: string) => {
				await writeFile(`${file}.tmp`, saved);
				await rename(`${file}.tmp`, file);
			},
		],
	] as const) {
		it.effect(`refuses the move when a file that is not a concept is ${what} its read, and writes nothing`, () =>
			withDir("okfit-across-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { ...tree, [named]: NAMED, "aa/README.md": "# Read me\n" });
					const options = yield* optionsAt(dir);
					const file = join(dir, "aa/README.md");
					let opens = 0;
					const swap = MemoryFileSystem.interleave(() => Effect.promise(() => change(file)), {
						path: file,
						at,
						when: () => ++opens === 2,
					});
					yield* refusal(
						runMove({ ...options, dryRun: false }).pipe(
							Effect.provide(Layer.provideMerge(MemoryFileSystem.layerFaulty({ open: swap }), TestPlatform)),
						),
						"README.md (bundle aa)",
					);
					assert.strictEqual(swap.ran, 1);
					const after = yield* Effect.promise(() => treeOf(dir));
					assert.strictEqual(after[named], NAMED);
					assert.strictEqual(after["kb/decisions/x.md"], tree["kb/decisions/x.md"]);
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

describe("the writes of a move over several bundles", () => {
	/** `aa` and `bb` name `x`; `kb/a.md` links to it; `x` links to a file of its own bundle and to one of `aa`. */
	const project: Record<string, string> = {
		...tree,
		"bb/okfit.toml": own(KB_REF),
		"aa/named.md": NAMED,
		"bb/named.md": NAMED,
		"kb/a.md": concept("See [x](decisions/x.md).\n"),
		"kb/decisions/x.md": concept("See [a](../a.md) and [named](../../aa/named.md).\n"),
	};
	const AA_READ = { "okfit.toml": PROJECT.replace('path = "aa"\n', 'path = "aa"\naccess = "read"\n') };
	const MARK = "Typed by a person.\n";
	const typing = (file: string) => Effect.promise(async () => writeFile(file, (await readFile(file, "utf8")) + MARK));
	const files = (dir: string) => Effect.promise(() => treeOf(dir));

	/** Runs the move, with `faults` on the file system of the run alone. */
	const runAt = (
		dir: string,
		options: { readonly to?: string; readonly dryRun?: boolean; readonly faults?: MemoryFileSystemFaults } = {},
	) =>
		Effect.flatMap(optionsAt(dir, options.to), (move) => runMove({ ...move, dryRun: options.dryRun ?? false })).pipe(
			Effect.provide(Layer.provideMerge(MemoryFileSystem.layerFaulty(options.faults ?? {}), TestPlatform)),
		);

	/** How many file system calls a dry run makes: the plan's own. */
	const plannedAt = (dir: string) =>
		Effect.gen(function* () {
			let calls = 0;
			const counting = MemoryFileSystem.interleave(() => Effect.void, {
				when: () => {
					calls++;
					return false;
				},
			});
			yield* runAt(dir, { dryRun: true, faults: faultEveryCall(counting) });
			return calls;
		});

	/** The tree the same move leaves when nothing disturbs it. */
	const undisturbed = (to?: string) =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, project);
				yield* runAt(dir, to === undefined ? {} : { to });
				return yield* files(dir);
			}),
		);

	/** Fails the `nth` rename: each atomic write makes one, and the last is the move itself. */
	const failRename = (nth: number): MemoryFileSystemFaults => {
		let renames = 0;
		return { rename: (_from, to) => (++renames === nth ? denied("rename", String(to)) : undefined) };
	};

	const crossEdges = (dir: string) =>
		Effect.map(graphAt(dir), ({ graph }) =>
			graph.cross.map(({ from, to, via }) => `${from.bundle}:${from.id} -> ${to.bundle}:${to.id} (${via})`).sort(),
		);

	for (const [to, linked] of [
		["topics/y", "[a](../a.md) and [named](../../aa/named.md)"],
		["deep/er/y", "[a](../../a.md) and [named](../../../aa/named.md)"],
	] as const) {
		it.effect(`writes every bundle, and the references resolve (${to})`, () =>
			withDir("okfit-across-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, project);
					const before = yield* crossEdges(dir);
					assert.lengthOf(before, 3);
					yield* runAt(dir, { to });
					assert.deepStrictEqual(
						yield* crossEdges(dir),
						before.map((edge) => edge.replace("kb:decisions/x", `kb:${to}`)).sort(),
					);
					const after = yield* files(dir);
					assert.isUndefined(after["kb/decisions/x.md"]);
					assert.include(after[`kb/${to}.md`], linked);
					assert.include(after["kb/a.md"], `[x](${to}.md)`);
					for (const bundle of ["aa", "bb"]) assert.include(after[`${bundle}/named.md`], `[x](kb-ref:${to}.md)`);
				}),
			),
		);
	}

	it.effect("the order is the other bundles, the own bundle, the rename", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, project);
				const targets: Array<string> = [];
				yield* runAt(dir, {
					faults: {
						rename: (_from, to) => {
							targets.push(relative(dir, String(to)));
							return undefined;
						},
					},
				});
				assert.deepStrictEqual(targets, [
					"aa/named.md",
					"bb/named.md",
					"kb/a.md",
					"kb/decisions/x.md",
					"kb/topics/y.md",
				]);
			}),
		),
	);

	it.effect("a dry run writes nothing in any bundle", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, project);
				const before = yield* files(dir);
				const { plan } = yield* runAt(dir, { dryRun: true });
				assert.deepStrictEqual(yield* files(dir), before);
				assert.deepStrictEqual(plan, yield* planAt(dir));
				assert.deepStrictEqual(editedIn(plan), [
					["aa", ["named.md"]],
					["bb", ["named.md"]],
				]);
			}),
		),
	);

	for (const [what, over, file, detail] of [
		["a file of another bundle", {}, "bb/named.md", "named.md (bundle bb)"],
		[
			"an unedited file of a read-only bundle",
			{ ...AA_READ, "aa/other.md": concept() },
			"aa/other.md",
			"other.md (bundle aa)",
		],
		["a file of a read-only bundle that names the concept", AA_READ, "aa/named.md", "named.md (bundle aa)"],
	] as const) {
		it.effect(`${what} that changed after the plan refuses the whole move`, () =>
			withDir("okfit-across-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { ...project, ...over });
					const before = yield* files(dir);
					const last = yield* plannedAt(dir);
					let calls = 0;
					const swap = MemoryFileSystem.interleave(() => typing(join(dir, file)), { when: () => ++calls === last + 1 });
					const error = yield* Effect.flip(runAt(dir, { faults: faultEveryCall(swap) }));
					assert.strictEqual(swap.ran, 1);
					assert.instanceOf(error, MoveError);
					assert.strictEqual((error as MoveError).reason, "changed-during-read");
					assert.strictEqual((error as MoveError).detail, detail);
					// The destination's directory is made before the comparison, and holds nothing.
					const { "kb/topics/": _made, ...after } = yield* files(dir);
					assert.deepStrictEqual(after, { ...before, [file]: before[file] + MARK });
				}),
			),
		);
	}

	const failedAs = (error: unknown, expected: Pick<MoveWriteError, "file" | "written" | "finish">) => {
		assert.instanceOf(error, MoveWriteError);
		const { file, written, finish } = error as MoveWriteError;
		assert.deepStrictEqual({ file, written, finish }, expected);
	};

	it.effect("a failure in another bundle names the bundle, and running again finishes the move", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, project);
				failedAs(yield* Effect.flip(runAt(dir, { faults: failRename(2) })), {
					file: "named.md (bundle bb)",
					written: ["named.md (bundle aa)"],
					finish: "run-again",
				});
				yield* runAt(dir);
				assert.deepStrictEqual(yield* files(dir), yield* undisturbed());
			}),
		),
	);

	it.effect("a failure of the rename names every file in every bundle, and the rename finishes the move", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, project);
				// Deeper than the old place, so the moved file's own links change with it: running again would break them.
				const to = "deep/er/y";
				failedAs(yield* Effect.flip(runAt(dir, { to, faults: failRename(5) })), {
					file: "deep/er/y.md",
					written: ["named.md (bundle aa)", "named.md (bundle bb)", "a.md", "decisions/x.md"],
					finish: "rename",
				});
				yield* Effect.promise(() => rename(join(dir, "kb/decisions/x.md"), join(dir, "kb/deep/er/y.md")));
				assert.deepStrictEqual(yield* files(dir), yield* undisturbed(to));
			}),
		),
	);

	it.effect("a file of another bundle edited once the writes have begun is not written over", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, project);
				// Before the first rename, `aa/named.md`'s own: every comparison but the one at `bb/named.md`'s write is done.
				const swap = MemoryFileSystem.interleave(() => typing(join(dir, "bb/named.md")), { nth: 1 });
				failedAs(yield* Effect.flip(runAt(dir, { faults: { rename: swap } })), {
					file: "named.md (bundle bb)",
					written: ["named.md (bundle aa)"],
					finish: "run-again",
				});
				const after = yield* files(dir);
				assert.strictEqual(after["bb/named.md"], NAMED + MARK);
				assert.strictEqual(after["kb/a.md"], project["kb/a.md"]);
			}),
		),
	);

	it.effect("a link swapped in at a file of another bundle is not written through", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...project, "outside.md": NAMED });
				const file = join(dir, "bb/named.md");
				const swap = MemoryFileSystem.interleave(
					() =>
						Effect.promise(async () => {
							await rm(file);
							await symlink("../outside.md", file);
						}),
					{ nth: 1 },
				);
				const error = yield* Effect.flip(runAt(dir, { faults: { rename: swap } }));
				assert.strictEqual(swap.ran, 1);
				assert.instanceOf(error, MoveError);
				assert.strictEqual((error as MoveError).reason, "write-refused");
				assert.strictEqual((error as MoveError).detail, "named.md (bundle bb)\nnamed.md (bundle aa)");
				const after = yield* files(dir);
				assert.strictEqual(after["outside.md"], NAMED);
				assert.strictEqual(after["bb/named.md"], "-> ../outside.md");
				assert.strictEqual(after["kb/decisions/x.md"], project["kb/decisions/x.md"]);
			}),
		),
	);

	it.effect("a read bundle's files are never written", () =>
		withDir("okfit-across-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...project, ...AA_READ });
				const before = yield* Effect.promise(() => treeOf(join(dir, "aa")));
				const { plan } = yield* runAt(dir);
				assert.deepStrictEqual(yield* Effect.promise(() => treeOf(join(dir, "aa"))), before);
				assert.deepStrictEqual(
					plan.left.map(({ bundle, reason }) => [bundle, reason]),
					[["aa", "read-only"]],
				);
				const after = yield* files(dir);
				assert.isDefined(after["kb/topics/y.md"]);
				assert.include(after["bb/named.md"], "kb-ref:topics/y.md");
			}),
		),
	);
});
