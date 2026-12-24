import { rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { GitHistory } from "@okfit/profiles";
import { Effect, Layer, Path } from "effect";
import type { SecurityStatus } from "../../src/render/security.js";
import { securityStatus } from "../../src/render/security.js";
import { collectSet } from "../../src/render/set.js";
import { openSecrets } from "../../src/secrets/describe.js";
import { SecretEngine, SecretEngineError } from "../../src/secrets/engine.js";
import { runSet } from "../../src/validate/runSet.js";
import { NOW } from "../utils/engine.js";
import { recordingPlatform } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import { resolveUnder } from "../utils/grantRun.js";
import { grantAllValue } from "../utils/grants.js";
import { TestPlatform } from "../utils/platform.js";
import { fakeScanner, ruleOf } from "../utils/secrets.js";
import { gitAnswering, touching, writeTree } from "../utils/set.js";

// What the status says of each bundle is what a run over the same set reports, whatever its own config says of the check.

const NOTE = "---\ntype: Note\ntitle: N\ndescription: D.\n---\n\nPLANT WORD\n";
const OWN = '[bundle]\npath = "okf"\nprofile = "none"\n';
const SELF = '[bundle]\npath = "."\nprofile = "none"\n';
const OFF = '\n[lint]\nsecret_detected = "off"\n';
const checkout = (name: string, trusted: boolean) =>
	`\n[checkouts.${name}]\nrepo = "o/${name}"\npath = "vendor/${name}"\nkind = "path"\nbundles = ["${name}-kb"]\n${trusted ? "trusted = true\n" : ""}`;
const SET = `${OWN}${checkout("good", true)}${checkout("bad", false)}\n[bundles.two]\npath = "docs/two"\n`;
const TREE = {
	".git/HEAD": "ref: refs/heads/main\n",
	"okfit.toml": SET,
	"okf/index.md": "# Index\n",
	"okf/a.md": NOTE,
	"docs/two/okfit.toml": SELF,
	"docs/two/index.md": "# Index\n",
	"docs/two/a.md": NOTE,
	...Object.fromEntries(
		["good", "bad"].flatMap((name) => [
			[`vendor/${name}/.git/HEAD`, "ref: refs/heads/main\n"],
			[`vendor/${name}/${name}-kb/okfit.toml`, SELF],
			[`vendor/${name}/${name}-kb/index.md`, "# Index\n"],
			[`vendor/${name}/${name}-kb/a.md`, NOTE],
		]),
	),
};
const GOOD = "vendor/good/good-kb";
/** Replaced by a directory beside the project. */
const OUTSIDE = "OUTSIDE";

interface Case {
	readonly files?: Readonly<Record<string, string>>;
	readonly change?: (dir: string) => void;
	readonly engine?: Layer.Layer<never>;
	/** Puts a checkout beside the project. */
	readonly outside?: true;
	/** What the status says of the set, and of each bundle whose check does not run or whose own config matters. */
	readonly set: SecurityStatus["secrets"]["state"];
	readonly not?: Readonly<Record<string, string>>;
	readonly configs?: Readonly<Record<string, string>>;
}

const MALFORMED = "its config is not valid TOML";
const PLATFORM = "Betterleaks has no build for this platform";
const own = (text: string) => ({ [`${GOOD}/betterleaks.toml`]: text });
const two = (text: string) => ({ "docs/two/betterleaks.toml": text });

const CASES: Readonly<Record<string, Case>> = {
	"nothing special": { set: "running", configs: { two: "none", "good-kb": "none" } },
	"a second bundle of the project with a config of its own": {
		files: two(ruleOf("mine", "WORD")),
		set: "running",
		configs: { two: "runs" },
	},
	"a second bundle of the project with a broken config": {
		files: two("= x"),
		set: "partial",
		not: { two: MALFORMED },
		configs: { two: "refused" },
	},
	"a second bundle of the project that turns the check off": {
		files: { ...two(ruleOf("mine", "WORD")), "docs/two/okfit.toml": `${SELF}${OFF}` },
		set: "partial",
		not: { two: "off" },
		configs: { two: "not-run" },
	},
	"a trusted checkout with its own config": { files: own(ruleOf("mine", "WORD")), set: "running" },
	"a trusted checkout with a broken config": {
		files: own("= x"),
		set: "partial",
		not: { "good-kb": MALFORMED },
		configs: { "good-kb": "refused" },
	},
	"a trusted checkout with a config that leads nowhere": {
		change: (dir) => symlinkSync("/nope/zz", join(dir, GOOD, "betterleaks.toml")),
		set: "partial",
		not: { "good-kb": "its config could not be read" },
		configs: { "good-kb": "refused" },
	},
	"an untrusted checkout with a broken config, which is not opened": {
		files: { "vendor/bad/bad-kb/betterleaks.toml": "= x" },
		set: "running",
		configs: { "bad-kb": "not-opened" },
	},
	"the project turns the check off, and the others keep theirs": {
		files: { "okfit.toml": `${SET}${OFF}` },
		set: "partial",
		not: { okf: "off", "bad-kb": "off" },
	},
	"the project turns the check off but in files no bundle outside it holds": {
		files: {
			"okfit.toml": `${OWN}\n[checkouts.far]\nrepo = "o/far"\npath = "${OUTSIDE}"\nkind = "path"\nbundles = ["far-kb"]\n${OFF}\n[overrides.some]\nfiles = ["okf/**"]\n[overrides.some.lint]\nsecret_detected = "error"\n`,
		},
		outside: true,
		set: "partial",
		not: { "far-kb": "off" },
	},
	"every bundle turns the check off": {
		files: {
			"okfit.toml": `${SET}${OFF}`,
			"docs/two/okfit.toml": `${SELF}${OFF}`,
			[`${GOOD}/okfit.toml`]: `${SELF}${OFF}`,
		},
		set: "off",
		not: { okf: "off", two: "off", "good-kb": "off", "bad-kb": "off" },
	},
	"the project's own config is broken, and the trusted one's works": {
		files: { ...own(ruleOf("mine", "WORD")), "betterleaks.toml": "= x" },
		set: "unavailable",
		not: { okf: MALFORMED, two: MALFORMED, "good-kb": MALFORMED, "bad-kb": MALFORMED },
		configs: { "good-kb": "runs" },
	},
	"no scanner for this platform": {
		files: own(ruleOf("mine", "WORD")),
		engine: Layer.succeed(SecretEngine, {
			make: () => Effect.fail(new SecretEngineError({ reason: "platform" })),
		}),
		set: "unavailable",
		not: { okf: PLATFORM, two: PLATFORM, "good-kb": PLATFORM, "bad-kb": PLATFORM },
		configs: { "good-kb": "not-run" },
	},
	"no bundle of its own, and a trusted one with a broken config": {
		files: { "okfit.toml": checkout("good", true), ...own("= x") },
		set: "unavailable",
		not: { "good-kb": MALFORMED },
	},
	"the project's own bundle lies in a checkout it does not trust": {
		files: {
			"okfit.toml": `[bundle]\nname = "ownb"\npath = "${GOOD}"\nprofile = "none"\n${checkout("good", false).replace(/bundles = .*\n/u, "")}`,
		},
		set: "running",
		configs: { ownb: "project" },
	},
};

describe("the security status beside a run", { timeout: 60_000 }, () => {
	for (const [name, input] of Object.entries(CASES))
		it.effect(name, () =>
			withDir("okfit-security-run-", (base) =>
				Effect.gen(function* () {
					const dir = join(base, "project");
					const far = join(base, "far");
					const files = { ...TREE, ...input.files };
					yield* writeTree(dir, { ...files, "okfit.toml": files["okfit.toml"].replace(OUTSIDE, far) });
					if (input.outside === true)
						yield* writeTree(far, {
							".git/HEAD": "ref: refs/heads/main\n",
							"far-kb/okfit.toml": SELF,
							"far-kb/index.md": "# Index\n",
							"far-kb/a.md": NOTE,
						});
					input.change?.(dir);
					const { resolved, set } = yield* resolveUnder(dir, { grants: grantAllValue });
					const calls: Array<string> = [];
					const asked = fakeScanner();
					const status = yield* Effect.flatMap(openSecrets, (secrets) =>
						securityStatus({ set, resolved, secrets }),
					).pipe(
						Effect.scoped,
						Effect.provide([recordingPlatform(calls), gitAnswering(undefined), input.engine ?? asked.layer]),
					);
					const ran = fakeScanner();
					const result = yield* runSet({ set, bundles: set.bundles, now: NOW, tier: "edit" }).pipe(
						Effect.provide([GitHistory.layerTest({}), gitAnswering(undefined), input.engine ?? ran.layer]),
					);
					const reported = collectSet(result, yield* Path.Path).bundles.map(({ name: bundle, secrets }) => [
						bundle,
						secrets === undefined ? "off" : secrets.checked ? "checked" : "not-checked",
						secrets?.reason ?? null,
					]);
					assert.deepStrictEqual(
						status.bundles.map(({ name: bundle, secrets }) => [bundle, secrets.state, secrets.reason]),
						reported,
					);
					const nots = Object.fromEntries(
						status.bundles.flatMap(({ name: bundle, secrets }) =>
							secrets.state === "checked" ? [] : [[bundle, secrets.reason ?? secrets.state]],
						),
					);
					assert.deepStrictEqual(nots, input.not ?? {});
					assert.strictEqual(status.secrets.state, input.set);
					for (const [bundle, says] of Object.entries(input.configs ?? {}))
						assert.strictEqual(status.bundles.find((row) => row.name === bundle)?.own_secrets_config, says, bundle);
					// The same scanners, whatever their order: neither makes one the other does not.
					const paths = (fake: typeof ran) =>
						[...new Set(fake.made.map(({ path, markers }) => `${path ?? ""} ${markers}`))].toSorted();
					assert.deepStrictEqual(paths(asked), paths(ran));
					assert.deepStrictEqual(asked.scanned, []);
					assert.strictEqual(asked.open.count, 0);
					for (const file of ["okf/a.md", "docs/two/a.md", `${GOOD}/a.md`])
						assert.deepStrictEqual(touching(calls, `${dir}/${file}`), []);
					if (name !== "the project's own bundle lies in a checkout it does not trust")
						assert.deepStrictEqual(touching(calls, `${dir}/vendor/bad`), []);
				}).pipe(Effect.provide(TestPlatform)),
			),
		);

	it.effect("says that there is nothing to check where no bundle is present", () =>
		withDir("okfit-security-none-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ".git/HEAD": "ref: refs/heads/main\n", "okfit.toml": OWN });
				rmSync(join(dir, "okf"), { recursive: true, force: true });
				const { resolved, set } = yield* resolveUnder(dir);
				const fake = fakeScanner();
				const status = yield* Effect.flatMap(openSecrets, (secrets) => securityStatus({ set, resolved, secrets })).pipe(
					Effect.scoped,
					Effect.provide([gitAnswering(undefined), fake.layer]),
				);
				assert.deepStrictEqual(status.secrets, { state: "none", reason: null, config: null });
				assert.deepStrictEqual(
					status.bundles.map(({ secrets }) => secrets),
					[{ state: "not-present", reason: null }],
				);
				assert.lengthOf(fake.made, 0);
			}).pipe(Effect.provide(TestPlatform)),
		),
	);
});
