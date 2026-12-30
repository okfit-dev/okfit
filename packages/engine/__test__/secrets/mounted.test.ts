import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { runSet } from "../../src/validate/runSet.js";
import { NOW } from "../utils/engine.js";
import { recordingPlatform } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { fakeScanner, ruleOf } from "../utils/secrets.js";
import { entryNamed, gitAnswering, setAt, touching, writeTree } from "../utils/set.js";

// What the project that mounts a bundle is told of the secrets in it, over the real set resolver and a fake scanner.

const NOTE = "---\ntype: Note\ntitle: N\ndescription: D.\n---\n\n";
const REPOSITORY = { ".git/HEAD": "ref: refs/heads/main\n" };

interface Case {
	/** The project's config, after the declaration of the checkout. */
	readonly project?: string;
	readonly trusted?: boolean;
	/** Files of the mounted bundle, and of the project. */
	readonly bundle?: Readonly<Record<string, string>>;
	readonly files?: Readonly<Record<string, string>>;
}

const tree = ({ project = "", trusted = false, bundle = {}, files = {} }: Case): Readonly<Record<string, string>> => ({
	...REPOSITORY,
	"okfit.toml": `[bundle]\npath = "okf"\nprofile = "none"\n\n[checkouts.ss]\nrepo = "o/n"\npath = "vendor/ss"\nkind = "path"\nbundles = ["aa"]\n${trusted ? "trusted = true\n" : ""}\n${project}`,
	"okf/index.md": "# Index\n",
	"vendor/ss/.git/HEAD": "ref: refs/heads/main\n",
	"vendor/ss/aa/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
	"vendor/ss/aa/index.md": "# Index\n",
	"vendor/ss/aa/a.md": `${NOTE}PLANT\n`,
	...Object.fromEntries(Object.entries(bundle).map(([name, text]) => [`vendor/ss/aa/${name}`, text])),
	...files,
});

/** The secrets reported in the bundle `name`, as `file severity rule`, the options of each scanner and the paths scanned. */
const secretsIn = (seed: Readonly<Record<string, string>>, name = "aa") =>
	withDir("okfit-mounted-secrets-", (dir) => {
		const fake = fakeScanner();
		const calls: Array<string> = [];
		return Effect.gen(function* () {
			yield* writeTree(dir, seed);
			const set = yield* setAt(dir);
			const result = yield* runSet({ set, bundles: [entryNamed(set, name)], now: NOW, tier: "edit" }).pipe(
				Effect.provide([recordingPlatform(calls), GitHistory.layerTest({}), gitAnswering(undefined), fake.layer]),
			);
			const report = Option.getOrThrow(result.runs[0]?.result ?? Option.none());
			return {
				found: report.report.lint
					.filter(({ code }) => code === "secret-detected")
					.map(({ file, severity, message }) => `${file} ${severity} ${message.split(" ").at(-1)}`),
				made: fake.made.map(({ toml, markers }) => ({ toml, markers })),
				scanned: fake.scanned,
				/** The calls on a file beyond the `lstat` the walk of the bundle makes of every entry. */
				opened: (rel: string) => touching(calls, `${dir}/${rel}`).filter((call) => !call.startsWith("lstat ")),
			};
		}).pipe(Effect.provide(TestPlatform));
	});

describe("secrets in a mounted bundle", { timeout: 60_000 }, () => {
	it.effect("are found by the project's rules whatever the bundle's config, marker or level says", () =>
		Effect.gen(function* () {
			for (const bundle of [
				{ "okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n\n[lint]\nsecret_detected = "off"\n' },
				{ "betterleaks.toml": ruleOf("nothing", "NOTHING") },
				{ "a.md": `${NOTE}PLANT <!-- fake:allow -->\n` },
				{ "a.md": `${NOTE}<!-- okfit-disable-file -->\n\nPLANT\n` },
			])
				for (const trusted of [false, true])
					assert.deepStrictEqual(
						(yield* secretsIn(tree({ bundle, trusted }))).found,
						["a.md error built-in"],
						`${JSON.stringify(bundle)} ${trusted}`,
					);
		}),
	);

	it.effect(
		"are found in a file the built-in rules pass over by its path, unless the project's config names paths itself",
		() =>
			Effect.gen(function* () {
				const bundle = { "a.md": `${NOTE}none\n`, "env/lib/b.md": `${NOTE}PLANT\n` };
				const found = ["env/lib/b.md error built-in"];
				const extend = "[extend]\nuseDefault = true\n";
				for (const files of [{}, { "betterleaks.toml": extend }])
					assert.deepStrictEqual((yield* secretsIn(tree({ bundle, files }))).found, found);
				const own = { "betterleaks.toml": `prefilter = 'vendor/ss'\n${extend}` };
				assert.deepStrictEqual((yield* secretsIn(tree({ bundle, files: own }))).found, []);
			}),
	);

	it.effect("are found past a marker when the project's own bundle is another repository's", () =>
		Effect.gen(function* () {
			const seed = (trusted: boolean, holds: string) => ({
				...tree({ trusted, bundle: { "a.md": `${NOTE}PLANT <!-- fake:allow -->\n` } }),
				"okfit.toml": `[bundle]\npath = "vendor/ss/aa"\nname = "mine"\nprofile = "none"\n${holds}`,
			});
			const declared = (trusted: boolean) =>
				`\n[checkouts.ss]\nrepo = "o/n"\npath = "vendor/ss"\nkind = "path"\n${trusted ? "trusted = true\n" : ""}`;
			for (const [trusted, holds] of [
				[false, declared(false)],
				[true, declared(true)],
				[false, ""],
			] as const) {
				const { found, made } = yield* secretsIn(seed(trusted, holds), "mine");
				assert.deepStrictEqual(found, ["a.md error built-in"], holds);
				assert.lengthOf(made, 1);
			}
		}),
	);

	it.effect("are found by a trusted bundle's own rules too, one finding for one place", () =>
		Effect.gen(function* () {
			const bundle = {
				"betterleaks.toml": `${ruleOf("theirs", "OTHER")}${ruleOf("same", "PLANT")}`,
				"a.md": `${NOTE}PLANT\n\nOTHER\n`,
			};
			const { found, made, scanned } = yield* secretsIn(tree({ bundle, trusted: true }));
			assert.deepStrictEqual(found, ["a.md error built-in", "a.md error theirs"]);
			assert.deepStrictEqual(made, [
				{ toml: undefined, markers: false },
				{ toml: bundle["betterleaks.toml"], markers: true },
			]);
			// each config's filters see paths from the directory it was written for
			assert.includeMembers([...scanned], ["vendor/ss/aa/a.md", "a.md"]);
		}),
	);

	it.effect("leave an untrusted bundle's own Betterleaks config unopened", () =>
		Effect.gen(function* () {
			const bundle = {
				"betterleaks.toml": ruleOf("theirs", "OTHER"),
				".config/betterleaks.toml": ruleOf("theirs", "OTHER"),
				"a.md": `${NOTE}OTHER\n`,
			};
			const untrusted = yield* secretsIn(tree({ bundle }));
			assert.deepStrictEqual(untrusted.found, []);
			assert.lengthOf(untrusted.made, 1);
			for (const rel of ["betterleaks.toml", ".config/betterleaks.toml"])
				assert.deepStrictEqual(untrusted.opened(`vendor/ss/aa/${rel}`), [], rel);
			// control: the project's own is looked for, and a trusted bundle's is opened
			assert.isNotEmpty(untrusted.opened("betterleaks.toml"));
			const trusted = yield* secretsIn(tree({ bundle, trusted: true }));
			assert.isNotEmpty(trusted.opened("vendor/ss/aa/.config/betterleaks.toml"));
			assert.deepStrictEqual(trusted.found, ["a.md error theirs"]);
		}),
	);

	it.effect("are reported at the project's level, which a trusted bundle can raise and not lower", () =>
		Effect.gen(function* () {
			const level = (name: string) => `\n[lint]\nsecret_detected = "${name}"\n`;
			const own = (name: string) => ({
				"okfit.toml": `[bundle]\npath = "."\nprofile = "none"\n${level(name)}`,
				"betterleaks.toml": ruleOf("nothing", "NOTHING"),
			});
			const at = (project: string, bundle: string, trusted: boolean) =>
				Effect.map(secretsIn(tree({ project: level(project), bundle: own(bundle), trusted })), ({ found }) => found);
			assert.deepStrictEqual(yield* at("warn", "error", false), ["a.md warning built-in"]);
			assert.deepStrictEqual(yield* at("warn", "error", true), ["a.md error built-in"]);
			assert.deepStrictEqual(yield* at("warn", "off", true), ["a.md warning built-in"]);
			assert.deepStrictEqual(yield* at("off", "error", false), []);
			// the project's override names the bundle's files by their path in the project
			const project =
				'\n[overrides.vendored]\nfiles = ["vendor/**"]\n\n[overrides.vendored.lint]\nsecret_detected = "warn"\n';
			assert.deepStrictEqual((yield* secretsIn(tree({ project }))).found, ["a.md warning built-in"]);
		}),
	);

	it.effect("in a second bundle of the project's own repository follow that bundle's config and markers", () =>
		Effect.gen(function* () {
			const seed = (over: Readonly<Record<string, string>>) => ({
				...REPOSITORY,
				"okfit.toml": '[bundle]\npath = "okf"\nprofile = "none"\n\n[bundles.second]\npath = "second"\n',
				"betterleaks.toml": ruleOf("ours", "PLANT"),
				"okf/index.md": "# Index\n",
				"second/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
				"second/a.md": `${NOTE}PLANT\n`,
				...over,
			});
			assert.deepStrictEqual((yield* secretsIn(seed({}), "second")).found, ["a.md error ours"]);
			const marked = seed({ "second/a.md": `${NOTE}PLANT <!-- fake:allow -->\n` });
			assert.deepStrictEqual((yield* secretsIn(marked, "second")).found, []);
			// a repository of its own that no checkout declares is another author's, so its marker is not obeyed
			const nested = { ...marked, "second/.git/HEAD": "ref: refs/heads/main\n" };
			assert.deepStrictEqual((yield* secretsIn(nested, "second")).found, ["a.md error ours"]);
		}),
	);
});
