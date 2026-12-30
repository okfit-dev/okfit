import { platform } from "node:os";
import { assert, describe, it } from "@effect/vitest";
import { Bundle, OkfitConfig } from "@okfit/core";
import { Effect, Option, Path } from "effect";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { collectSet } from "../../src/render/set.js";
import { betterleaksLayer } from "../../src/secrets/betterleaks.js";
import { SecretEngine } from "../../src/secrets/engine.js";
import { SECRET_MASK, maskSecrets } from "../../src/secrets/mask.js";
import { makeSecretsReader } from "../../src/secrets/reader.js";
import { runSet } from "../../src/validate/runSet.js";
import { NOW } from "../utils/engine.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { gitAnswering, setAt, writeTree } from "../utils/set.js";

// Whole bundles through the real Betterleaks SDK, where it has a build. CI's Linux has one, so there the file runs whatever
// the probe says: a scanner that stopped loading fails it and never skips it.

const loads = await Effect.runPromise(
	Effect.gen(function* () {
		return yield* (yield* SecretEngine).make({ markers: true });
	}).pipe(Effect.scoped, Effect.isSuccess, Effect.provide(betterleaksLayer)),
);

/** A token of GitHub's shape that is nobody's, put together here so no file of the repository holds one. */
const TOKEN = ["ghp", "x7Kq2mVb9RtLw4ZsYc6NdJf3HgPa8UeWi5Qo"].join("_");
/** One of the shape the custom rule below looks for. */
const CUSTOM = ["okfit", "q7w8e9r0t1y2"].join("-sdk-");
const RULE = "[[rules]]\nid = \"okfit-sdk\"\nregex = '''okfit-sdk-[a-z0-9]{12}'''\nkeywords = [\"okfit-sdk-\"]\n";
const EXTEND = "[extend]\nuseDefault = true\n\n";

const NOTE = "---\ntype: Note\ntitle: N\ndescription: D.\n---\n\n";
const TREE = {
	".git/HEAD": "ref: refs/heads/main\n",
	"okfit.toml":
		'[bundle]\npath = "okf"\nprofile = "none"\n\n[checkouts.ss]\nrepo = "o/n"\npath = "vendor/ss"\nkind = "path"\nbundles = ["aa"]\ntrusted = true\n',
	"okf/index.md": "# Index\n",
	"vendor/ss/.git/HEAD": "ref: refs/heads/main\n",
	"vendor/ss/aa/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
	"vendor/ss/aa/index.md": "# Index\n",
};

/** Every secret found in the set `files` make, as `bundle file line:column+length rule`, and what is said of each bundle. */
const scan = (files: Readonly<Record<string, string>>) =>
	withDir("okfit-sdk-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, { ...TREE, ...files });
			const set = yield* setAt(dir);
			const result = yield* runSet({ set, bundles: set.bundles, now: NOW, tier: "edit" });
			const collected = collectSet(result, yield* Path.Path);
			const said = JSON.stringify(collected);
			for (const secret of [TOKEN, CUSTOM]) assert.notInclude(said, secret, "a report never repeats a secret");
			return {
				secrets: collected.bundles.map(({ secrets }) => secrets?.reason ?? secrets?.checked),
				found: collected.diagnostics
					.filter(({ code }) => code === "secret-detected")
					.map(({ bundle, file, range, message }) => {
						const at = Option.getOrUndefined(Option.fromUndefinedOr(range));
						return `${bundle} ${file} ${at?.line}:${at?.character}+${at?.length} ${message.split(" ").at(-1)}`;
					}),
			};
		}).pipe(
			Effect.provide([GitHistory.layerTest({}), gitAnswering(undefined), betterleaksLayer]),
			Effect.provide(TestPlatform),
		),
	);

describe.skipIf(!loads && platform() !== "linux")("the real Betterleaks SDK", { timeout: 60_000 }, () => {
	it.effect(
		"finds a token at its place, in prose, code, frontmatter and under base64, and nothing in a plain bundle",
		() =>
			Effect.gen(function* () {
				assert.deepStrictEqual(yield* scan({}), { secrets: [true, true], found: [] });
				const { found } = yield* scan({
					"okf/prose.md": `${NOTE}é😀 ${TOKEN}\n`,
					"okf/code.md": `${NOTE}\`\`\`sh\nexport T=${TOKEN}\n\`\`\`\n`,
					"okf/front.md": `---\ntype: Note\ntitle: ${TOKEN}\ndescription: D.\n---\n`,
					"okf/encoded.md": `${NOTE}${Buffer.from(`token ${TOKEN} end`).toString("base64")}\n`,
				});
				assert.include(found, "okf prose.md 6:4+40 github-pat");
				assert.include(found, "okf code.md 7:9+40 github-pat");
				assert.include(found, "okf front.md 2:7+40 github-pat");
				assert.isTrue(
					found.some((line) => line.startsWith("okf encoded.md 6:") && line.endsWith("github-pat")),
					found.join("\n"),
				);
			}),
	);

	it.effect("obeys an allow marker in the project's own files and not in another repository's", () =>
		Effect.gen(function* () {
			for (const marker of ["betterleaks:allow", "gitleaks:allow"]) {
				const text = `${NOTE}${TOKEN} <!-- ${marker} -->\n`;
				const { found } = yield* scan({ "okf/a.md": text, "vendor/ss/aa/a.md": text });
				assert.deepStrictEqual(found, ["aa a.md 6:0+40 github-pat"], marker);
			}
		}),
	);

	it.effect("scans by the project's config, and by a trusted bundle's own as well", () =>
		Effect.gen(function* () {
			const files = { "okf/a.md": `${NOTE}${CUSTOM}\n`, "vendor/ss/aa/a.md": `${NOTE}${CUSTOM}\n\n${TOKEN}\n` };
			assert.deepStrictEqual((yield* scan(files)).found, ["aa a.md 8:0+40 github-pat"]);
			assert.deepStrictEqual((yield* scan({ ...files, ".config/betterleaks.toml": EXTEND + RULE })).found, [
				"aa a.md 6:0+22 okfit-sdk",
				"aa a.md 8:0+40 github-pat",
				"okf a.md 6:0+22 okfit-sdk",
			]);
			assert.deepStrictEqual((yield* scan({ ...files, "vendor/ss/aa/betterleaks.toml": RULE })).found, [
				"aa a.md 6:0+22 okfit-sdk",
				"aa a.md 8:0+40 github-pat",
			]);
		}),
	);

	it.effect("reads the file a config extends from the project, wherever the process was started", () =>
		Effect.gen(function* () {
			const { found, secrets } = yield* scan({
				"betterleaks.toml": '[extend]\npath = "rules/base.toml"\n',
				"rules/base.toml": RULE,
				"okf/a.md": `${NOTE}${CUSTOM}\n`,
			});
			assert.deepStrictEqual(secrets, [true, true]);
			assert.deepStrictEqual(found, ["okf a.md 6:0+22 okfit-sdk"]);
		}),
	);

	it.effect(
		"scans a file its built-in rules pass over by path, wherever a bundle is mounted and whatever its files are named",
		() =>
			Effect.gen(function* () {
				const text = `${NOTE}${TOKEN}\n`;
				const names = ["vendor/github.com/a.md", "env/lib/a.md", "gitleaks.toml.md"];
				const files = Object.fromEntries(names.map((name) => [`vendor/ss/aa/${name}`, text]));
				const found = names.map((name) => `aa ${name} 6:0+40 github-pat`).toSorted();
				assert.deepStrictEqual((yield* scan(files)).found.toSorted(), found);
				const extended = yield* scan({ ...files, "betterleaks.toml": EXTEND });
				assert.deepStrictEqual(extended.found.toSorted(), found);
				// a project that names paths itself is obeyed
				const own = "prefilter = '''matchesAny(attributes[\"path\"], [`^vendor/`])'''\n";
				assert.deepStrictEqual((yield* scan({ ...files, "betterleaks.toml": own + EXTEND })).found, []);
			}),
	);

	it.effect("gives places a mask covers whole, so a second scan finds nothing and the file is still a concept", () =>
		withDir("okfit-sdk-mask-", (dir) =>
			Effect.gen(function* () {
				const reader = yield* makeSecretsReader;
				const encoded = Buffer.from(`token=${TOKEN}`).toString("base64");
				const key = ["-----BEGIN RSA ", "KEY-----"].join("PRIVATE ");
				const pem = [
					key,
					...Array.from({ length: 4 }, (_, at) => `${TOKEN.slice(4)}${at}`),
					key.replace("BEGIN", "END"),
				];
				const front = (line: string) => `---\ntype: Note\ntitle: N\ndescription: D.\n${line}\n---\n\nBody.\n`;
				const cases: ReadonlyArray<readonly [text: string, hidden: string]> = [
					[`${NOTE}é😀 (${TOKEN}), and [x](https://x.test/?t=${TOKEN}).\n`, TOKEN],
					[`${NOTE}${encoded}\n`, encoded],
					[`${NOTE}${pem.join("\n")}\n`, pem[2] ?? ""],
					[front(`token: ${TOKEN}`), TOKEN],
					[front(`token: "${TOKEN}" # why`), TOKEN],
					[front(`api_key: '${TOKEN.slice(4)}'`), TOKEN.slice(4)],
					[front(`tags: [a, ${TOKEN}]`), TOKEN],
					[front(`note: |\n  ${pem.join("\n  ")}`), pem[2] ?? ""],
				];
				const bundle = { root: dir, projectRoot: dir, config: OkfitConfig.DEFAULTS };
				yield* reader.use(bundle, ({ scan: scanText }) =>
					Effect.gen(function* () {
						for (const [text, hidden] of cases) {
							const { found } = yield* scanText("a.md", text);
							const label = text.replaceAll(hidden, "…");
							assert.isAbove(found.length, 0, `control: found in ${label}`);
							const masked = maskSecrets(text, found) ?? "";
							assert.include(masked, SECRET_MASK);
							assert.notInclude(masked, hidden, label);
							assert.deepStrictEqual((yield* scanText("a.md", masked)).found, [], label);
							assert.isDefined(Bundle.parseFile("a.md", masked).concept, label);
						}
					}),
				);
			}).pipe(Effect.scoped, Effect.provide(betterleaksLayer), Effect.provide(TestPlatform)),
		),
	);

	it.effect("says a config it refuses was rejected, and does not read as clean", () =>
		Effect.gen(function* () {
			const { found, secrets } = yield* scan({
				"betterleaks.toml": `${EXTEND}[[allowlists]]\nregexes = ['''x''']\n`,
				"okf/a.md": `${NOTE}${TOKEN}\n`,
			});
			assert.deepStrictEqual(found, []);
			assert.strictEqual(secrets[0], "its config was rejected");
		}),
	);
});
