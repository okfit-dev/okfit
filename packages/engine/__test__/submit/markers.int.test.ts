/**
 * @module-tag int
 */

// readConflicted reads the record's conflicted paths against the checkout: bounded, confined and regular files only.
import { execFileSync } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { MARKER_READ_CAP, readConflicted, unresolvedConflicts } from "../../src/submit/markers.js";
import { withDir } from "../utils/git.js";

const CONFLICT = "a\n<<<<<<< ours\nb\n=======\nc\n>>>>>>> theirs\nd\n";
const run = (dir: string, listed: ReadonlyArray<{ path: string; baseline: number }>) =>
	readConflicted(dir, listed).pipe(Effect.provide(NodeServices.layer));

describe("readConflicted", () => {
	it.effect("lists a file with more marker lines than its baseline, and drops one at its baseline", () =>
		withDir("okfit-markers-", (dir) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => writeFile(join(dir, "a.md"), CONFLICT));
				const open = yield* run(dir, [{ path: "a.md", baseline: 0 }]);
				assert.deepStrictEqual(open.unresolved, [{ path: "a.md", baseline: 0 }]);
				assert.isFalse(open.changed);
				const settled = yield* run(dir, [{ path: "a.md", baseline: 2 }]);
				assert.deepStrictEqual(settled.unresolved, []);
				assert.isTrue(settled.changed);
			}),
		),
	);

	it.effect("counts a marker followed by a tab, as git does, and not a heading underline", () =>
		withDir("okfit-markers-", (dir) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => writeFile(join(dir, "tab.md"), "<<<<<<<\tours\nx\n>>>>>>>\ttheirs\n"));
				yield* Effect.promise(() => writeFile(join(dir, "title.md"), "Title\n=======\ntext\n"));
				const found = yield* run(dir, [
					{ path: "tab.md", baseline: 0 },
					{ path: "title.md", baseline: 0 },
				]);
				assert.deepStrictEqual(
					found.unresolved.map((item) => item.path),
					["tab.md"],
				);
			}),
		),
	);

	it.effect(
		"a file that is gone (or under a directory that is gone) and a directory are resolved; a link at the file is not read",
		() =>
			withDir("okfit-markers-", (dir) =>
				Effect.gen(function* () {
					yield* Effect.promise(async () => {
						await writeFile(join(dir, "real.md"), CONFLICT);
						await symlink(join(dir, "real.md"), join(dir, "link.md"));
						await mkdir(join(dir, "folder"));
						await mkdir(join(dir, "elsewhere"));
						await writeFile(join(dir, "elsewhere", "x.md"), CONFLICT);
					});
					const found = yield* run(dir, [
						{ path: "gone.md", baseline: 0 },
						{ path: "gone/deeper.md", baseline: 0 },
						{ path: "folder", baseline: 0 },
					]);
					assert.deepStrictEqual(found.unresolved, []);
					// The kit's confined read refuses a link at the file: nothing shows it is resolved.
					const linked = yield* run(dir, [{ path: "link.md", baseline: 0 }]);
					assert.deepStrictEqual(linked.unresolved, [{ path: "link.md", baseline: 0 }]);
				}),
			),
	);

	it.effect("a path whose directory leads out of the checkout is dropped and named", () =>
		withDir("okfit-markers-", (outer) =>
			Effect.gen(function* () {
				const dir = join(outer, "checkout");
				const out = join(outer, "out");
				yield* Effect.promise(async () => {
					await mkdir(dir);
					await mkdir(out);
					await writeFile(join(out, "x.md"), "no markers here\n");
					await symlink(out, join(dir, "escape"));
				});
				const found = yield* run(dir, [{ path: "escape/x.md", baseline: 0 }]);
				assert.deepStrictEqual(found, { unresolved: [], changed: true, outside: ["escape/x.md"] });
			}),
		),
	);

	it.effect("a path under a directory link that stays inside the checkout stays unresolved", () =>
		withDir("okfit-markers-", (dir) =>
			Effect.gen(function* () {
				yield* Effect.promise(async () => {
					await mkdir(join(dir, "real"));
					await writeFile(join(dir, "real", "x.md"), CONFLICT);
					await symlink(join(dir, "real"), join(dir, "inner"));
				});
				const found = yield* run(dir, [{ path: "inner/x.md", baseline: 0 }]);
				assert.deepStrictEqual(found, {
					unresolved: [{ path: "inner/x.md", baseline: 0 }],
					changed: false,
					outside: [],
				});
			}),
		),
	);

	it.effect("a file bigger than the read cap is read only up to it and stays unresolved", () =>
		withDir("okfit-markers-", (dir) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => writeFile(join(dir, "big.md"), Buffer.alloc(MARKER_READ_CAP + 1, "x")));
				const found = yield* run(dir, [{ path: "big.md", baseline: 0 }]);
				assert.deepStrictEqual(found.unresolved, [{ path: "big.md", baseline: 0 }]);
			}),
		),
	);

	it.effect("a FIFO is resolved without being opened", () =>
		withDir("okfit-markers-", (dir) =>
			Effect.gen(function* () {
				execFileSync("mkfifo", [join(dir, "pipe.md")]);
				const found = yield* run(dir, [{ path: "pipe.md", baseline: 0 }]);
				assert.deepStrictEqual(found.unresolved, []);
			}),
		),
	);

	it.effect("drops a path that is not a plain checkout-relative path, unread", () =>
		withDir("okfit-markers-", (dir) =>
			Effect.gen(function* () {
				const found = yield* run(dir, [
					{ path: "../x.md", baseline: 0 },
					{ path: "/etc/passwd", baseline: 0 },
					{ path: ".", baseline: 0 },
					{ path: "./a.md", baseline: 0 },
					{ path: "a/./b.md", baseline: 0 },
				]);
				assert.deepStrictEqual(found.unresolved, []);
				assert.deepStrictEqual(found.outside, []);
				assert.isTrue(found.changed);
			}),
		),
	);
});

describe("unresolvedConflicts", () => {
	it.effect(
		"drops links and files past the read cap that hold no more markers than their baseline, never through a link",
		() =>
			withDir("okfit-markers-", (outer) =>
				Effect.gen(function* () {
					const dir = join(outer, "checkout");
					const out = join(outer, "out");
					const filler = "x".repeat(MARKER_READ_CAP);
					yield* Effect.promise(async () => {
						await mkdir(dir);
						await mkdir(out);
						await writeFile(join(dir, "big.md"), `${filler}\n`);
						// The markers are past the cap: only a whole read sees them.
						await writeFile(join(dir, "big-open.md"), `${filler}\n${CONFLICT}`);
						await writeFile(join(dir, "small.md"), "resolved\n");
						await symlink("nowhere.md", join(dir, "link.md"));
						await symlink("<<<<<<< ours\na\n=======\nb\n>>>>>>> theirs", join(dir, "link-open.md"));
						await writeFile(join(out, "big.md"), `${filler}\n`);
						await symlink("nowhere.md", join(out, "link.md"));
						await symlink(out, join(dir, "escape"));
					});
					const zero = (path: string) => ({ path, baseline: 0 });
					const found = yield* unresolvedConflicts(dir, [
						zero("big.md"),
						zero("big-open.md"),
						zero("small.md"),
						zero("link.md"),
						zero("link-open.md"),
						zero("escape/big.md"),
						zero("escape/link.md"),
						zero("gone.md"),
						zero("../out/link.md"),
					]).pipe(Effect.provide(NodeServices.layer));
					assert.deepStrictEqual(
						found.unresolved.map((item) => item.path),
						["big-open.md", "link-open.md"],
						"link-open.md dangles, but the markers are in its own text",
					);
					assert.deepStrictEqual(found.outside, ["escape/big.md", "escape/link.md"]);
					const only = yield* unresolvedConflicts(dir, [{ path: "big-open.md", baseline: 2 }]).pipe(
						Effect.provide(NodeServices.layer),
					);
					assert.deepStrictEqual(only, { unresolved: [], changed: true, outside: [] });
				}),
			),
	);
});
