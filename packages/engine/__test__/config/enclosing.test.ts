import { mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { enclosingCheckout } from "../../src/config/enclosing.js";
import { TestPlatform } from "../utils/platform.js";
import { writeTree } from "../utils/set.js";

const CHECKOUT = '[checkouts.shared]\nrepo = "acme/shared"\npath = "bundles/shared"\n';
const BUNDLE = '[bundle]\npath = "."\nprofile = "none"\n';
/** A project that declares the checkout `shared`, which holds the bundle `kit` under a config of its own. */
const TREE = {
	"okfit.toml": CHECKOUT,
	"bundles/shared/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
	"bundles/shared/kit/okfit.toml": BUNDLE,
	"elsewhere/okfit.toml": BUNDLE,
};

const withTree = <A, E, R>(files: Readonly<Record<string, string>>, body: (dir: string) => Effect.Effect<A, E, R>) =>
	Effect.acquireUseRelease(
		Effect.promise(async () => realpath(await mkdtemp(join(tmpdir(), "okfit-enclosing-")))),
		(dir) => Effect.andThen(writeTree(dir, files), body(dir)),
		(dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
	).pipe(Effect.provide(TestPlatform));

/** `<checkout> <config path from the tree's root>`, or `none`. */
const found = (dir: string, root: string, noLocal = false) =>
	Effect.map(
		enclosingCheckout({ projectRoot: join(dir, root), noLocal }),
		Option.match({
			onNone: () => "none",
			onSome: (at) => `${at.checkout} ${at.config.slice(dir.length + 1)}`,
		}),
	);

describe("enclosingCheckout", () => {
	it.effect("finds the checkout that is the project root", () =>
		withTree(TREE, (dir) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* found(dir, "bundles/shared"), "shared okfit.toml");
			}),
		),
	);

	it.effect("passes a config in between that declares no checkout", () =>
		withTree(TREE, (dir) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* found(dir, "bundles/shared/kit"), "shared okfit.toml");
			}),
		),
	);

	it.effect("finds none for the declaring project itself, or for a root outside its checkouts", () =>
		withTree(TREE, (dir) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* found(dir, "."), "none");
				assert.strictEqual(yield* found(dir, "elsewhere"), "none");
			}),
		),
	);

	it.effect("answers the checkout's directory, its access and every config file it read", () =>
		withTree(
			{
				...TREE,
				"okfit.toml": `${CHECKOUT}access = "read-write"\n\n[checkouts.inner]\nrepo = "acme/inner"\npath = "bundles/shared/inner"\n`,
				"okfit.local.toml": '[checkouts.shared]\naccess = "read"\n',
				"bundles/shared/inner/note.md": "",
			},
			(dir) =>
				Effect.gen(function* () {
					const at = (root: string, noLocal: boolean) =>
						Effect.map(enclosingCheckout({ projectRoot: join(dir, root), noLocal }), Option.getOrThrow);
					const project = join(dir, "okfit.toml");
					const local = join(dir, "okfit.local.toml");
					const shared = { checkout: "shared", config: project, path: join(dir, "bundles/shared"), ownConfig: true };
					const inner = { name: "inner", path: join(dir, "bundles/shared/inner"), config: project };
					assert.deepStrictEqual(yield* at("bundles/shared/kit", true), {
						...shared,
						access: "read-write",
						readOnly: [inner],
						sources: [project],
					});
					assert.deepStrictEqual(yield* at("bundles/shared/kit", false), {
						...shared,
						access: "read",
						// The local file is what makes `shared` read-only, so it is the one to change.
						readOnlyBy: { name: "shared", path: shared.path, config: local },
						readOnly: [{ name: "shared", path: shared.path, config: local }, inner],
						sources: [project, local],
					});
					// An omitted access is read.
					assert.strictEqual((yield* at("bundles/shared/inner", true)).access, "read");
				}),
		),
	);

	it.effect("names the outer read-only checkout for a writable one inside it", () =>
		withTree(
			{
				"okfit.toml": `${CHECKOUT}\n[checkouts.rw]\nrepo = "acme/rw"\npath = "bundles/shared/rw"\naccess = "read-write"\n`,
				"bundles/shared/rw/note.md": "",
			},
			(dir) =>
				Effect.gen(function* () {
					const at = Option.getOrThrow(yield* enclosingCheckout({ projectRoot: join(dir, "bundles/shared/rw") }));
					assert.deepStrictEqual([at.checkout, at.access, at.readOnlyBy?.name], ["rw", "read", "shared"]);
				}),
		),
	);

	it.effect("says whether the checkout has a config between its root and the project root", () =>
		withTree(
			{
				"okfit.toml": CHECKOUT,
				"bundles/okfit.toml": BUNDLE,
				"bundles/shared/sub/deep/note.md": "",
			},
			(dir) =>
				Effect.gen(function* () {
					const own = Effect.map(
						enclosingCheckout({ projectRoot: join(dir, "bundles/shared/sub/deep") }),
						(at) => Option.getOrThrow(at).ownConfig,
					);
					// A config above the checkout is not the checkout's.
					assert.isFalse(yield* own);
					yield* writeTree(dir, { "bundles/shared/.config/okfit.toml": BUNDLE });
					assert.isTrue(yield* own);
				}),
		),
	);

	it.effect("answers read for a writable checkout inside a read-only one", () =>
		withTree(
			{
				...TREE,
				"okfit.toml": `${CHECKOUT}\n[checkouts.inner]\nrepo = "acme/inner"\npath = "bundles/shared/inner"\naccess = "read-write"\n`,
				"bundles/shared/inner/note.md": "",
			},
			(dir) =>
				Effect.gen(function* () {
					const at = yield* enclosingCheckout({ projectRoot: join(dir, "bundles/shared/inner") });
					assert.strictEqual(Option.getOrThrow(at).checkout, "inner");
					assert.strictEqual(Option.getOrThrow(at).access, "read");
				}),
		),
	);

	it.effect("reads the local file, names it, and ignores it with noLocal", () =>
		withTree({ ...TREE, "okfit.toml": 'repo = "acme/app"\n', "okfit.local.toml": CHECKOUT }, (dir) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* found(dir, "bundles/shared/kit"), "shared okfit.local.toml");
				assert.strictEqual(yield* found(dir, "bundles/shared/kit", true), "none");
			}),
		),
	);

	it.effect("finds each project config name, and the innermost checkout", () =>
		withTree(
			{
				".config/okfit.toml": `${CHECKOUT}\n[checkouts.inner]\nrepo = "acme/inner"\npath = "bundles/shared/inner"\n`,
				"bundles/shared/inner/kit/okfit.toml": BUNDLE,
			},
			(dir) =>
				Effect.gen(function* () {
					assert.strictEqual(yield* found(dir, "bundles/shared/inner/kit"), "inner .config/okfit.toml");
				}),
		),
	);

	it.effect("passes over a config that does not parse", () =>
		withTree({ ...TREE, "bundles/shared/okfit.toml": "[broken" }, (dir) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* found(dir, "bundles/shared/kit"), "shared okfit.toml");
			}),
		),
	);

	it.effect("finds none, and does not fail, when the only config above does not parse", () =>
		withTree({ ...TREE, "okfit.toml": "[broken" }, (dir) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* found(dir, "bundles/shared/kit"), "none");
			}),
		),
	);

	it.effect("finds none, and does not fail, when the config above places its checkout at its own directory", () =>
		withTree({ ...TREE, "okfit.toml": CHECKOUT.replace("bundles/shared", ".") }, (dir) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* found(dir, "bundles/shared/kit"), "none");
			}),
		),
	);

	it.effect("finds none, and does not fail, when the local file beside a valid config does not parse", () =>
		withTree({ ...TREE, "okfit.local.toml": "[broken" }, (dir) =>
			Effect.gen(function* () {
				assert.strictEqual(yield* found(dir, "bundles/shared/kit"), "none");
				// Control: the local file is what hides the checkout.
				assert.strictEqual(yield* found(dir, "bundles/shared/kit", true), "shared okfit.toml");
			}),
		),
	);

	it.effect("follows a link to the project root to where it really is", () =>
		withTree(TREE, (dir) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => symlink(join(dir, "bundles/shared/kit"), join(dir, "elsewhere/kit")));
				assert.strictEqual(yield* found(dir, "elsewhere/kit"), "shared okfit.toml");
			}),
		),
	);

	it.effect("finds the project along the path as given when the checkout is itself a link", () =>
		withTree({ "app/okfit.toml": CHECKOUT, "real/kit/okfit.toml": BUNDLE, "app/bundles/note.md": "" }, (dir) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => symlink(join(dir, "real"), join(dir, "app/bundles/shared")));
				assert.strictEqual(yield* found(dir, "app/bundles/shared/kit"), "shared app/okfit.toml");
				assert.strictEqual(yield* found(dir, "real/kit"), "none");
			}),
		),
	);
});
