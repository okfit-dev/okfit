import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { buildConfigLayer } from "../../src/config/layer.js";
import { resolveProjectConfig } from "../../src/config/resolve.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { profileCodeOf } from "../utils/codeHold.js";
import { testEnv } from "../utils/configEnv.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { entryNamed, gitAnswering, writeTree } from "../utils/set.js";

// `--no-local` drops the local overlay's content and its grants. It never drops its refusals: a local
// `allow_code = false` or `trusted = false` is a protection the user wrote for themselves, and a flag that skips the overlay
// must not undo it.

const uniqueKey = (): string => `__okfit_${randomUUID().replaceAll("-", "")}`;
const loadsOf = (key: string): number => ((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;
const counting = (key: string): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nexport default () => ({ checks: [] });\n`;
const MANIFEST = '[profile]\nname = "prof"\ncontract = 1\nchecks = "./checks.js"\n';

/** Profile code is off unless the project says so: a test that wants it to run opts in, one that sets `[profiles]` itself is left alone. */
const allowing = (projectConfig: string): string =>
	projectConfig.includes("[profiles]") ? "" : "[profiles]\nallow_code = true\n";

const own = (projectConfig: string, key: string, extra: Readonly<Record<string, string>> = {}) => ({
	"okfit.toml": `${allowing(projectConfig)}[bundle]\npath = "okf"\n[bundle.profile]\npath = "profiles/prof"\n${projectConfig}`,
	"okf/index.md": "# Index\n",
	"profiles/prof/okfit-profile.toml": MANIFEST,
	"profiles/prof/checks.js": counting(key),
	...extra,
});

const mounted = (projectConfig: string, key: string, extra: Readonly<Record<string, string>> = {}) => ({
	"okfit.toml": `${allowing(projectConfig)}[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\n${projectConfig}`,
	"ss/aa/okfit.toml": '[bundle]\npath = "."\n[bundle.profile]\npath = "../prof"\n',
	"ss/aa/index.md": "# Index\n",
	"ss/prof/okfit-profile.toml": MANIFEST,
	"ss/prof/checks.js": counting(key),
	...extra,
});

const resolveAt = (dir: string, noLocal: boolean) => {
	const explicit = Option.some(join(dir, "okfit.toml"));
	return resolveProjectConfig({ pathArg: Option.some(dir), explicitConfigPath: explicit, cwd: dir, noLocal }).pipe(
		Effect.provide(buildConfigLayer({ explicitConfigPath: explicit, discoveryCwd: dir })),
		Effect.provide(testEnv),
	);
};

const setOf = (dir: string, noLocal: boolean) =>
	Effect.gen(function* () {
		return yield* resolveBundleSet(yield* resolveAt(dir, noLocal));
	}).pipe(Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))));

describe("--no-local never undoes a local refusal", () => {
	it.effect("a local allow_code = false still withholds the code (the control without the flag does too)", () =>
		withDir("okfit-nolocal-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, own("", key, { "okfit.local.toml": "[profiles]\nallow_code = false\n" }));
				for (const noLocal of [false, true]) {
					const resolved = yield* resolveAt(dir, noLocal);
					assert.strictEqual(profileCodeOf(resolved), "disallowed", `noLocal=${noLocal}`);
					assert.strictEqual(Option.getOrThrow(resolved.profile).code, "disallowed", `noLocal=${noLocal}`);
				}
				assert.strictEqual(loadsOf(key), 0);
				// the flag still drops the overlay's content: it is not a source, and its values are not in the config
				const dropped = yield* resolveAt(dir, true);
				assert.isTrue(Option.isNone(dropped.localConfig));
				assert.isUndefined(dropped.sources.find((source) => source.tier === "local"));
				assert.strictEqual(dropped.config.profiles?.allow_code, false);
			}),
		),
	);

	it.effect("control: with no local file the module runs under the flag as without it", () =>
		withDir("okfit-nolocal-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, own("", key));
				assert.strictEqual(profileCodeOf(yield* resolveAt(dir, true)), "run");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("a local allow_code = true grants nothing under the flag: the project's false stands", () =>
		withDir("okfit-nolocal-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(
					dir,
					own("[profiles]\nallow_code = false\n", key, { "okfit.local.toml": "[profiles]\nallow_code = true\n" }),
				);
				assert.strictEqual(profileCodeOf(yield* resolveAt(dir, true)), "disallowed");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("a local trusted = true grants nothing under the flag; a local trusted = false still withdraws", () =>
		withDir("okfit-nolocal-", (dir) =>
			Effect.gen(function* () {
				const granted = uniqueKey();
				yield* writeTree(dir, mounted("", granted, { "okfit.local.toml": "[checkouts.ss]\ntrusted = true\n" }));
				// control: without the flag the local grant runs the code
				assert.strictEqual(Option.getOrThrow(entryNamed(yield* setOf(dir, false), "aa").profile).code, "ran");
				assert.strictEqual(loadsOf(granted), 1);
				const refused = uniqueKey();
				yield* writeTree(dir, mounted("", refused, { "okfit.local.toml": "[checkouts.ss]\ntrusted = true\n" }));
				assert.strictEqual(Option.getOrThrow(entryNamed(yield* setOf(dir, true), "aa").profile).code, "untrusted");
				assert.strictEqual(loadsOf(refused), 0);

				const withdrawn = uniqueKey();
				yield* writeTree(
					dir,
					mounted("trusted = true\n", withdrawn, { "okfit.local.toml": "[checkouts.ss]\ntrusted = false\n" }),
				);
				assert.strictEqual(Option.getOrThrow(entryNamed(yield* setOf(dir, true), "aa").profile).code, "untrusted");
				assert.strictEqual(loadsOf(withdrawn), 0);
			}),
		),
	);

	it.effect("a local file that cannot be read does not fail the flagged command, and withholds the code", () =>
		withDir("okfit-nolocal-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, own("", key, { "okfit.local.toml": "[profiles\nallow_code = false\n" }));
				// without the flag it still fails the command
				assert.strictEqual((yield* Effect.result(resolveAt(dir, false)))._tag, "Failure");
				const resolved = yield* resolveAt(dir, true);
				assert.strictEqual(profileCodeOf(resolved), "disallowed");
				assert.strictEqual(Option.getOrThrow(resolved.profile).code, "disallowed");
				assert.include(resolved.codeHold?.because ?? "", "okfit.local.toml could not be read");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("trusted checkouts are read from the project file and the local overlay alone", () =>
		withDir("okfit-nolocal-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml":
						'[checkouts.alpha]\nrepo = "o/alpha"\npath = "alpha"\nkind = "path"\nbundles = ["xx"]\ntrusted = true\n\n[checkouts.bravo]\nrepo = "o/bravo"\npath = "bravo"\nkind = "path"\nbundles = ["xx"]\n\n[checkouts.charlie]\nrepo = "o/charlie"\npath = "charlie"\nkind = "path"\nbundles = ["xx"]\ntrusted = true\n',
					"okfit.local.toml": "[checkouts.bravo]\ntrusted = true\n\n[checkouts.charlie]\ntrusted = false\n",
				});
				assert.deepStrictEqual([...(yield* resolveAt(dir, false)).trustedCheckouts].sort(), ["alpha", "bravo"]);
				assert.deepStrictEqual([...(yield* resolveAt(dir, true)).trustedCheckouts].sort(), ["alpha"]);
			}),
		),
	);
});
