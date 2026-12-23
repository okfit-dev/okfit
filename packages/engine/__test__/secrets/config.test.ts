import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Path } from "effect";
import { findSecretsConfig, readSecretsConfig } from "../../src/secrets/config.js";
import { TestPlatform } from "../utils/platform.js";

const RULE = "[[rules]]\nid = \"mine\"\nregex = '''MINE-[0-9]{6}'''\n";

const inProject = <A, E, R>(
	files: Readonly<Record<string, string>>,
	use: (root: string, outside: string) => Effect.Effect<A, E, R>,
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "okfit-secrets-" }));
		const root = path.join(dir, "project");
		yield* fs.makeDirectory(path.join(root, ".config"), { recursive: true });
		for (const [name, text] of Object.entries(files)) yield* fs.writeFileString(path.join(root, name), text);
		return yield* use(root, dir);
	}).pipe(Effect.scoped, Effect.provide(TestPlatform));

/** The config of the project at `root`, with no open buffer. */
const found = (root: string) => Effect.flatMap(FileSystem.FileSystem, (disk) => findSecretsConfig(root, disk));

describe("findSecretsConfig", () => {
	it.effect("takes .config/betterleaks.toml, then betterleaks.toml, then the built-in rules", () =>
		Effect.gen(function* () {
			const both = { ".config/betterleaks.toml": RULE, "betterleaks.toml": `# root\n${RULE}` };
			yield* inProject(both, (root) =>
				Effect.gen(function* () {
					const config = yield* found(root);
					assert.deepStrictEqual(config, {
						_tag: "Toml",
						path: `${root}/.config/betterleaks.toml`,
						toml: RULE,
						extended: Option.none(),
						extendedText: "",
						hasRules: true,
						filtersPaths: false,
					});
				}),
			);
			yield* inProject({ "betterleaks.toml": RULE }, (root) =>
				Effect.gen(function* () {
					const config = yield* found(root);
					assert.strictEqual(config._tag === "Toml" ? config.path : config._tag, `${root}/betterleaks.toml`);
				}),
			);
			yield* inProject({ ".betterleaks.toml": RULE }, (root) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(yield* found(root), { _tag: "BuiltIn" });
				}),
			);
		}),
	);

	it.effect("refuses a config that is a link out of the project, and does not go on to the next name", () =>
		inProject({ "betterleaks.toml": RULE }, (root, outside) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				yield* fs.writeFileString(`${outside}/other.toml`, RULE);
				yield* fs.symlink(`${outside}/other.toml`, `${root}/.config/betterleaks.toml`);
				assert.deepStrictEqual(yield* found(root), {
					_tag: "Refused",
					path: `${root}/.config/betterleaks.toml`,
					problem: "unreadable",
				});
			}),
		),
	);
});

describe("the file a config extends", () => {
	const extending = '[extend]\npath = "base.toml"\n';
	const outcome = (config: string, base: string | undefined) =>
		inProject({ "betterleaks.toml": config, ...(base === undefined ? {} : { "base.toml": base }) }, (root) =>
			Effect.map(found(root), (read) => (read._tag === "Refused" ? read.problem : read._tag)),
		);

	it.effect("is read, so that one that would find nothing or cannot be followed is refused", () =>
		Effect.gen(function* () {
			for (const [config, base, expected] of [
				[extending, RULE, "Toml"],
				[extending, "[extend]\nuseDefault = true\n", "Toml"],
				[`${extending}${RULE}`, "title = 'x'\n", "Toml"],
				[extending, "title = 'x'\n", "no-rules"],
				[extending, "[[rules]\n", "malformed"],
				[extending, undefined, "unreadable"],
				[extending, `[extend]\npath = "more.toml"\n${RULE}`, "nested-extend"],
			] as const)
				assert.strictEqual(yield* outcome(config, base), expected, `${config} over ${base}`);
		}),
	);

	it.effect("is read where the scanner reads it, past an open buffer, and its path filter counts", () =>
		inProject({ "betterleaks.toml": extending, "base.toml": `prefilter = 'x'\n${RULE}` }, (root) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const buffer = { ...fs, readFileString: () => Effect.succeed("title = 'unsaved'\n") };
				const read = yield* findSecretsConfig(root, fs).pipe(Effect.provideService(FileSystem.FileSystem, buffer));
				assert.deepStrictEqual(read._tag === "Toml" ? [read.extendedText, read.filtersPaths] : read._tag, [
					`prefilter = 'x'\n${RULE}`,
					true,
				]);
			}),
		),
	);
});

describe("readSecretsConfig", () => {
	const read = (text: string) =>
		Effect.map(Path.Path, (path) => readSecretsConfig(path, "/repo", "/repo/.config/betterleaks.toml", text)).pipe(
			Effect.provide(Path.layer),
		);

	it.effect("makes a relative extend path absolute from the project root and keeps every other byte", () =>
		Effect.gen(function* () {
			const text = `# ours\n[extend]\npath   =  "lib/base.toml"  # shared\n\n${RULE}`;
			assert.deepStrictEqual(yield* read(text), {
				_tag: "Toml",
				path: "/repo/.config/betterleaks.toml",
				toml: text.replace("lib/base.toml", "/repo/lib/base.toml"),
				extended: Option.some("/repo/lib/base.toml"),
				extendedText: "",
				hasRules: true,
				filtersPaths: false,
			});
			const absolute = '[extend]\npath = "/etc/leaks.toml"\n';
			const kept = yield* read(absolute);
			assert.strictEqual(kept._tag === "Toml" ? kept.toml : kept._tag, absolute);
		}),
	);

	it.effect("refuses text that is no TOML, and a config that would find nothing", () =>
		Effect.gen(function* () {
			const problem = (text: string) =>
				Effect.map(read(text), (found) => (found._tag === "Refused" ? found.problem : found._tag));
			assert.strictEqual(yield* problem("[[rules]\n"), "malformed");
			for (const text of ["", "title = 'x'\n", "[extend]\nuseDefault = false\n", "rules = []\n"])
				assert.strictEqual(yield* problem(text), "no-rules", text);
			for (const text of [RULE, "[extend]\nuseDefault = true\n", '[extend]\npath = "a.toml"\n'])
				assert.strictEqual(yield* problem(text), "Toml", text);
		}),
	);
});
