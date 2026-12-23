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

describe("findSecretsConfig", () => {
	it.effect("takes .config/betterleaks.toml, then betterleaks.toml, then the built-in rules", () =>
		Effect.gen(function* () {
			const both = { ".config/betterleaks.toml": RULE, "betterleaks.toml": `# root\n${RULE}` };
			yield* inProject(both, (root) =>
				Effect.gen(function* () {
					const found = yield* findSecretsConfig(root);
					assert.deepStrictEqual(found, {
						_tag: "Toml",
						path: `${root}/.config/betterleaks.toml`,
						toml: RULE,
						extended: Option.none(),
					});
				}),
			);
			yield* inProject({ "betterleaks.toml": RULE }, (root) =>
				Effect.gen(function* () {
					const found = yield* findSecretsConfig(root);
					assert.strictEqual(found._tag === "Toml" ? found.path : found._tag, `${root}/betterleaks.toml`);
				}),
			);
			yield* inProject({ ".betterleaks.toml": RULE }, (root) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(yield* findSecretsConfig(root), { _tag: "BuiltIn" });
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
				assert.deepStrictEqual(yield* findSecretsConfig(root), {
					_tag: "Refused",
					path: `${root}/.config/betterleaks.toml`,
					problem: "unreadable",
				});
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
