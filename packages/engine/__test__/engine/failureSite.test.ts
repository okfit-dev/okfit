import { rm } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { ConfigCodecError, ConfigFileReadError, ConfigValidationError } from "@effected/config-file";
import { MemoryFileSystem } from "@effected/memfs";
import { Effect, Layer, Option, PlatformError } from "effect";
import { BundleSetConfigError } from "../../src/config/set.js";
import type { FailurePhase, FolderError } from "../../src/engine/events.js";
import { describeFolderError, namedPath } from "../../src/engine/failureSite.js";
import { ConfigMalformedError, ConfigPathNotFoundError } from "../../src/errors.js";
import { BROKEN, COLLIDING, COLLIDING_TREE, PROJECT_TREE, TWO_BUNDLES_TREE } from "../fixtures/folders.js";
import {
	added,
	build,
	changed,
	failedOf,
	folderAt,
	foldersPlatform,
	removed,
	resolvedOf,
	send,
} from "../utils/folders.js";
import { withDir } from "../utils/git.js";
import { writeTree } from "../utils/set.js";

const denied = (method: string, path: string | number) =>
	PlatformError.systemError({ _tag: "PermissionDenied", module: "FileSystem", method, pathOrDescriptor: path });

/** `foldersPlatform` where the named call fails with a `PermissionDenied` for the path that ends with `suffix`. */
const denying = (method: "exists" | "lstat" | "readFileString" | "realPath", suffix: () => string) =>
	Layer.provideMerge(
		MemoryFileSystem.layerFaulty({
			[method]: (path: string) => (path.endsWith(suffix()) ? Effect.fail(denied(method, path)) : undefined),
		}),
		foldersPlatform,
	);

interface Case {
	readonly name: string;
	readonly phase: FailurePhase;
	readonly tag: FolderError["_tag"];
	readonly tree: Readonly<Record<string, string>>;
	/** The file the failure names, relative to the project (`""` is the project directory). */
	readonly file: string;
	/** `true` when the folder failed before it had a project config file; otherwise its `okfit.toml` is the site's. */
	readonly noProject?: true;
	readonly explicit?: string;
	/** The call that is refused, and the end of the path it is refused for. */
	readonly deny?: { readonly method: "exists" | "lstat" | "readFileString" | "realPath"; readonly at: string };
}

/** The project's own file is right alone: the local file's template names an option only the project could declare. */
const BLAMED_TREE = {
	"okfit.toml": '[types.Recipe.scaffold.options.title]\ndescription = "The title."\n',
	"okfit.local.toml": '[types.Recipe.scaffold]\nbody = "# {cuisine}"\n',
};

const CASES: ReadonlyArray<Case> = [
	{
		name: "a --config path that is not there",
		phase: "project-config",
		tag: "ConfigPathNotFoundError",
		tree: {},
		file: "gone.toml",
		noProject: true,
		explicit: "gone.toml",
	},
	{
		name: "a project file that does not parse",
		phase: "project-config",
		tag: "ConfigMalformedError",
		tree: { "okfit.toml": BROKEN },
		file: "okfit.toml",
	},
	{
		name: "a project file that cannot be read",
		phase: "project-config",
		tag: "ConfigFileReadError",
		tree: PROJECT_TREE,
		file: "okfit.toml",
		noProject: true,
		deny: { method: "readFileString", at: "/okfit.toml" },
	},
	{
		name: "a --config path that cannot be looked at",
		phase: "project-config",
		tag: "PlatformError",
		tree: { "custom.toml": "" },
		file: "custom.toml",
		noProject: true,
		explicit: "custom.toml",
		deny: { method: "exists", at: "custom.toml" },
	},
	{
		name: "a local file that does not parse",
		phase: "local-config",
		tag: "ConfigMalformedError",
		tree: { ...PROJECT_TREE, "okfit.local.toml": BROKEN },
		file: "okfit.local.toml",
	},
	{
		name: "a project file that fails only once the local file is merged",
		phase: "local-config",
		tag: "ConfigMalformedError",
		tree: BLAMED_TREE,
		file: "okfit.toml",
	},
	{
		name: "a local file that cannot be looked at",
		phase: "local-config",
		tag: "PlatformError",
		tree: PROJECT_TREE,
		file: "okfit.local.toml",
		deny: { method: "exists", at: "/okfit.local.toml" },
	},
	{
		name: "a local file that cannot be read",
		phase: "local-config",
		tag: "PlatformError",
		tree: PROJECT_TREE,
		file: "okfit.local.toml",
		deny: { method: "readFileString", at: "/okfit.local.toml" },
	},
	{
		name: "a set that cannot exist",
		phase: "bundle-set",
		tag: "BundleSetConfigError",
		tree: { ...COLLIDING_TREE, "okfit.toml": COLLIDING },
		file: "okfit.toml",
	},
	{
		name: "a project directory that cannot be resolved",
		phase: "bundle-set",
		tag: "PlatformError",
		tree: PROJECT_TREE,
		file: "",
		deny: { method: "realPath", at: "" },
	},
	{
		name: "the directory of a bundle in no checkout that cannot be looked at",
		phase: "bundle-set",
		tag: "PlatformError",
		tree: TWO_BUNDLES_TREE,
		file: "alpha",
		deny: { method: "lstat", at: "/alpha" },
	},
];

describe("where a failed folder's error points", () => {
	for (const one of CASES) {
		let armed = "\0";
		it.effect(`${one.phase}: ${one.name} (${one.tag})`, () =>
			withDir("okfit-site-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, one.tree);
					const engine = yield* build();
					// `""` is the project directory itself, which every path under it starts with, so the whole path is matched.
					if (one.deny !== undefined) armed = one.deny.at === "" ? dir : one.deny.at;
					yield* send(engine, [
						added(folderAt(dir, one.explicit === undefined ? {} : { explicitConfigPath: Option.some(one.explicit) })),
					]);
					const { error, site } = failedOf(yield* engine.folder(dir));
					assert.strictEqual(error._tag, one.tag);
					assert.strictEqual(site.phase, one.phase);
					assert.deepStrictEqual(site.path, Option.some(join(dir, one.file)));
					assert.deepStrictEqual(
						site.projectConfig,
						one.noProject === true ? Option.none() : Option.some(join(dir, "okfit.toml")),
					);
				}),
			).pipe(Effect.provide(one.deny === undefined ? foldersPlatform : denying(one.deny.method, () => armed))),
		);
	}

	it.effect(
		"a bundle in a declared checkout whose own config cannot be read is that bundle's finding, and the folder resolves",
		() =>
			withDir("okfit-site-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, PROJECT_TREE);
					const engine = yield* build();
					yield* send(engine, [added(folderAt(dir))]);
					const { set } = resolvedOf(yield* engine.folder(dir));
					assert.deepStrictEqual(set.bundles.map(({ name, state }) => [name, state]).sort(), [
						["kit", "invalid"],
						["patterns", "present"],
					]);
				}),
			).pipe(Effect.provide(denying("readFileString", () => "/kit/okfit.toml"))),
	);

	it.effect("so is a bundle in no checkout whose own config cannot be read", () =>
		withDir("okfit-site-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, TWO_BUNDLES_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const { set } = resolvedOf(yield* engine.folder(dir));
				assert.deepStrictEqual(set.bundles.map(({ name, state, access }) => [name, state, access]).sort(), [
					["alpha", "invalid", "read"],
					["beta", "present", "read-write"],
					["own", "present", "read-write"],
				]);
			}),
		).pipe(Effect.provide(denying("readFileString", () => "/alpha/okfit.toml"))),
	);

	it.effect("the same error in another phase is another failure", () =>
		withDir("okfit-site-", (dir) =>
			Effect.gen(function* () {
				const project = join(dir, "okfit.toml");
				yield* writeTree(dir, BLAMED_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const merged = failedOf(yield* engine.folder(dir));
				assert.strictEqual(merged.site.phase, "local-config");
				// The project file now holds the template itself: the message is the same, and the local file has no part in it.
				yield* writeTree(dir, {
					"okfit.toml": `${BLAMED_TREE["okfit.toml"]}\n${BLAMED_TREE["okfit.local.toml"]}`,
				});
				const outcome = yield* send(engine, [{ _tag: "ConfigChanged", path: project }]);
				const alone = failedOf(outcome.folders.get(dir));
				assert.strictEqual(alone.error.message, merged.error.message);
				assert.strictEqual(alone.site.phase, "project-config");
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("the same error under a config file that moved is another failure", () => {
		let armed = "\0";
		return withDir("okfit-site-", (dir) =>
			Effect.gen(function* () {
				const [before, after] = [join(dir, "okfit.toml"), join(dir, ".config/okfit.toml")];
				yield* writeTree(dir, { "okfit.toml": PROJECT_TREE["okfit.toml"] ?? "" });
				const engine = yield* build();
				armed = dir;
				yield* send(engine, [added(folderAt(dir))]);
				const first = failedOf(yield* engine.folder(dir));
				assert.deepStrictEqual(first.site.projectConfig, Option.some(before));
				yield* writeTree(dir, { ".config/okfit.toml": PROJECT_TREE["okfit.toml"] ?? "" });
				yield* Effect.promise(() => rm(before));
				yield* send(engine, [removed(before), changed(after)]);
				const second = failedOf(yield* engine.folder(dir));
				assert.strictEqual(second.error.message, first.error.message);
				assert.deepStrictEqual(second.site.projectConfig, Option.some(after));
			}),
		).pipe(Effect.provide(denying("realPath", () => armed)));
	});

	it.effect("a secret in a config that does not parse is in neither the site nor the text", () =>
		withDir("okfit-site-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": 'token = "s3cr3t-value\n' });
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const { error, site } = failedOf(yield* engine.folder(dir));
				assert.strictEqual(error._tag, "ConfigMalformedError");
				assert.notInclude(JSON.stringify(site), "s3cr3t");
				assert.notInclude(describeFolderError(error, site.phase), "s3cr3t");
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);
});

describe("namedPath", () => {
	const cause = new Error("cause");
	const rows: ReadonlyArray<readonly [string, FolderError, string | undefined]> = [
		["ConfigPathNotFoundError", new ConfigPathNotFoundError({ path: "/p/a.toml" }), "/p/a.toml"],
		["ConfigMalformedError", new ConfigMalformedError({ path: "/p/a.toml", cause }), "/p/a.toml"],
		["ConfigFileReadError", new ConfigFileReadError({ path: "/p/a.toml", cause }), "/p/a.toml"],
		[
			"ConfigCodecError with a path",
			new ConfigCodecError({ codec: "toml", operation: "parse", path: "/p/a.toml", cause }),
			"/p/a.toml",
		],
		["ConfigCodecError without one", new ConfigCodecError({ codec: "toml", operation: "parse", cause }), undefined],
		[
			"ConfigValidationError with a path",
			new ConfigValidationError({ path: Option.some("/p/a.toml"), issue: cause }),
			"/p/a.toml",
		],
		["ConfigValidationError without one", new ConfigValidationError({ path: Option.none(), issue: cause }), undefined],
		["BundleSetConfigError", new BundleSetConfigError({ reason: "r", declarations: ["/p/a"] }), undefined],
		["PlatformError on a path", denied("stat", "/p/a"), "/p/a"],
		["PlatformError on a file descriptor", denied("read", 7), undefined],
		["PlatformError with no path", PlatformError.badArgument({ module: "FileSystem", method: "stat" }), undefined],
	];
	for (const [name, error, path] of rows) {
		it(name, () => assert.strictEqual(namedPath(error), path));
	}
});

describe("describeFolderError", () => {
	const error = denied("exists", "/p/okfit.toml");
	for (const [phase, lead] of [
		["project-config", "reading the project config failed"],
		["local-config", "reading the local config file failed"],
		["bundle-set", "building the bundle set failed"],
	] as const) {
		it(`leads a read failure with its phase: ${phase}`, () => {
			assert.strictEqual(
				describeFolderError(error, phase),
				`${lead}: PermissionDenied: FileSystem.exists (/p/okfit.toml)`,
			);
		});
	}

	it("leaves the errors whose own message says what failed as they are", () => {
		for (const own of [
			new ConfigPathNotFoundError({ path: "/p/a.toml" }),
			new ConfigMalformedError({ path: "/p/a.toml", cause: new Error("bad") }),
			new BundleSetConfigError({ reason: "r", declarations: ["d"] }),
		]) {
			assert.strictEqual(describeFolderError(own, "bundle-set"), own.message);
		}
	});
});
