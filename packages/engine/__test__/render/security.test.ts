import { execFileSync } from "node:child_process";
import { rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git, GitCommandError } from "@effected/git";

import { Effect, Layer, Option, Schema } from "effect";
import { HostRestriction } from "../../src/config/hostRestriction.js";
import type { SecurityStatus as Status } from "../../src/render/security.js";
import { PluginHooks, SecurityStatus, pluginHooksOf, securityStatus } from "../../src/render/security.js";
import { openSecrets } from "../../src/secrets/describe.js";
import { SecretEngine, SecretEngineError } from "../../src/secrets/engine.js";
import { recordingPlatform } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { pluginProject, uniqueKey } from "../utils/plugins.js";
import { fakeScanner, ruleOf } from "../utils/secrets.js";
import { resolvedSetAt, touching, writeTree } from "../utils/set.js";

// One object says what okfit checks in a project and what it does not. It is read at every session start, so it loads no
// bundle, scans nothing and opens nothing of a bundle the project does not trust.

const NOTE = "---\ntype: Note\ntitle: N\ndescription: D.\n---\n\nPLANT\n";
const checkout = (name: string, trusted: boolean) =>
	`\n[checkouts.${name}]\nrepo = "o/${name}"\npath = "vendor/${name}"\nkind = "path"\nbundles = ["${name}-kb"]\n${trusted ? 'trusted = true\naccess = "read-write"\n' : 'access = "read"\n'}`;
const mounted = (name: string) => ({
	[`vendor/${name}/.git/HEAD`]: "ref: refs/heads/main\n",
	[`vendor/${name}/${name}-kb/okfit.toml`]: '[bundle]\npath = "."\nprofile = "none"\n',
	[`vendor/${name}/${name}-kb/index.md`]: "# Index\n",
	[`vendor/${name}/${name}-kb/a.md`]: NOTE,
});
const OKFIT = '[bundle]\npath = "okf"\nprofile = "none"\n';
/** The project's own bundle, one in a trusted checkout and one in a checkout that is not. */
const TREE = {
	".git/HEAD": "ref: refs/heads/main\n",
	"okfit.toml": `${OKFIT}${checkout("good", true)}${checkout("bad", false)}`,
	"okf/index.md": "# Index\n",
	"okf/a.md": NOTE,
	...mounted("good"),
	...mounted("bad"),
};

interface Case {
	readonly files?: Readonly<Record<string, string>>;
	/** Why the host holds code. */
	readonly held?: string;
	readonly engine?: Layer.Layer<never>;
	readonly git?: Layer.Layer<Git>;
	readonly hooks?: boolean;
	/** Changes the tree by hand before it is resolved. */
	readonly change?: (dir: string) => void;
}

/** The status of the project a case describes, what was touched on disk to make it, and the scanners it made. */
const statusOf = (input: Case = {}) =>
	withDir("okfit-security-", (dir) => {
		const fake = fakeScanner();
		const calls: Array<string> = [];
		return Effect.gen(function* () {
			yield* writeTree(dir, { ...TREE, ...input.files });
			input.change?.(dir);
			const { resolved, set } = yield* resolvedSetAt(dir).pipe(
				Effect.provideService(HostRestriction, { reason: () => input.held }),
			);
			const status = yield* Effect.flatMap(openSecrets, (secrets) => securityStatus({ set, resolved, secrets })).pipe(
				Effect.scoped,
				Effect.provideService(PluginHooks, input.hooks ?? true),
				Effect.provide([
					recordingPlatform(calls),
					input.engine ?? fake.layer,
					input.git ?? Git.layerTest({ lsFiles: () => Effect.succeed([]) }),
				]),
			);
			return {
				status,
				made: fake.made,
				scanned: fake.scanned,
				left: fake.open.count,
				touched: (rel: string) => touching(calls, `${dir}/${rel}`),
			};
		}).pipe(Effect.provide(TestPlatform));
	});

const bundle = (status: Status, name: string) => status.bundles.find((row) => row.name === name);
const configOf = (status: Status, name = "good-kb") => bundle(status, name)?.own_secrets_config;
const GOOD = "vendor/good/good-kb/betterleaks.toml";
const BAD = "vendor/bad/bad-kb/betterleaks.toml";

describe("the security status", { timeout: 60_000 }, () => {
	it.effect("carries every key for a set with a trusted and an untrusted checkout", () =>
		Effect.gen(function* () {
			const { status } = yield* statusOf({
				files: { [GOOD]: ruleOf("mine", "WORD"), [BAD]: ruleOf("theirs", "WORD") },
			});
			assert.deepStrictEqual<unknown>(status, {
				schema: 1,
				secrets: { state: "running", reason: null, config: null },
				plugins: { declared: 0, loaded: 0, off: null },
				hooks: { turned_off_by_okfit_hooks: false },
				local_config: { exists: false, tracked: null },
				bundles: [
					{
						name: "okf",
						state: "present",
						access: "read-write",
						trust: "own",
						secrets: { state: "checked", reason: null },
						own_secrets_config: "project",
						unfiltered_text: ["concepts", "index", "vocabulary", "messages"],
					},
					{
						name: "good-kb",
						state: "present",
						access: "read-write",
						trust: "trusted",
						secrets: { state: "checked", reason: null },
						own_secrets_config: "runs",
						unfiltered_text: ["concepts", "index", "vocabulary", "messages"],
					},
					{
						name: "bad-kb",
						state: "present",
						access: "read",
						trust: "untrusted",
						secrets: { state: "checked", reason: null },
						own_secrets_config: "not-opened",
						unfiltered_text: ["concepts", "index", "vocabulary", "messages"],
					},
				],
			});
			assert.deepStrictEqual(yield* Schema.encodeEffect(SecurityStatus)(status), status);
		}),
	);

	it.effect("scans nothing, loads no bundle, opens nothing of an untrusted one, and closes what it made", () =>
		Effect.gen(function* () {
			const { scanned, left, made, touched } = yield* statusOf({
				files: { [GOOD]: ruleOf("mine", "WORD"), [BAD]: ruleOf("theirs", "WORD") },
			});
			assert.deepStrictEqual(scanned, []);
			assert.strictEqual(left, 0);
			// The built-in rules with and without the allow markers, and the trusted checkout's own.
			assert.lengthOf(made, 3);
			assert.deepStrictEqual(touched("vendor/bad"), []);
			for (const file of ["okf/a.md", "okf/index.md", "vendor/good/good-kb/a.md"])
				assert.deepStrictEqual(touched(file), []);
		}),
	);

	it.effect("says why nothing is checked, and which config would be used", () =>
		Effect.gen(function* () {
			const none = SecretEngine.of({ make: () => Effect.fail(new SecretEngineError({ reason: "platform" })) });
			const { status } = yield* statusOf({
				engine: Layer.succeed(SecretEngine, none),
				files: { [GOOD]: ruleOf("mine", "WORD"), "betterleaks.toml": ruleOf("ours", "WORD") },
			});
			assert.deepStrictEqual(status.secrets, {
				state: "unavailable",
				reason: "Betterleaks has no build for this platform",
				config: "betterleaks.toml",
			});
			assert.strictEqual(configOf(status), "not-run");
		}),
	);

	it.effect("names a project config that is used, and one that is refused, and repeats nothing either says", () =>
		Effect.gen(function* () {
			const used = (yield* statusOf({ files: { ".config/betterleaks.toml": ruleOf("ours", "SECRETWORD") } })).status;
			assert.deepStrictEqual(used.secrets, { state: "running", reason: null, config: ".config/betterleaks.toml" });
			const refused = (yield* statusOf({ files: { "betterleaks.toml": ruleOf("refused", "SECRETWORD") } })).status;
			assert.deepStrictEqual(refused.secrets, {
				state: "unavailable",
				reason: "its config was rejected",
				config: "betterleaks.toml",
			});
			assert.notInclude(JSON.stringify([used, refused]), "SECRETWORD");
		}),
	);

	it.effect("says off when every config turns the check off, and makes no scanner", () =>
		Effect.gen(function* () {
			const off = `${OKFIT}\n[lint]\nsecret_detected = "off"\n`;
			const { status, made } = yield* statusOf({ files: { "okfit.toml": off } });
			assert.deepStrictEqual(status.secrets, { state: "off", reason: null, config: null });
			assert.lengthOf(made, 0);
		}),
	);

	it.effect("says what became of the trusted bundle's own config", () =>
		Effect.gen(function* () {
			assert.strictEqual(configOf((yield* statusOf()).status), "none");
			for (const text of ["= nothing", 'title = "none"\n', ruleOf("refused", "X")])
				assert.strictEqual(configOf((yield* statusOf({ files: { [GOOD]: text } })).status), "refused", text);
			const changes: ReadonlyArray<(dir: string) => void> = [
				(dir) => symlinkSync(join(dir, "vendor/bad/bad-kb/okfit.toml"), join(dir, GOOD)),
				(dir) => execFileSync("mkfifo", [join(dir, GOOD)]),
				(dir) => execFileSync("mkdir", [join(dir, GOOD)]),
			];
			for (const change of changes) assert.strictEqual(configOf((yield* statusOf({ change })).status), "refused");
		}),
	);

	it.effect("reads nothing for a bundle that is not mounted, and gives none of its text", () =>
		Effect.gen(function* () {
			const { status, touched } = yield* statusOf({
				files: { [GOOD]: ruleOf("mine", "WORD") },
				change: (dir) => rmSync(join(dir, "vendor/good"), { recursive: true }),
			});
			const row = bundle(status, "good-kb");
			assert.strictEqual(row?.state, "not-mounted");
			assert.strictEqual(row?.trust, "trusted");
			assert.strictEqual(row?.own_secrets_config, "not-opened");
			assert.deepStrictEqual(row?.unfiltered_text, []);
			assert.deepStrictEqual(touched("vendor/good"), []);
		}),
	);

	it.effect("says how many plugins the project declares and how many run, or why they are off", () =>
		Effect.gen(function* () {
			const plugins = (input: Case = {}) => Effect.map(statusOf(input), ({ status }) => status.plugins);
			const files = pluginProject(uniqueKey());
			assert.deepStrictEqual(yield* plugins({ files }), { declared: 1, loaded: 1, off: null });
			assert.deepStrictEqual(yield* plugins({ files, held: "the window is restricted" }), {
				declared: 1,
				loaded: 0,
				off: "the window is restricted, which holds all plugins (trust the workspace to run them)",
			});
			assert.deepStrictEqual(yield* plugins({ files: pluginProject(uniqueKey(), "load_plugins = false\n") }), {
				declared: 1,
				loaded: 0,
				off: "load_plugins is false in okfit.toml",
			});
			const broken = { ...files, "tools/recipes.js": "export default {};\n" };
			assert.deepStrictEqual(yield* plugins({ files: broken }), { declared: 1, loaded: 0, off: null });
		}),
	);

	it.effect("says whether there is a local config file and whether git tracks it", () =>
		Effect.gen(function* () {
			const files = { "okfit.local.toml": '[actors]\nagent = "agent:SECRETWORD"\n' };
			const listed = Git.layerTest({ lsFiles: () => Effect.succeed([{ path: "okfit.local.toml" }] as never) });
			const failing = Git.layerTest({
				lsFiles: () => Effect.fail(new GitCommandError({ args: ["ls-files"], cwd: "/x", stderr: "", kind: "failed" })),
			});
			const untracked = (yield* statusOf({ files })).status;
			assert.deepStrictEqual(untracked.local_config, { exists: true, tracked: false });
			assert.notInclude(JSON.stringify(untracked), "SECRETWORD");
			assert.deepStrictEqual((yield* statusOf({ files, git: listed })).status.local_config, {
				exists: true,
				tracked: true,
			});
			assert.deepStrictEqual((yield* statusOf({ files, git: failing })).status.local_config, {
				exists: true,
				tracked: null,
			});
		}),
	);

	it.effect("says whether OKFIT_HOOKS turns the plugin's hooks off, as the hooks read it", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual((yield* statusOf({ hooks: false })).status.hooks, { turned_off_by_okfit_hooks: true });
			assert.deepStrictEqual(["off", undefined, "", "OFF", "0"].map(pluginHooksOf), [false, true, true, true, true]);
		}),
	);

	it.effect("cleans a bundle's name, and fails closed for a mounted bundle whose standing is not known", () =>
		withDir("okfit-security-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, TREE);
				const { resolved, set } = yield* resolvedSetAt(dir);
				const bundles = set.bundles.map(({ secretsPolicy: _policy, ...entry }) => ({
					...entry,
					name: `${entry.name}\u202e\n`,
				}));
				const status = yield* Effect.flatMap(openSecrets, (secrets) =>
					securityStatus({ set: { ...set, bundles }, resolved, secrets }),
				).pipe(Effect.scoped, Effect.provide([fakeScanner().layer, Git.layerTest({})]));
				assert.deepStrictEqual(
					status.bundles.map(({ name, trust }) => [name, trust]),
					[
						["okf", "own"],
						["good-kb", "untrusted"],
						["bad-kb", "untrusted"],
					],
				);
				assert.isTrue(Option.isSome(set.own));
			}).pipe(Effect.provide(TestPlatform)),
		),
	);
});
