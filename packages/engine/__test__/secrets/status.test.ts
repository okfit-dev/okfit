import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Path } from "effect";
import { describeChecks } from "../../src/checks/status.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { collectSet } from "../../src/render/set.js";
import { describeSecrets, secretsNote } from "../../src/secrets/describe.js";
import { runSet } from "../../src/validate/runSet.js";
import { NOW } from "../utils/engine.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { fakeScanner, ruleOf } from "../utils/secrets.js";
import { entryNamed, gitAnswering, setAt, writeTree } from "../utils/set.js";

// What a report says of a bundle that was not checked for secrets: no finding must never read as none found.

const OKFIT = '[bundle]\npath = "okf"\nprofile = "none"\n';
const MOUNT = '\n[checkouts.ss]\nrepo = "o/n"\npath = "vendor/ss"\nkind = "path"\nbundles = ["aa"]\ntrusted = true\n';
const TREE = {
	".git/HEAD": "ref: refs/heads/main\n",
	"okfit.toml": OKFIT,
	"okf/index.md": "# Index\n",
	"vendor/ss/.git/HEAD": "ref: refs/heads/main\n",
	"vendor/ss/aa/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
	"vendor/ss/aa/index.md": "# Index\n",
};

/** What a run and a description of the bundle `name` say of its secrets, over the scanner `layer` gives. */
const said = (
	files: Readonly<Record<string, string>> = {},
	layer: Layer.Layer<never> = fakeScanner().layer,
	name = "okf",
) =>
	withDir("okfit-secrets-status-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, { ...TREE, ...files });
			const set = yield* setAt(dir);
			const entry = entryNamed(set, name);
			const result = yield* runSet({ set, bundles: [entry], now: NOW, tier: "edit" });
			const described = yield* describeSecrets(entry);
			const check = describeChecks({
				config: entry.config,
				profile: entry.profile,
				secretsPolicy: entry.secretsPolicy,
				...(described._tag === "Some" ? { secrets: described.value } : {}),
			}).find(({ id }) => id === "secrets");
			return {
				reported: collectSet(result, yield* Path.Path).bundles[0]?.secrets,
				status: check?.status,
				reason: check?.reason,
				severity: check?.severity,
			};
		}).pipe(Effect.provide([GitHistory.layerTest({}), gitAnswering(undefined), layer]), Effect.provide(TestPlatform)),
	);

const OFF = '\n[lint]\nsecret_detected = "off"\n';

describe("what is said of secrets", { timeout: 60_000 }, () => {
	it.effect("a bundle that was scanned is checked", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual<unknown>(yield* said(), {
				reported: { checked: true, reason: null, config_path: null },
				status: "implemented",
				reason: undefined,
				severity: "error",
			});
		}),
	);

	it.effect("with no scanner a bundle is not checked, and the check is unavailable", () =>
		Effect.gen(function* () {
			const reason = "the Betterleaks SDK is not installed";
			const without = yield* said({}, Layer.empty);
			assert.deepStrictEqual<unknown>(without, {
				reported: { checked: false, reason, config_path: null },
				status: "unavailable",
				reason,
				severity: "error",
			});
		}),
	);

	it.effect("a config that was refused is named, relative to the project", () =>
		Effect.gen(function* () {
			for (const [text, reason] of [
				[ruleOf("refused", "X"), "its config was rejected"],
				["= nothing", "its config is not valid TOML"],
				['title = "nothing here"\n', "its config has no rules"],
			] as const) {
				const { reported, reason: described } = yield* said({ ".config/betterleaks.toml": text });
				assert.deepStrictEqual<unknown>(reported, {
					checked: false,
					reason,
					config_path: ".config/betterleaks.toml",
				});
				assert.strictEqual(described, reason);
			}
		}),
	);

	it.effect(
		"a trusted mounted bundle's refused config is named, and nothing is hidden by the project's working one",
		() =>
			Effect.gen(function* () {
				const mounted = yield* said(
					{ "okfit.toml": OKFIT + MOUNT, "vendor/ss/aa/betterleaks.toml": ruleOf("refused", "X") },
					undefined,
					"aa",
				);
				assert.deepStrictEqual<unknown>(mounted.reported, {
					checked: false,
					reason: "its config was rejected",
					config_path: "vendor/ss/aa/betterleaks.toml",
				});
			}),
	);

	it.effect("a check the config turns off says nothing, and makes no scanner", () =>
		Effect.gen(function* () {
			const fake = fakeScanner();
			const off = yield* said({ "okfit.toml": OKFIT + OFF, "betterleaks.toml": ruleOf("a", "A") }, fake.layer);
			assert.deepStrictEqual<unknown>(off, {
				reported: undefined,
				status: "disabled-by-config",
				reason: undefined,
				severity: "off",
			});
			assert.deepStrictEqual(fake.made, []);
		}),
	);

	it.effect("a mounted bundle's own config cannot make the listed level lower than the project's", () =>
		Effect.gen(function* () {
			const mounted = yield* said(
				{ "okfit.toml": OKFIT + MOUNT, "vendor/ss/aa/okfit.toml": `[bundle]\npath = "."\nprofile = "none"\n${OFF}` },
				undefined,
				"aa",
			);
			assert.strictEqual(mounted.severity, "error");
			assert.strictEqual(mounted.status, "implemented");
		}),
	);

	it("an editor's note is one line, and says when older rules are still in force", () => {
		const why = { problem: "config" as const, configPath: Option.some("/p/a\nb.toml") };
		assert.isUndefined(secretsNote({ _tag: "Checked" }));
		assert.strictEqual(
			secretsNote({ _tag: "NotChecked", ...why }),
			"Not checked for secrets (its config was rejected: /p/a b.toml)",
		);
		assert.strictEqual(
			secretsNote({ _tag: "Outdated", ...why }),
			"Checked for secrets by the last config that worked (its config was rejected: /p/a b.toml)",
		);
	});
});
