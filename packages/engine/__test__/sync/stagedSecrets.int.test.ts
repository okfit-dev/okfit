import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { Effect, Option } from "effect";
import { makeSecretsReader } from "../../src/secrets/reader.js";
import { stagedSecrets } from "../../src/sync/stagedSecrets.js";
import { git, initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { fakeScanner } from "../utils/secrets.js";
import { entryNamed, setAt, writeTree } from "../utils/set.js";

const NOTE = "---\ntype: Note\ntitle: N\ndescription: D.\n---\n\n";

/** What is found, as `file severity rule`, in a repository whose files are staged and then changed by `after`. */
const staged = (
	files: Readonly<Record<string, string>>,
	options: { readonly lint?: string; readonly after?: (dir: string) => Promise<void> } = {},
) =>
	withDir("okfit-staged-secrets-", (dir) =>
		Effect.gen(function* () {
			initRepo(dir);
			yield* writeTree(dir, {
				"okfit.toml": `[bundle]\npath = "okf"\nprofile = "none"\n\n${options.lint ?? ""}`,
				"okf/index.md": "# Index\n",
				...files,
			});
			git(dir, ["add", "-A"]);
			yield* Effect.promise(async () => options.after?.(dir));
			const set = yield* setAt(dir);
			const reader = yield* makeSecretsReader;
			const { findings, status } = yield* stagedSecrets(reader, entryNamed(set, set.own.pipe(Option.getOrThrow).name));
			return {
				found: findings.map(({ file, severity, message }) => `${file} ${severity} ${message.split(" ").at(-1)}`),
				status: Option.getOrUndefined(status)?._tag,
			};
		}).pipe(Effect.scoped, Effect.provide([Git.layer, fakeScanner().layer]), Effect.provide(TestPlatform)),
	);

describe("the secrets a commit would take in", { timeout: 60_000 }, () => {
	it.effect("are looked for in every staged Markdown file of the bundle and in no other file", () =>
		Effect.gen(function* () {
			const { found, status } = yield* staged({
				"okf/a.md": `${NOTE}PLANT\n`,
				"okf/plain.md": "PLANT\n",
				"okf/data.txt": "PLANT\n",
				"README.md": "PLANT\n",
			});
			assert.sameMembers([...found], ["a.md error built-in", "plain.md error built-in"]);
			assert.strictEqual(status, "Checked");
		}),
	);

	it.effect("are read from the index, and from the working tree, which sync may add", () =>
		Effect.gen(function* () {
			const write = (text: string) => (dir: string) => writeFile(join(dir, "okf/a.md"), text);
			const secret = `${NOTE}PLANT\n`;
			const clean = `${NOTE}fine\n`;
			assert.deepStrictEqual((yield* staged({ "okf/a.md": secret }, { after: write(clean) })).found, [
				"a.md error built-in",
			]);
			assert.deepStrictEqual((yield* staged({ "okf/a.md": clean }, { after: write(secret) })).found, [
				"a.md error built-in",
			]);
			const gone = yield* staged({ "okf/a.md": secret }, { after: (dir) => rm(join(dir, "okf/a.md")) });
			assert.deepStrictEqual(gone.found, ["a.md error built-in"]);
		}),
	);

	it.effect("are not looked for in a file the commit deletes, and are in one it renames and rewrites", () =>
		Effect.gen(function* () {
			const commit = (dir: string) => git(dir, ["commit", "-q", "-m", "first"]);
			const removed = yield* staged(
				{ "okf/a.md": `${NOTE}PLANT\n`, "okf/b.md": `${NOTE}fine\n` },
				{
					after: async (dir) => {
						commit(dir);
						git(dir, ["rm", "-q", "okf/a.md"]);
						await writeFile(join(dir, "okf/c.md"), `${NOTE}PLANT and nothing like the file it was before\n`);
						git(dir, ["add", "-A"]);
					},
				},
			);
			assert.deepStrictEqual(removed.found, ["c.md error built-in"]);
			const only = yield* staged(
				{ "okf/a.md": `${NOTE}PLANT\n` },
				{
					after: async (dir) => {
						commit(dir);
						git(dir, ["rm", "-q", "okf/a.md"]);
					},
				},
			);
			assert.deepStrictEqual(only.found, []);
		}),
	);

	it.effect("are reported once when an unstaged edit moves them, and a second one of the working tree as well", () =>
		Effect.gen(function* () {
			const after = (text: string) => (dir: string) => writeFile(join(dir, "okf/a.md"), text);
			const files = { "okf/a.md": `${NOTE}PLANT\n` };
			assert.lengthOf((yield* staged(files, { after: after(`${NOTE}above\n\nPLANT\n`) })).found, 1);
			assert.lengthOf((yield* staged(files, { after: after(`${NOTE}PLANT\n\nPLANT\n`) })).found, 2);
		}),
	);

	it.effect("are looked for only in files a bundle holds, whatever form the disk gives a name", () =>
		Effect.gen(function* () {
			const secret = `${NOTE}PLANT\n`;
			const names = ["okf/.hidden/x.md", "okf/node_modules/q.md", "okf/cafe\u0301/n.md"];
			const { found } = yield* staged(Object.fromEntries(names.map((name) => [name, secret])));
			assert.deepStrictEqual(
				found.map((line) => line.normalize("NFC")),
				["caf\u00e9/n.md error built-in"],
			);
		}),
	);

	it.effect("have the level the config gives the file, and none where it is off", () =>
		Effect.gen(function* () {
			const files = { "okf/a.md": `${NOTE}PLANT\n`, "okf/b.md": `${NOTE}PLANT\n` };
			const lint = (level: string) => `[lint]\nsecret_detected = "${level}"\n`;
			assert.deepStrictEqual((yield* staged(files, { lint: lint("warn") })).found, [
				"a.md warning built-in",
				"b.md warning built-in",
			]);
			assert.deepStrictEqual(yield* staged(files, { lint: lint("off") }), { found: [], status: undefined });
			const some = `[overrides.b]\nfiles = ["okf/b.md"]\nlint = { secret_detected = "off" }\n`;
			assert.deepStrictEqual((yield* staged(files, { lint: some })).found, ["a.md error built-in"]);
		}),
	);

	it.effect("say when the scan did not finish and when there is nothing staged", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual((yield* staged({ "okf/a.md": `${NOTE}too-much\n` })).found.length, 1);
			const unstage = async (dir: string) => git(dir, ["rm", "-r", "-q", "--cached", "."]);
			assert.deepStrictEqual(yield* staged({ "okf/a.md": `${NOTE}PLANT\n` }, { after: unstage }), {
				found: [],
				status: undefined,
			});
		}),
	);
});
