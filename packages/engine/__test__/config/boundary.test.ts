// The one resolver of the checkout boundary (boundary-rule.md): a table of path shapes, each resolved over the
// recording filesystem, which must show that the walk only looks entries up (`lstat`, `readLink`) and never reads, lists or opens anything
// under a refused link's target.

import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { Boundary, KnownCheckout } from "../../src/config/boundary.js";
import { resolveBoundary } from "../../src/config/boundary.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { recordingPlatform } from "../utils/references.js";
import { touching } from "../utils/set.js";

/**
 * The tree every case shares, under `dir`:
 *
 * - `p/` the project: `okf/`, `file.txt`, consumer links `alias -> bundles/shared`, `linked -> ../realco`,
 *   `chain -> bundles/shared/out`, `up -> bundles/shared/..`, `cdang -> nowhere`, `l1 <-> l2`;
 * - `p/bundles/shared/` checkout `shared`: `kit/`, `real/`, `inner/` (checkout `inner`, holding `team/` and
 *   `up -> ..`), and the links `stay -> real`, `out -> ../../../outside`, `dang -> nowhere`, `loop1 <-> loop2`,
 *   `tod -> ../other`;
 * - `p/bundles/other/` checkout `other`;
 * - `realco/` checkout `realco`, reached as `p/linked`, holding `kit/` and `out -> ../outside`;
 * - `outside/` a directory no checkout holds, which no refused case may touch.
 */
const tree = (dir: string) =>
	Effect.promise(async () => {
		const p = join(dir, "p");
		const shared = join(p, "bundles", "shared");
		for (const d of [
			join(p, "okf"),
			join(shared, "kit"),
			join(shared, "real"),
			join(shared, "inner", "team"),
			join(p, "bundles", "other"),
			join(dir, "realco", "kit"),
			join(dir, "outside", "secret"),
		]) {
			await mkdir(d, { recursive: true });
		}
		await writeFile(join(p, "file.txt"), "x\n");
		await writeFile(join(dir, "outside", "secret", "leak.md"), "leak\n");
		const links: ReadonlyArray<readonly [string, string]> = [
			[join(p, "alias"), "bundles/shared"],
			[join(p, "linked"), "../realco"],
			[join(p, "chain"), "bundles/shared/out"],
			[join(p, "up"), "bundles/shared/.."],
			[join(p, "cdang"), "nowhere"],
			[join(p, "l1"), "l2"],
			[join(p, "l2"), "l1"],
			[join(shared, "stay"), "real"],
			[join(shared, "out"), "../../../outside"],
			[join(shared, "dang"), "nowhere"],
			[join(shared, "loop1"), "loop2"],
			[join(shared, "loop2"), "loop1"],
			[join(shared, "tod"), "../other"],
			[join(shared, "inner", "up"), ".."],
			[join(dir, "realco", "out"), "../outside"],
		];
		for (const [link, target] of links) await symlink(target, link);
	});

type Expected =
	| { readonly _tag: "resolved" | "absent"; readonly real: string; readonly within: ReadonlyArray<string> }
	| {
			readonly _tag: "leaves";
			readonly checkout: string;
			readonly link: string;
			readonly reason: "link" | "unreadable";
	  };

describe("resolveBoundary", () => {
	const cases: ReadonlyArray<readonly [string, string, (dir: string) => Expected]> = [
		["a plain directory", "p/okf", (d) => ({ _tag: "resolved", real: join(d, "p/okf"), within: [] })],
		["the anchor itself", "p", (d) => ({ _tag: "resolved", real: join(d, "p"), within: [] })],
		["an absent tail", "p/nope/deeper", (d) => ({ _tag: "absent", real: join(d, "p/nope/deeper"), within: [] })],
		[
			"a file used as a directory",
			"p/file.txt/x",
			(d) => ({ _tag: "absent", real: join(d, "p/file.txt/x"), within: [] }),
		],
		[
			"an absent tail inside a checkout",
			"p/bundles/shared/gone",
			(d) => ({ _tag: "absent", real: join(d, "p/bundles/shared/gone"), within: ["shared"] }),
		],
		[
			"a consumer link into a checkout",
			"p/alias/kit",
			(d) => ({ _tag: "resolved", real: join(d, "p/bundles/shared/kit"), within: ["shared"] }),
		],
		[
			"a checkout link that stays inside",
			"p/bundles/shared/stay",
			(d) => ({ _tag: "resolved", real: join(d, "p/bundles/shared/real"), within: ["shared"] }),
		],
		[
			"a checkout link that leaves",
			"p/bundles/shared/out/secret",
			(d) => ({ _tag: "leaves", checkout: "shared", link: join(d, "p/bundles/shared/out"), reason: "link" }),
		],
		[
			"the same link reached through a consumer alias",
			"p/alias/out/secret",
			(d) => ({ _tag: "leaves", checkout: "shared", link: join(d, "p/bundles/shared/out"), reason: "link" }),
		],
		[
			"a consumer link whose text runs through a checkout link that leaves",
			"p/chain/secret",
			(d) => ({ _tag: "leaves", checkout: "shared", link: join(d, "p/bundles/shared/out"), reason: "link" }),
		],
		[
			"a dangling checkout link",
			"p/bundles/shared/dang",
			(d) => ({ _tag: "leaves", checkout: "shared", link: join(d, "p/bundles/shared/dang"), reason: "link" }),
		],
		// the consumer's link is followed: the absent path is where it points
		["a dangling consumer link", "p/cdang/x", (d) => ({ _tag: "absent", real: join(d, "p/nowhere/x"), within: [] })],
		[
			"a checkout link loop",
			"p/bundles/shared/loop1",
			(d) => ({ _tag: "leaves", checkout: "shared", link: join(d, "p/bundles/shared/loop1"), reason: "link" }),
		],
		["a consumer link loop", "p/l1", (d) => ({ _tag: "absent", real: join(d, "p/l1"), within: [] })],
		[
			"a checkout link to another declared checkout",
			"p/bundles/shared/tod",
			(d) => ({ _tag: "leaves", checkout: "shared", link: join(d, "p/bundles/shared/tod"), reason: "link" }),
		],
		[
			"a nested checkout's own content",
			"p/bundles/shared/inner/team",
			(d) => ({ _tag: "resolved", real: join(d, "p/bundles/shared/inner/team"), within: ["shared", "inner"] }),
		],
		[
			"a nested checkout's link up into the outer one leaves the inner one",
			"p/bundles/shared/inner/up/kit",
			(d) => ({ _tag: "leaves", checkout: "inner", link: join(d, "p/bundles/shared/inner/up"), reason: "link" }),
		],
		[
			"a checkout reached through a consumer link",
			"p/linked/kit",
			(d) => ({ _tag: "resolved", real: join(d, "realco/kit"), within: ["realco"] }),
		],
		[
			"a link out stored in a checkout reached through a consumer link",
			"p/linked/out/secret",
			(d) => ({ _tag: "leaves", checkout: "realco", link: join(d, "realco/out"), reason: "link" }),
		],
		[
			"a consumer link's .. steps from the real directory it reached",
			"p/up",
			(d) => ({ _tag: "resolved", real: join(d, "p/bundles"), within: [] }),
		],
		[
			"a path outside the project is walked from the filesystem root",
			"outside/secret",
			(d) => ({ _tag: "resolved", real: join(d, "outside/secret"), within: [] }),
		],
	];

	for (const [label, rel, expected] of cases) {
		it.effect(label, () =>
			withDir("okfit-boundary-", (dir) =>
				Effect.gen(function* () {
					yield* tree(dir);
					const p = join(dir, "p");
					const checkouts: ReadonlyArray<KnownCheckout> = [
						{ name: "shared", real: join(p, "bundles", "shared") },
						{ name: "inner", real: join(p, "bundles", "shared", "inner") },
						{ name: "other", real: join(p, "bundles", "other") },
						{ name: "realco", real: join(dir, "realco") },
					];
					const calls: Array<string> = [];
					const result: Boundary = yield* resolveBoundary({
						target: join(dir, rel),
						anchors: [{ path: p, real: p }],
						checkouts,
					}).pipe(Effect.provide(recordingPlatform(calls)));
					assert.deepStrictEqual(result, expected(dir));
					// only lstat of prefixes, readLink of a link and, where the platform reports no inode, realPath of a checkout
					assert.deepStrictEqual(
						calls.filter((call) => !/^(lstat|realPath|readLink) /.test(call)),
						[],
					);
					for (const call of calls.filter((c) => /^(realPath|readLink) /.test(c))) {
						assert.isTrue(calls.includes(`lstat ${call.slice(call.indexOf(" ") + 1)}`), `${call} was lstat'ed first`);
					}
					if (result._tag === "leaves") {
						// nothing under the refused link's target is read, listed or opened
						assert.deepStrictEqual(touching(calls, join(dir, "outside"), result.link), []);
					}
				}),
			),
		);
	}

	it.effect(
		"an outer checkout's link that passes through a link leaving an inner checkout is refused for the inner one",
		() =>
			withDir("okfit-boundary-", (dir) =>
				Effect.gen(function* () {
					yield* tree(dir);
					const shared = join(dir, "p", "bundles", "shared");
					// `inner/x` leaves `inner` and stays in `shared`; `through` is stored in `shared` and ends there too
					yield* Effect.promise(async () => {
						await symlink("../kit", join(shared, "inner", "x"));
						await symlink("inner/x", join(shared, "through"));
					});
					const result = yield* resolveBoundary({
						target: join(shared, "through"),
						anchors: [{ path: join(dir, "p"), real: join(dir, "p") }],
						checkouts: [
							{ name: "shared", real: shared },
							{ name: "inner", real: join(shared, "inner") },
						],
					}).pipe(Effect.provide(TestPlatform));
					assert.deepStrictEqual(result, {
						_tag: "leaves",
						checkout: "inner",
						link: join(shared, "inner", "x"),
						reason: "link",
					});
				}),
			),
	);

	it.effect(
		"with no checkout declared, a single bundle's walk looks up the target and the directories above it, nothing else",
		() =>
			withDir("okfit-boundary-", (dir) =>
				Effect.gen(function* () {
					yield* tree(dir);
					const p = join(dir, "p");
					const calls: Array<string> = [];
					const result = yield* resolveBoundary({
						target: join(p, "okf"),
						anchors: [{ path: p, real: p }],
						checkouts: [],
					}).pipe(Effect.provide(recordingPlatform(calls)));
					assert.strictEqual(result._tag, "resolved");
					const above = (at: string): ReadonlyArray<string> =>
						dirname(at) === at ? [at] : [...above(dirname(at)), at];
					assert.deepStrictEqual(
						calls,
						above(join(p, "okf")).map((at) => `lstat ${at}`),
					);
				}),
			),
	);
});

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
	"resolveBoundary and an unreadable directory",
	() => {
		it.effect("inside a checkout it is leaves (unreadable); in the consumer's territory the failure propagates", () =>
			withDir("okfit-boundary-", (dir) =>
				Effect.gen(function* () {
					const p = join(dir, "p");
					yield* Effect.promise(async () => {
						await mkdir(join(p, "bundles", "shared", "locked", "kit"), { recursive: true });
						await mkdir(join(p, "mine", "locked", "kit"), { recursive: true });
						await chmod(join(p, "bundles", "shared", "locked"), 0);
						await chmod(join(p, "mine", "locked"), 0);
					});
					const run = (target: string) =>
						resolveBoundary({
							target,
							anchors: [{ path: p, real: p }],
							checkouts: [{ name: "shared", real: join(p, "bundles", "shared") }],
						}).pipe(Effect.provide(TestPlatform));
					const inside = yield* run(join(p, "bundles", "shared", "locked", "kit")).pipe(
						Effect.ensuring(Effect.promise(() => chmod(join(p, "bundles", "shared", "locked"), 0o755))),
					);
					assert.deepStrictEqual(inside, {
						_tag: "leaves",
						checkout: "shared",
						link: join(p, "bundles", "shared", "locked", "kit"),
						reason: "unreadable",
					});
					const consumer = yield* Effect.flip(run(join(p, "mine", "locked", "kit"))).pipe(
						Effect.ensuring(Effect.promise(() => chmod(join(p, "mine", "locked"), 0o755))),
					);
					assert.strictEqual(consumer.reason._tag, "PermissionDenied");
				}),
			),
		);
	},
);
