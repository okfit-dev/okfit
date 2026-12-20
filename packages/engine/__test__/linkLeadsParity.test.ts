import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { AtomicFile } from "@effected/files";
import { MemoryFileSystem } from "@effected/memfs";
import { ConfinementError, readConfinedBytes } from "@okfit/core";
import type { FileSystem } from "effect";
import { Effect, Layer, Option } from "effect";
import { classifyLink, escapesRoot } from "../src/confinement.js";
import { linkedAt, readConfined, readOptionalOrSkip, writeConfined } from "../src/sync/write.js";
import { ROOT, seedPlatform } from "./utils/bundle.js";
import { HANG_TIMEOUT, linkCases, linkFixture } from "./utils/linkFixture.js";

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);

/**
 * Parity of the kit's `linkLeads` (the answer a confinement refusal carries) with okfit's own `classifyLink`, over real
 * links on a real disk. okfit used to re-ask after every refusal with `classifyLink` to tell an alias (`symlinked`) from
 * a link out (`symlink-escape`); the kit now says it on the refusal, and `writeConfined` and `readConfined` use that
 * answer. This table is what that rests on: a case where the two differ names itself.
 *
 * `classifyLink` is itself `checkConfined`'s refusal read the same way, so the table is also what keeps the three
 * routes of the kit (write, read, check) agreeing. A link loop, and a dangling link whose text leads back to itself, are
 * rows like any other: a link out.
 *
 * One kind of row differs on purpose, and is pinned as a difference so it cannot drift unseen: a path that is no link at
 * all but lies outside the root (`../x`, a sibling, the root itself). `classifyLink` says `Outside`, the kit refuses it
 * as `outside` and says nothing about a link (`linkLeads` is none), which okfit words as `symlink-escape` as before. No
 * okfit caller passes such a path (concept paths are under their root).
 */

type Answer = "confined" | "inside" | "outside" | "none" | `failed ${string}`;

/** What the kit answers for `relative` under `root`, by four routes: a write, a confined read, `checkConfined`, and the readers' `links: "resolve"` read. */
const kitAnswers = (root: string, relative: string) =>
	Effect.gen(function* () {
		const target = join(root, relative);
		const answer = (leads: Option.Option<"inside" | "outside">): Answer =>
			Option.getOrElse(leads, () => "none" as const);
		const written = yield* Effect.result(AtomicFile.write(target, "x\n", { confineTo: root }));
		const read = yield* Effect.result(AtomicFile.readText(target, { confineTo: root }));
		const checked = yield* AtomicFile.checkConfined(target, { confineTo: root });
		return {
			write:
				written._tag === "Success"
					? ("confined" as const)
					: written.failure._tag === "AtomicFileWriteError" && written.failure.isConfinementRefusal
						? answer(written.failure.linkLeads)
						: (`failed ${written.failure._tag}` as const),
			read:
				read._tag === "Success"
					? ("confined" as const)
					: read.failure.isConfinementRefusal
						? answer(read.failure.linkLeads)
						: (`failed ${read.failure.cause.reason._tag}` as const),
			check:
				checked._tag === "Confined"
					? ("confined" as const)
					: checked._tag === "Refused"
						? answer(Option.fromUndefinedOr(checked.linkLeads))
						: ("none" as const),
		};
	});

/** What okfit's classifier answers, in the kit's words. */
const okfitAnswer = (root: string, relative: string): Effect.Effect<Answer, never, never> =>
	Effect.provide(
		classifyLink(root, relative).pipe(
			Effect.map((classified) =>
				classified._tag === "Confined"
					? ("confined" as const)
					: classified._tag === "Inside"
						? ("inside" as const)
						: ("outside" as const),
			),
			Effect.catch((error) => Effect.succeed(`failed ${error._tag}` as const)),
		),
		platform,
	);

/** What the two writers an operation uses answer for `relative`, as the reason a skip carries (`undefined`: not refused). */
const writerAnswers = (root: string, relative: string) =>
	Effect.gen(function* () {
		const target = join(root, relative);
		const written = yield* writeConfined(root, target, "x\n");
		const read = yield* readConfined(root, target);
		return { write: written, read: "refused" in read ? read.refused : undefined };
	});

/** Shapes the shared fixture does not hold: a link to the root itself, a nested link out, and a nested link back in. */
const extraFixture = Effect.gen(function* () {
	const { root } = yield* linkFixture;
	yield* Effect.promise(async () => {
		await mkdir(join(root, "hold"));
		await symlink(join(root, "..", "out"), join(root, "hold", "leave"));
		await symlink(join(root, "hold"), join(root, "holdLink"));
		await symlink(root, join(root, "self"));
		await symlink(join(root, "real"), join(root, "hold", "backIn"));
		await writeFile(join(root, "hold", "plain.md"), "p");
		await symlink("../real/f.md", join(root, "hold", "relIn.md"));
	});
	return { root };
});

const extraCases: ReadonlyArray<{ readonly name: string; readonly relative: string }> = [
	{ name: "a link to the root itself", relative: "self" },
	{ name: "a file under a link to the root itself", relative: "self/real/f.md" },
	{ name: "a missing file under a link to the root itself", relative: "self/missing.md" },
	{ name: "a link to a directory inside that holds a link out, through both", relative: "holdLink/leave/o.md" },
	{ name: "a link to a directory inside that holds a link out, the nested link itself", relative: "holdLink/leave" },
	{
		name: "a link to a directory inside that holds a link out, a missing file under it",
		relative: "holdLink/leave/m.md",
	},
	{ name: "a link to a directory inside that holds a link back in", relative: "holdLink/backIn/f.md" },
	{ name: "a file under a link to a directory inside", relative: "holdLink/plain.md" },
	{ name: "a relative link in, under a link to a directory inside", relative: "holdLink/relIn.md" },
	{ name: "a missing file under a link to a directory inside", relative: "holdLink/zz.md" },
];

/** The reason a writer reports for what okfit's classifier says. */
const skipOf = (ours: Answer) =>
	ours === "confined" ? undefined : ours === "inside" ? "symlinked" : ours === "outside" ? "symlink-escape" : "?";

describe("the kit's linkLeads against classifyLink, over a real directory", () => {
	const rows = [
		...linkCases.map(({ name, relative }) => ({ name, relative, extra: false })),
		...extraCases.map(({ name, relative }) => ({ name, relative, extra: true })),
	];
	for (const { name, relative, extra } of rows) {
		it.effect(
			name,
			() =>
				Effect.gen(function* () {
					const { root } = yield* extra ? extraFixture : linkFixture;
					const ours = yield* okfitAnswer(root, relative);
					const kit = yield* kitAnswers(root, relative);
					assert.deepStrictEqual(kit, { write: ours, read: ours, check: ours }, `${name}: okfit says ${ours}`);
				}).pipe(Effect.provide(platform)),
			HANG_TIMEOUT,
		);
		it.effect(
			`${name}: the writers report what the classifier does`,
			() =>
				Effect.gen(function* () {
					const { root } = yield* extra ? extraFixture : linkFixture;
					const ours = yield* okfitAnswer(root, relative);
					const writers = yield* writerAnswers(root, relative);
					const expected = skipOf(ours);
					assert.deepStrictEqual(writers, { write: expected, read: expected }, `${name}: okfit says ${ours}`);
				}).pipe(Effect.provide(platform)),
			HANG_TIMEOUT,
		);
	}
});

/**
 * A dangling link whose text leads back to itself. With `missing` absent, `alias -> missing/../alias` and
 * `grow -> missing/../grow/x` answer `NotFound` (never `ELOOP`), so a walk that follows the link text to find where it
 * leads, and retries on `NotFound`, never returned. Every route a sync, verify or mv takes to such a path must return
 * `outside` or a refusal: the kit's three routes, okfit's classifier and `linkedAt`, the sync read, `escapesRoot`, and
 * core's `readConfinedBytes`. Each test has an explicit timeout so a hang fails fast and says which route.
 */
describe("a dangling link whose text leads back to itself", () => {
	const shapes = [
		["alias -> missing/../alias", "alias"],
		["grow -> missing/../grow/x", "grow"],
		["a file under alias", "alias/x.md"],
		["a file under grow", "grow/x.md"],
	] as const;
	for (const [name, relative] of shapes) {
		it.effect(
			`${name}: the kit refuses a write, a confined read and checkConfined as outside`,
			() =>
				Effect.gen(function* () {
					const { root } = yield* linkFixture;
					assert.deepStrictEqual(yield* kitAnswers(root, relative), {
						write: "outside",
						read: "outside",
						check: "outside",
					});
				}).pipe(Effect.provide(platform)),
			HANG_TIMEOUT,
		);
		it.effect(
			`${name}: okfit's classifyLink and linkedAt say a link out`,
			() =>
				Effect.gen(function* () {
					const { root } = yield* linkFixture;
					assert.deepStrictEqual(yield* classifyLink(root, relative), { _tag: "Outside" });
					assert.strictEqual(yield* linkedAt(root, relative), "symlink-escape");
				}).pipe(Effect.provide(platform)),
			HANG_TIMEOUT,
		);
		it.effect(
			`${name}: the sync read skips it, the writers refuse it, escapesRoot says it escapes`,
			() =>
				Effect.gen(function* () {
					const { root } = yield* linkFixture;
					assert.deepStrictEqual(yield* readOptionalOrSkip(root, join(root, relative)), { skip: "symlink-escape" });
					assert.deepStrictEqual(yield* writerAnswers(root, relative), {
						write: "symlink-escape",
						read: "symlink-escape",
					});
					assert.strictEqual(yield* escapesRoot(root, relative), true);
				}).pipe(Effect.provide(platform)),
			HANG_TIMEOUT,
		);
		it.effect(
			`${name}: core's confined read refuses it`,
			() =>
				Effect.gen(function* () {
					const { root } = yield* linkFixture;
					const error = yield* Effect.flip(readConfinedBytes(root, join(root, relative)));
					assert.instanceOf(error, ConfinementError);
					assert.match((error as ConfinementError).reason, /^(outside|unresolvable)$/);
				}).pipe(Effect.provide(platform)),
			HANG_TIMEOUT,
		);
	}
});

describe("the kit's linkLeads against classifyLink: a path that is no link and lies outside the root", () => {
	for (const [name, relative] of [
		["a `..` escape", "../out/o.md"],
		["a missing file under `..`", "../out/zz.md"],
		["a sibling of the root", "../root2/x.md"],
		["the root itself", ""],
	] as const) {
		it.effect(name, () =>
			Effect.gen(function* () {
				const { root } = yield* linkFixture;
				const ours = yield* okfitAnswer(root, relative);
				const kit = yield* kitAnswers(root, relative);
				assert.strictEqual(ours, "outside");
				// the kit refuses it as `outside` and says nothing about a link
				assert.deepStrictEqual(kit, { write: "none", read: "none", check: "none" });
				// okfit words it as before: containment that cannot be shown is a link out
				const writers = yield* writerAnswers(root, relative);
				assert.deepStrictEqual(writers, { write: "symlink-escape", read: "symlink-escape" });
			}).pipe(Effect.provide(platform)),
		);
	}
});

/** A link swapped in after the kit checked: the refusal is `changed`, and what stands at the path now is its answer. */
describe("the kit's linkLeads on a `changed` refusal against classifyLink of what stands there now", () => {
	const target = `${ROOT}/a.md`;
	const seed = {
		[target]: "plain\n",
		[`${ROOT}/real/f.md`]: "in\n",
		"/outside/o.md": "out\n",
	};
	const swaps: ReadonlyArray<
		readonly [
			string,
			(fs: FileSystem.FileSystem) => Effect.Effect<void, unknown>,
			"inside" | "outside",
			"inside" | "outside",
		]
	> = [
		[
			"swapped for a link out",
			(fs) => Effect.andThen(fs.remove(target), fs.symlink("/outside/o.md", target)),
			"outside",
			"outside",
		],
		[
			"swapped for a link to another file inside",
			(fs) => Effect.andThen(fs.remove(target), fs.symlink(`${ROOT}/real/f.md`, target)),
			"inside",
			"inside",
		],
	];
	it.effect("control: with nothing swapping, the same read is not refused", () =>
		Effect.gen(function* () {
			assert.strictEqual((yield* AtomicFile.readText(target, { confineTo: ROOT, links: "resolve" })).text, "plain\n");
		}).pipe(Effect.provide(seedPlatform(seed))),
	);
	for (const [name, swap, leads, ours] of swaps) {
		it.effect(`${name}: the kit says ${leads}, okfit says ${ours}`, () => {
			let armed = false;
			const change = MemoryFileSystem.interleave(swap, { path: target, at: "after", when: () => armed });
			const layer = seedPlatform(seed, { open: change });
			return Effect.gen(function* () {
				armed = true;
				const failure = yield* Effect.flip(AtomicFile.readText(target, { confineTo: ROOT, links: "resolve" }));
				assert.strictEqual(change.ran, 1, "the swap must have run");
				assert.deepStrictEqual(failure.refusalReason, Option.some("changed"));
				assert.deepStrictEqual(failure.linkLeads, Option.some(leads));
				// what okfit's own classifier says of the path as it stands now
				const now = yield* classifyLink(ROOT, "a.md");
				assert.strictEqual(now._tag === "Inside" ? "inside" : now._tag === "Outside" ? "outside" : "confined", ours);
			}).pipe(Effect.provide(layer));
		});
	}
});
