import { chmod, mkdir, realpath, rename, symlink } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { BundleEntry } from "@okfit/engine";
import { Effect, FileSystem, Layer, Option, PlatformError } from "effect";
import { TestConsole } from "effect/testing";
import type { ProjectSet } from "../../src/internal/bundle-set.js";
import {
	actingBundles,
	bundleHeading,
	documentBundle,
	holdingBundle,
	printSkipped,
	printUnavailable,
	printUnreadable,
	publicationHolder,
	readableBundles,
	relativeBundlePath,
} from "../../src/internal/bundle-set.js";
import { ValidateUsageError } from "../../src/internal/validate-usage.js";
import { entryOf } from "../utils/entry.js";
import { isCleanLine, withBundle } from "../utils/picker.js";
import { TestPlatform } from "../utils/platform.js";

/** The slice of a project these helpers read: the set's bundles, the selection and whether `--bundle` was given. */
/** No control character, bidi override or line break survives in `text`. */
const isClean = (text: string): boolean =>
	[...text].every((char) => {
		const code = char.codePointAt(0) ?? 0;
		return code > 0x1f && code !== 0x7f && code !== 0x202e;
	});

const projectOf = (
	bundles: ReadonlyArray<BundleEntry>,
	options: { readonly named?: string; readonly empty?: boolean } = {},
): ProjectSet => {
	const named = options.named === undefined ? undefined : bundles.find((entry) => entry.name === options.named);
	return {
		set: {
			bundles,
			checkouts: [],
			projectRoot: "/work",
			config: { extensions: {} },
		},
		resolved: { configPath: "/work/okfit.toml" },
		selected: named === undefined ? bundles : [named],
		named: named !== undefined,
		own: Option.none(),
	} as unknown as ProjectSet;
};

const publication = (title: string): string => `---\ntype: Publication\ntitle: ${title}\n---\n\n# ${title}\n`;
const module = (title: string): string => `---\ntype: Module\ntitle: ${title}\n---\n\n# ${title}\n`;

const reasonOf = <A, R>(effect: Effect.Effect<A, ValidateUsageError, R>) =>
	Effect.map(Effect.flip(effect), (error) => {
		assert.instanceOf(error, ValidateUsageError);
		return error.reason;
	});

describe("bundleHeading", () => {
	const set = projectOf([]).set;

	it.effect("prints an ordinary bundle as it always did", () =>
		Effect.sync(() => {
			const entry = entryOf("/work/okf", "read-write", { name: "kb" });
			assert.strictEqual(bundleHeading(set, entry), "bundle kb (okf)");
		}),
	);

	it.effect("prints a hostile name and path on one clean line", () =>
		Effect.sync(() => {
			const hostile = `evil${String.fromCharCode(0x1b)}[31m${String.fromCodePoint(0x202e)}\nforged\u2028second`;
			const entry = entryOf(`/work/${hostile}`, "read-write", { name: hostile });
			const heading = bundleHeading(set, entry);
			assert.isTrue(isClean(heading));
			assert.notInclude(heading, "\u2028");
			assert.include(heading, "forged");
			assert.isTrue(heading.startsWith("bundle evil"));
		}),
	);
});

describe("relativeBundlePath", () => {
	it.effect("is the bundle's path from the project root with forward slashes, `.` for the root, a `..` kept", () =>
		Effect.sync(() => {
			const at = (root: string) => relativeBundlePath(projectOf([]).set, entryOf(root, "read-write", { name: "kb" }));
			const projectRoot = projectOf([]).set.projectRoot;
			assert.strictEqual(at(`${projectRoot}/okf`), "okf");
			assert.strictEqual(at(`${projectRoot}/docs/okf`), "docs/okf");
			assert.strictEqual(at(projectRoot), ".");
			assert.strictEqual(at(`${projectRoot}/../sibling`), "../sibling");
		}),
	);
});

describe("bundleHeading, hostile directory", () => {
	it.effect("prints an ordinary name over a hostile parent directory on one clean line", () =>
		Effect.sync(() => {
			const hostile = `evil${String.fromCharCode(0x1b)}[31m${String.fromCodePoint(0x202e)}\nforged\u2028second`;
			const entry = entryOf(`/work/${hostile}/okf`, "read-write", { name: "kb" });
			const heading = bundleHeading(projectOf([]).set, entry);
			assert.isTrue(isClean(heading));
			assert.notInclude(heading, "\u2028");
			assert.isTrue(heading.startsWith("bundle kb ("));
			assert.include(heading, "forged");
		}),
	);
});

describe("actingBundles", () => {
	const a = entryOf("/work/a", "read-write", { name: "a" });
	const b = entryOf("/work/b", "read", { name: "b" });
	const gone = entryOf("/work/gone", "read-write", { name: "gone", state: "not-mounted" });

	it.effect("with --bundle gives that bundle alone", () =>
		Effect.gen(function* () {
			const entries = yield* actingBundles(projectOf([a, b], { named: "b" }), "/work");
			assert.deepStrictEqual(
				entries.map((entry) => entry.name),
				["b"],
			);
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("with --bundle naming a bundle that is not present is a usage error", () =>
		Effect.gen(function* () {
			assert.strictEqual(
				yield* reasonOf(actingBundles(projectOf([a, gone], { named: "gone" }), "/work")),
				'bundle "gone" is not mounted here (not-mounted)',
			);
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("without --bundle gives every present bundle in set order and leaves out one that is not mounted", () =>
		Effect.gen(function* () {
			const entries = yield* actingBundles(projectOf([a, gone, b]), "/work");
			assert.deepStrictEqual(
				entries.map((entry) => entry.name),
				["a", "b"],
			);
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("with no present bundle is the usage error of a command that has nothing to act on", () =>
		Effect.gen(function* () {
			assert.strictEqual(
				yield* reasonOf(actingBundles(projectOf([gone]), "/work")),
				"no bundle of this project is mounted",
			);
		}).pipe(Effect.provide(TestPlatform)),
	);
});

describe("publicationHolder", () => {
	it.effect("finds the one bundle whose concept at the id is a Publication", () =>
		withBundle([["publications/readme.md", publication("Readme")]], (rootA) =>
			withBundle([["publications/other.md", publication("Other")]], (rootB) =>
				Effect.gen(function* () {
					const a = entryOf(rootA, "read-write", { name: "a" });
					const b = entryOf(rootB, "read-write", { name: "b" });
					const holder = yield* publicationHolder(projectOf([a, b]), "publications/other", "/work");
					assert.strictEqual(holder.name, "b");
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);

	it.effect("ignores a same-named concept of another type", () =>
		withBundle([["publications/readme.md", module("Readme")]], (rootA) =>
			withBundle([["publications/readme.md", publication("Readme")]], (rootB) =>
				Effect.gen(function* () {
					const a = entryOf(rootA, "read-write", { name: "a" });
					const b = entryOf(rootB, "read-write", { name: "b" });
					const holder = yield* publicationHolder(projectOf([a, b]), "publications/readme", "/work");
					assert.strictEqual(holder.name, "b");
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);

	it.effect("is held by no bundle when the only concept at the id is not a Publication", () =>
		withBundle([["publications/readme.md", module("Readme")]], (rootA) =>
			withBundle([["other.md", module("Other")]], (rootB) =>
				Effect.gen(function* () {
					const a = entryOf(rootA, "read-write", { name: "a" });
					const b = entryOf(rootB, "read-write", { name: "b" });
					assert.strictEqual(
						yield* reasonOf(publicationHolder(projectOf([a, b]), "publications/readme", "/work")),
						"publications/readme is held by no bundle",
					);
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);

	it.effect("refuses an id two bundles hold as Publications, naming both", () =>
		withBundle([["publications/readme.md", publication("Readme")]], (rootA) =>
			withBundle([["publications/readme.md", publication("Readme")]], (rootB) =>
				Effect.gen(function* () {
					const a = entryOf(rootA, "read-write", { name: "a" });
					const b = entryOf(rootB, "read-write", { name: "b" });
					assert.strictEqual(
						yield* reasonOf(publicationHolder(projectOf([a, b]), "publications/readme", "/work")),
						"publications/readme is held by bundles a, b; name one with --bundle",
					);
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);

	it.effect("with --bundle gives that bundle and reads no other", () =>
		withBundle([["publications/readme.md", publication("Readme")]], (rootA) =>
			Effect.gen(function* () {
				const a = entryOf(rootA, "read-write", { name: "a" });
				const b = entryOf("/nowhere/at/all", "read-write", { name: "b" });
				const holder = yield* publicationHolder(projectOf([a, b], { named: "a" }), "publications/readme", "/work");
				assert.strictEqual(holder.name, "a");
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("prints a hostile bundle name on one clean line", () =>
		withBundle([["publications/readme.md", publication("Readme")]], (rootA) =>
			withBundle([["publications/readme.md", publication("Readme")]], (rootB) =>
				Effect.gen(function* () {
					const hostile = `evil\u001b[31m${String.fromCodePoint(0x202e)}\nforged`;
					const a = entryOf(rootA, "read-write", { name: hostile });
					const b = entryOf(rootB, "read-write", { name: "b" });
					const reason = yield* reasonOf(publicationHolder(projectOf([a, b]), "publications/readme", "/work"));
					assert.isTrue(isClean(reason));
					assert.include(reason, "forged");
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);
});

describe("publicationHolder, one candidate and unreadable bundles", () => {
	it.effect("returns the only candidate without loading it, whatever the id", () =>
		Effect.gen(function* () {
			const a = entryOf("/nowhere/at/all", "read-write", { name: "a" });
			const holder = yield* publicationHolder(projectOf([a]), "no/such/id", "/work");
			assert.strictEqual(holder.name, "a");
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("chooses the one holder and notes the unreadable bundle on stderr", () =>
		withBundle([["publications/readme.md", publication("Readme")]], (rootB) =>
			Effect.gen(function* () {
				const a = entryOf("/nowhere/at/all", "read-write", { name: "a" });
				const b = entryOf(rootB, "read-write", { name: "b" });
				const holder = yield* publicationHolder(projectOf([a, b]), "publications/readme", "/work");
				assert.strictEqual(holder.name, "b");
				assert.deepStrictEqual((yield* TestConsole.errorLines).map(String), ['note: could not read bundle "a"']);
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("names the unreadable bundle when no bundle holds the id", () =>
		withBundle([["other.md", module("Other")]], (rootB) =>
			Effect.gen(function* () {
				const a = entryOf("/nowhere/at/all", "read-write", { name: "a" });
				const b = entryOf(rootB, "read-write", { name: "b" });
				assert.strictEqual(
					yield* reasonOf(publicationHolder(projectOf([a, b]), "publications/readme", "/work")),
					"publications/readme is held by no bundle (could not read bundle a)",
				);
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("prints a hostile id on one clean line", () =>
		withBundle([["other.md", module("Other")]], (rootA) =>
			withBundle([["other.md", module("Other")]], (rootB) =>
				Effect.gen(function* () {
					const a = entryOf(rootA, "read-write", { name: "a" });
					const b = entryOf(rootB, "read-write", { name: "b" });
					const hostile = `evil\u001b[31m${String.fromCodePoint(0x202e)}\nforged`;
					const reason = yield* reasonOf(publicationHolder(projectOf([a, b]), hostile, "/work"));
					assert.isTrue(isClean(reason));
					assert.include(reason, "forged");
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);
});

describe("documentBundle", () => {
	it.effect("resolves to the one bundle that has the file", () =>
		withBundle([["decisions/a.md", module("A")]], (rootA) =>
			withBundle([["decisions/b.md", module("B")]], (rootB) =>
				Effect.gen(function* () {
					const a = entryOf(rootA, "read-write", { name: "a" });
					const b = entryOf(rootB, "read-write", { name: "b" });
					const found = yield* documentBundle(projectOf([a, b]), "decisions/b.md", "/work");
					assert.strictEqual(found.name, "b");
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);

	it.effect("returns the only acting bundle for a file that is not on disk yet, with no existence check", () =>
		withBundle([["decisions/a.md", module("A")]], (rootA) =>
			Effect.gen(function* () {
				const a = entryOf(rootA, "read-write", { name: "a" });
				assert.strictEqual((yield* documentBundle(projectOf([a]), "decisions/new.md", "/work")).name, "a");
				assert.strictEqual((yield* documentBundle(projectOf([a]), "nodir/new.md", "/work")).name, "a");
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("falls back to the one bundle whose parent directory exists when no bundle has the file", () =>
		withBundle([["decisions/a.md", module("A")]], (rootA) =>
			withBundle([["other/b.md", module("B")]], (rootB) =>
				Effect.gen(function* () {
					const a = entryOf(rootA, "read-write", { name: "a" });
					const b = entryOf(rootB, "read-write", { name: "b" });
					const found = yield* documentBundle(projectOf([a, b]), "decisions/new.md", "/work");
					assert.strictEqual(found.name, "a");
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);

	it.effect("refuses a new file when both bundles have the parent directory, naming both", () =>
		withBundle([["decisions/a.md", module("A")]], (rootA) =>
			withBundle([["decisions/b.md", module("B")]], (rootB) =>
				Effect.gen(function* () {
					const a = entryOf(rootA, "read-write", { name: "a" });
					const b = entryOf(rootB, "read-write", { name: "b" });
					assert.strictEqual(
						yield* reasonOf(documentBundle(projectOf([a, b]), "decisions/z.md", "/work")),
						"--document decisions/z.md matches bundles a, b; name one with --bundle",
					);
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);

	it.effect("refuses a new file when neither bundle has the parent directory", () =>
		withBundle([["decisions/a.md", module("A")]], (rootA) =>
			withBundle([["decisions/b.md", module("B")]], (rootB) =>
				Effect.gen(function* () {
					const a = entryOf(rootA, "read-write", { name: "a" });
					const b = entryOf(rootB, "read-write", { name: "b" });
					assert.strictEqual(
						yield* reasonOf(documentBundle(projectOf([a, b]), "missing/z.md", "/work")),
						"--document missing/z.md matches no bundle; name one with --bundle",
					);
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);

	it.effect("refuses a path two bundles hold", () =>
		withBundle([["decisions/x.md", module("X")]], (rootA) =>
			withBundle([["decisions/x.md", module("X")]], (rootB) =>
				Effect.gen(function* () {
					const a = entryOf(rootA, "read-write", { name: "a" });
					const b = entryOf(rootB, "read", { name: "b" });
					assert.strictEqual(
						yield* reasonOf(documentBundle(projectOf([a, b]), "decisions/x.md", "/work")),
						"--document decisions/x.md matches bundles a, b; name one with --bundle",
					);
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);

	it.effect("matches no bundle for a path that leaves the bundle when several are acting", () =>
		withBundle([["decisions/x.md", module("X")]], (rootA) =>
			withBundle([["decisions/y.md", module("Y")]], (rootB) =>
				Effect.gen(function* () {
					const a = entryOf(rootA, "read-write", { name: "a" });
					const b = entryOf(rootB, "read-write", { name: "b" });
					assert.strictEqual(
						yield* reasonOf(documentBundle(projectOf([a, b]), "../escape.md", "/work")),
						"--document ../escape.md matches no bundle; name one with --bundle",
					);
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);

	it.effect("prints a hostile document path on one clean line", () =>
		withBundle([["decisions/x.md", module("X")]], (rootA) =>
			withBundle([["decisions/y.md", module("Y")]], (rootB) =>
				Effect.gen(function* () {
					const a = entryOf(rootA, "read-write", { name: "a" });
					const b = entryOf(rootB, "read-write", { name: "b" });
					const hostile = `evil\u001b[31m${String.fromCodePoint(0x202e)}\nforged.md`;
					const reason = yield* reasonOf(documentBundle(projectOf([a, b]), hostile, "/work"));
					assert.isTrue(isClean(reason));
					assert.include(reason, "forged");
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);

	it.effect("with --bundle uses that bundle even when the file is in the other", () =>
		withBundle([["decisions/a.md", module("A")]], (rootA) =>
			withBundle([["decisions/b.md", module("B")]], (rootB) =>
				Effect.gen(function* () {
					const a = entryOf(rootA, "read-write", { name: "a" });
					const b = entryOf(rootB, "read-write", { name: "b" });
					const found = yield* documentBundle(projectOf([a, b], { named: "a" }), "decisions/b.md", "/work");
					assert.strictEqual(found.name, "a");
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);

	it.effect("prints hostile bundle names on one clean line", () =>
		withBundle([["decisions/x.md", module("X")]], (rootA) =>
			withBundle([["decisions/x.md", module("X")]], (rootB) =>
				Effect.gen(function* () {
					const hostile = `evil\u001b[31m${String.fromCodePoint(0x202e)}\nforged`;
					const a = entryOf(rootA, "read-write", { name: hostile });
					const b = entryOf(rootB, "read-write", { name: "b" });
					const reason = yield* reasonOf(documentBundle(projectOf([a, b]), "decisions/x.md", "/work"));
					assert.isTrue(isClean(reason));
					assert.include(reason, "forged");
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);
});

describe("holdingBundle, a path argument", () => {
	const files = [
		["a/x.md", module("X")],
		["b/y.md", module("Y")],
	] as const;
	const two = (root: string) => [
		entryOf(join(root, "a"), "read-write", { name: "a", realRoot: join(root, "a") }),
		entryOf(join(root, "b"), "read-write", { name: "b", realRoot: join(root, "b") }),
	];
	const real = (dir: string) => Effect.promise(() => realpath(dir));

	it.effect("does not resolve a bundle root the set already resolved", () =>
		withBundle(files, (dir) =>
			Effect.gen(function* () {
				const root = yield* real(dir);
				const resolved: Array<string> = [];
				const recording = Layer.effect(
					FileSystem.FileSystem,
					Effect.map(FileSystem.FileSystem, (fs) => ({
						...fs,
						realPath: (path: string) => {
							resolved.push(path);
							return fs.realPath(path);
						},
					})),
				);
				const holder = yield* holdingBundle(projectOf(two(root)), ["b/y.md"], root).pipe(Effect.provide(recording));
				assert.strictEqual(holder.name, "b");
				assert.deepStrictEqual(resolved, [join(root, "b/y.md")]);
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("a path through a link belongs to the bundle it resolves into", () =>
		withBundle(files, (dir) =>
			Effect.gen(function* () {
				const root = yield* real(dir);
				yield* Effect.promise(() => symlink(join(root, "b/y.md"), join(root, "a/link.md")));
				assert.strictEqual((yield* holdingBundle(projectOf(two(root)), ["a/link.md"], root)).name, "b");
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("a path outside every bundle by name belongs to the bundle its link leads into", () =>
		withBundle(files, (dir) =>
			Effect.gen(function* () {
				const root = yield* real(dir);
				yield* Effect.promise(() => symlink(join(root, "b"), join(root, "alias")));
				assert.strictEqual((yield* holdingBundle(projectOf(two(root)), ["alias/y.md"], root)).name, "b");
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("a bundle placed through the consumer's link is matched by its real root", () =>
		withBundle(files, (dir) =>
			Effect.gen(function* () {
				const root = yield* real(dir);
				yield* Effect.promise(async () => {
					await mkdir(join(root, "store"));
					await rename(join(root, "b"), join(root, "store/b"));
					await symlink(join(root, "store/b"), join(root, "b"));
				});
				const [a] = two(root);
				if (a === undefined) return assert.fail("no bundle a");
				const b = entryOf(join(root, "b"), "read-write", { name: "b", realRoot: join(root, "store/b") });
				for (const arg of ["b/y.md", "store/b/y.md"]) {
					assert.strictEqual((yield* holdingBundle(projectOf([a, b]), [arg], root)).name, "b", arg);
				}
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("a missing path under one bundle's root is looked up as an id", () =>
		withBundle([...files, ["b/a/z.md", module("Z")]], (dir) =>
			Effect.gen(function* () {
				const root = yield* real(dir);
				// `a/z` does not exist under bundle a, and is the id of a concept in b.
				assert.strictEqual((yield* holdingBundle(projectOf(two(root)), ["a/z"], root)).name, "b");
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("--bundle must still agree with a path", () =>
		withBundle(files, (dir) =>
			Effect.gen(function* () {
				const root = yield* real(dir);
				const reason = yield* reasonOf(
					holdingBundle(projectOf(two(root), { named: "a" }), ["b/y.md"], root) as Effect.Effect<
						BundleEntry,
						ValidateUsageError,
						FileSystem.FileSystem
					>,
				);
				assert.strictEqual(reason, "--bundle a disagrees with b/y.md, which lies in bundle b");
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("a path whose real path cannot be resolved belongs to the bundle that holds it by name", () =>
		withBundle(files, (dir) =>
			Effect.gen(function* () {
				const root = yield* real(dir);
				// The set placed b behind a link, so only its `root` holds the argument.
				const [a] = two(root);
				if (a === undefined) return assert.fail("no bundle a");
				const b = entryOf(join(root, "b"), "read-write", { name: "b", realRoot: join(root, "store/b") });
				const unresolvable = Layer.effect(
					FileSystem.FileSystem,
					Effect.map(FileSystem.FileSystem, (fs) => ({
						...fs,
						realPath: (path: string) =>
							Effect.fail(
								PlatformError.systemError({
									_tag: "PermissionDenied",
									module: "FileSystem",
									method: "realPath",
									pathOrDescriptor: path,
								}),
							),
					})),
				);
				const holder = yield* holdingBundle(projectOf([a, b]), ["b/y.md"], root).pipe(Effect.provide(unresolvable));
				assert.strictEqual(holder.name, "b");
			}).pipe(Effect.provide(TestPlatform)),
		),
	);
});

describe("holdingBundle, an id beside a bundle that cannot be read", () => {
	const files = [
		["lost/w.md", module("W")],
		["a/x.md", module("X")],
		["a/both.md", module("Both")],
		["b/z.md", module("Z")],
		["b/both.md", module("Both")],
	] as const;
	/** The three bundles, the file of `lost` unreadable (removing the fixture needs only its directory). */
	const project = (root: string) =>
		Effect.promise(async () => {
			await chmod(join(root, "lost/w.md"), 0o000);
			return projectOf(["lost", "a", "b"].map((name) => entryOf(join(root, name), "read-write", { name })));
		});

	it.effect("answers the only bundle with a file for the id, and reads none of them", () =>
		withBundle(files, (root) =>
			Effect.gen(function* () {
				const read: Array<string> = [];
				const recording = Layer.effect(
					FileSystem.FileSystem,
					Effect.map(FileSystem.FileSystem, (fs) => ({
						...fs,
						readDirectory: (path: string, options?: Parameters<typeof fs.readDirectory>[1]) => {
							read.push(path);
							return fs.readDirectory(path, options);
						},
					})),
				);
				for (const arg of ["z", "z.md", "/z"]) {
					const holder = yield* holdingBundle(yield* project(root), [arg], root).pipe(Effect.provide(recording));
					assert.strictEqual(holder.name, "b", arg);
				}
				assert.deepStrictEqual(read, []);
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("fails with the load failure when no file settles it", () =>
		withBundle(files, (root) =>
			Effect.gen(function* () {
				for (const arg of ["both", "nope"]) {
					const error = yield* Effect.flip(holdingBundle(yield* project(root), [arg], root));
					assert.strictEqual(error._tag, "BundleReadError", arg);
				}
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("tolerant: answers the one readable holder", () =>
		withBundle(files, (root) =>
			Effect.gen(function* () {
				assert.strictEqual((yield* holdingBundle(yield* project(root), ["z"], root, { tolerant: true })).name, "b");
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("tolerant: with no readable holder it is still the load failure, since that bundle may hold the id", () =>
		withBundle(files, (root) =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(holdingBundle(yield* project(root), ["nope"], root, { tolerant: true }));
				assert.strictEqual(error._tag, "BundleReadError");
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("tolerant: two readable holders are still ambiguous", () =>
		withBundle(files, (root) =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(holdingBundle(yield* project(root), ["both"], root, { tolerant: true }));
				assert.instanceOf(error, ValidateUsageError);
				assert.include(error.message, "both is held by bundles a, b; name one with --bundle");
			}).pipe(Effect.provide(TestPlatform)),
		),
	);
});

describe("printSkipped", () => {
	it.effect("prints a hostile bundle and checkout name on one clean line, and an ordinary note unchanged", () =>
		Effect.gen(function* () {
			const hostile = `evil\u001b[31m${String.fromCodePoint(0x202e)}${String.fromCodePoint(0xe0041)}\nforged`;
			yield* printSkipped([
				entryOf("/work/a", "read", { name: hostile, checkout: Option.some(hostile) }),
				entryOf("/work/b", "read", { name: "kit", checkout: Option.some("shared") }),
			]);
			const lines = (yield* TestConsole.errorLines).map(String);
			assert.strictEqual(lines.length, 2);
			assert.isTrue(isCleanLine(lines[0] ?? ""));
			assert.include(lines[0] ?? "", "forged");
			assert.strictEqual(lines[1], 'note: skipped bundle "kit": read-only (checkout "shared")');
		}),
	);
});

describe("readableBundles", () => {
	it.effect("keeps the bundles that load, drops the ones that do not, and says which", () =>
		withBundle([["a.md", module("A")]], (rootA) =>
			withBundle([["b.md", module("B")]], (rootB) =>
				Effect.gen(function* () {
					const a = entryOf(rootA, "read-write", { name: "a" });
					const gone = entryOf("/nowhere/at/all", "read-write", { name: "gone" });
					const b = entryOf(rootB, "read-write", { name: "b" });
					const project = projectOf([a, gone, b]);
					const found = yield* readableBundles(project.set, [a, gone, b]);
					assert.deepStrictEqual(
						found.acting.map((e) => e.name),
						["a", "b"],
					);
					// the set the graph is built over no longer holds the unreadable bundle
					assert.deepStrictEqual(
						found.set.bundles.map((e) => e.name),
						["a", "b"],
					);
					assert.deepStrictEqual(
						found.unreadable.map((e) => e.name),
						["gone"],
					);
					// control: the project's own set is untouched
					assert.strictEqual(project.set.bundles.length, 3);
				}).pipe(Effect.provide(TestPlatform)),
			),
		),
	);

	it.effect("finds nothing unreadable when every bundle loads", () =>
		withBundle([["a.md", module("A")]], (rootA) =>
			Effect.gen(function* () {
				const a = entryOf(rootA, "read-write", { name: "a" });
				const found = yield* readableBundles(projectOf([a]).set, [a]);
				assert.deepStrictEqual(found.unreadable, []);
				assert.strictEqual(found.acting.length, 1);
			}).pipe(Effect.provide(TestPlatform)),
		),
	);
});

describe("printUnavailable and printUnreadable", () => {
	const hostile = `evil\u001b[31m${String.fromCodePoint(0x202e)}\nforged`;

	it.effect("prints a not-mounted bundle's line on stdout, cleaned, and one stderr note per unreadable bundle", () =>
		Effect.gen(function* () {
			const absent = entryOf("/work/absent", "read-write", { name: hostile, state: "not-mounted" });
			const gone = entryOf("/nowhere", "read-write", { name: hostile });
			const project = projectOf([absent, gone]);
			yield* printUnavailable(project.set, [absent, gone]);
			yield* printUnreadable([gone]);
			const out = (yield* TestConsole.logLines).map(String);
			const err = (yield* TestConsole.errorLines).map(String);
			assert.strictEqual(out.length, 1);
			assert.include(out[0], ": not mounted");
			assert.strictEqual(err.length, 1);
			assert.isTrue(err[0]?.startsWith('note: could not read bundle "'));
			for (const line of [...out, ...err]) assert.isTrue(isCleanLine(line), JSON.stringify(line));
		}).pipe(Effect.provide(TestPlatform)),
	);
});
