import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitHistory } from "@okfit/profiles";
import { DateTime, Effect, Layer, Option } from "effect";
import { buildConfigLayer } from "../../src/config/layer.js";
import { resolveProjectConfig } from "../../src/config/resolve.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { runSync } from "../../src/sync/run.js";
import { planVerifySet } from "../../src/verify/plan.js";
import { profileCodeOf } from "../utils/codeHold.js";
import { testEnv } from "../utils/configEnv.js";
import { withDir } from "../utils/git.js";
import { entryNamed, writeTree } from "../utils/set.js";

// The switch fails closed. A value that is not a boolean, a local file that cannot be read, and a typo of the key never
// let code run that a valid `false` would have held, and the routes `sync` and `verify` take honour a held profile.

const uniqueKey = (): string => `__okfit_${randomUUID().replaceAll("-", "")}`;
const loadsOf = (key: string): number => ((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;
const counting = (key: string): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nexport default () => ({ checks: [] });\n`;

const tree = (key: string, project: string, local?: string): Readonly<Record<string, string>> => ({
	"okfit.toml": `[bundle]\npath = "okf"\n[bundle.profile]\npath = "prof"\n${project}`,
	"okf/index.md": "# Index\n",
	"prof/okfit-profile.toml": '[profile]\nname = "prof"\ncontract = 1\nchecks = "./checks.js"\n',
	"prof/checks.js": counting(key),
	...(local === undefined ? {} : { "okfit.local.toml": local }),
});

const resolveAt = (dir: string) => {
	const explicit = Option.some(join(dir, "okfit.toml"));
	return resolveProjectConfig({ pathArg: Option.some(dir), explicitConfigPath: explicit, cwd: dir }).pipe(
		Effect.provide(buildConfigLayer({ explicitConfigPath: explicit, discoveryCwd: dir })),
		Effect.provide(testEnv),
	);
};

/** `foldersPlatform` with a `Git` that also answers the identity questions the writers ask: none is configured. */
const routesPlatform = Layer.mergeAll(
	testEnv,
	NodeCrypto.layerDigest,
	Git.layerTest({
		remoteUrl: () => Effect.succeed(Option.none()),
		configGet: () => Effect.succeed(Option.none()),
	}),
	GitHistory.layerTest({}),
);

describe("a malformed allow_code never lets the code run", { timeout: 60_000 }, () => {
	for (const [label, value] of [
		["a string", '"false"'],
		["a number", "0"],
		["a table", "{ value = false }"],
		["an array", "[false]"],
	] as const) {
		for (const file of ["project", "local"] as const) {
			it.effect(`${label} in the ${file} file fails the command before any import`, () =>
				withDir("okfit-failclosed-", (dir) =>
					Effect.gen(function* () {
						const key = uniqueKey();
						const switchText = `[profiles]\nallow_code = ${value}\n`;
						yield* writeTree(dir, file === "project" ? tree(key, switchText) : tree(key, "", switchText));
						const outcome = yield* Effect.result(resolveAt(dir));
						assert.strictEqual(outcome._tag, "Failure");
						assert.strictEqual(loadsOf(key), 0);
					}),
				),
			);
		}
	}

	it.effect("control: a boolean false is read, and the module is held", () =>
		withDir("okfit-failclosed-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, tree(key, "[profiles]\nallow_code = false\n"));
				assert.strictEqual(profileCodeOf(yield* resolveAt(dir)), "disallowed");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("a local file that does not parse fails the command before any import", () =>
		withDir("okfit-failclosed-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, tree(key, "", "[profiles\nallow_code = false\n"));
				assert.strictEqual((yield* Effect.result(resolveAt(dir)))._tag, "Failure");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("a local file that is a directory fails the command before any import", () =>
		withDir("okfit-failclosed-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, { ...tree(key, ""), "okfit.local.toml/keep": "" });
				assert.strictEqual((yield* Effect.result(resolveAt(dir)))._tag, "Failure");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);
});

describe("a typo of the switch", { timeout: 60_000 }, () => {
	it.effect(
		"is ignored, so the code stays off (it is off by default), and the key is recorded for config-unknown-key",
		() =>
			withDir("okfit-failclosed-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(dir, tree(key, "[profiles]\nallow_cod = true\n"));
					const resolved = yield* resolveAt(dir);
					assert.strictEqual(profileCodeOf(resolved), "disallowed");
					assert.deepStrictEqual(Object.keys(resolved.config.unknownPaths ?? {}), ["profiles.allow_cod"]);
					assert.strictEqual(loadsOf(key), 0);
				}),
			),
	);
});

describe("the routes sync and verify take honour a held profile", { timeout: 60_000 }, () => {
	it.effect("their set holds the module, and what they run over it never imports it", () =>
		withDir("okfit-failclosed-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, tree(key, "", "[profiles]\nallow_code = false\n"));
				const resolved = yield* resolveAt(dir);
				const set = yield* resolveBundleSet(resolved);
				const entry = entryNamed(set, "okf");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "disallowed");
				yield* runSync({
					bundleRoot: entry.root,
					config: entry.config,
					modes: new Set(["index"]),
					dryRun: true,
					entry,
				});
				yield* planVerifySet({
					entries: [entry],
					candidates: "none",
					dryRun: true,
					now: DateTime.makeUnsafe("2026-10-01T00:00:00Z"),
				});
				assert.strictEqual(loadsOf(key), 0);
			}).pipe(Effect.provide(routesPlatform)),
		),
	);
});
