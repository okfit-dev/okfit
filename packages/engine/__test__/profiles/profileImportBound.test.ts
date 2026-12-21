import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { ProfileScope } from "../../src/profiles/external.js";
import { PROFILE_IMPORT_LIMIT } from "../../src/profiles/external.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import { withDir } from "../utils/git.js";
import { trackedGrant } from "../utils/grants.js";
import { testOwner } from "../utils/owner.js";
import { PlainPlatform } from "../utils/platform.js";
import { loadsOf, manifestText, moduleText, uniqueKey } from "../utils/profileReload.js";
import { resolverOver } from "../utils/profiles.js";
import { writeTree } from "../utils/set.js";

// Node never frees a module it has imported, so a process that imports every edit of a profile's module grows without
// bound. The module's identity is the digest of its own text, and a manifest's edits import nothing; past a bound of
// distinct versions per manifest the module is no longer imported, and the last good profile stays in force.

const owned = (root: string): ProfileScope => ({
	projectRoot: root,
	confineRoot: root,
	code: "run",
	owner: testOwner,
	grant: trackedGrant(root),
});
const edit = (dir: string, key: string, version: number) =>
	Effect.promise(() => writeFile(join(dir, "prof", "checks.js"), moduleText(key, `// version ${version}`), "utf8"));
const resolve = (dir: string) =>
	Effect.gen(function* () {
		const resolver = yield* ProfileResolver;
		return yield* resolver.resolveExternal({ path: "prof" }, owned(dir)).pipe(Effect.provide(PlainPlatform));
	});

describe("the imports of a profile's code module", { timeout: 60_000 }, () => {
	it.effect("a manifest-only edit imports nothing new", () =>
		withDir("okfit-import-bound-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, { "prof/okfit-profile.toml": manifestText("warn"), "prof/checks.js": moduleText(key) });
				assert.strictEqual((yield* resolve(dir))._tag, "Loaded");
				assert.strictEqual(loadsOf(key), 1);
				for (const level of ["error", "info", "warn", "error"]) {
					yield* writeTree(dir, { "prof/okfit-profile.toml": manifestText(level) });
					const outcome = yield* resolve(dir);
					assert.strictEqual(outcome._tag, "Loaded");
					assert.strictEqual(loadsOf(key), 1, `the module was imported again after the manifest said ${level}`);
				}
			}).pipe(Effect.provide(resolverOver([]))),
		),
	);

	it.effect("past the bound of distinct versions the module is not imported and the last good profile is served", () =>
		withDir("okfit-import-bound-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, { "prof/okfit-profile.toml": manifestText("warn"), "prof/checks.js": moduleText(key) });
				for (let version = 1; version <= PROFILE_IMPORT_LIMIT + 40; version++) {
					yield* edit(dir, key, version);
					const outcome = yield* resolve(dir);
					assert.strictEqual(outcome._tag, "Loaded", `version ${version}`);
					if (version > PROFILE_IMPORT_LIMIT) {
						assert.isDefined(
							outcome._tag === "Loaded" ? outcome.retained : undefined,
							`version ${version} was served as new`,
						);
					}
				}
				assert.strictEqual(loadsOf(key), PROFILE_IMPORT_LIMIT);
				const last = yield* resolve(dir);
				assert.strictEqual(last._tag, "Loaded");
				const refusal = last._tag === "Loaded" ? last.retained : undefined;
				assert.strictEqual(refusal?.code, "profile-unloadable");
				assert.include(refusal?.message ?? "", "restart");
				// the message says what is true at the first version past the bound: that many are imported, this is another
				assert.include(refusal?.message ?? "", `imported ${PROFILE_IMPORT_LIMIT} versions of the code module`);
				assert.notInclude(refusal?.message ?? "", "edited more than");
				// control: a version that was imported before is no new import, so it loads as itself
				yield* edit(dir, key, 3);
				const again = yield* resolve(dir);
				assert.strictEqual(again._tag, "Loaded");
				assert.isUndefined(again._tag === "Loaded" ? again.retained : "x");
				assert.strictEqual(loadsOf(key), PROFILE_IMPORT_LIMIT);
			}).pipe(Effect.provide(resolverOver([]))),
		),
	);

	it.effect("an import that fails still counts against the bound", () =>
		withDir("okfit-import-bound-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, { "prof/okfit-profile.toml": manifestText("warn") });
				const broken = (version: number) =>
					Effect.promise(() =>
						writeFile(
							join(dir, "prof", "checks.js"),
							`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nthrow new Error("version ${version}");\n`,
							"utf8",
						),
					);
				const resolver = yield* ProfileResolver;
				for (let version = 1; version <= PROFILE_IMPORT_LIMIT; version++) {
					yield* broken(version);
					const outcome = yield* resolver
						.resolveExternal({ path: "prof" }, owned(dir))
						.pipe(Effect.provide(PlainPlatform));
					assert.strictEqual(outcome._tag, "Refused", `version ${version}`);
				}
				yield* broken(PROFILE_IMPORT_LIMIT + 1);
				const past = yield* resolver.resolveExternal({ path: "prof" }, owned(dir)).pipe(Effect.provide(PlainPlatform));
				const refusal = past._tag === "Refused" ? past.refusal : undefined;
				assert.include(refusal?.message ?? "", "restart");
				assert.strictEqual(loadsOf(key), PROFILE_IMPORT_LIMIT);
			}).pipe(Effect.provide(resolverOver([]))),
		),
	);

	it.effect("with no last good profile to serve, the profile is dropped with the reason", () =>
		withDir("okfit-import-bound-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, { "prof/okfit-profile.toml": manifestText("warn"), "prof/checks.js": moduleText(key) });
				for (let version = 1; version <= PROFILE_IMPORT_LIMIT; version++) {
					yield* edit(dir, key, version);
					assert.strictEqual((yield* resolve(dir))._tag, "Loaded");
				}
				yield* edit(dir, key, PROFILE_IMPORT_LIMIT + 1);
				// a resolver of its own has no last good: the bound is the process's, not the resolver's
				const fresh = yield* Effect.gen(function* () {
					const resolver = yield* ProfileResolver;
					return yield* resolver.resolveExternal({ path: "prof" }, owned(dir)).pipe(Effect.provide(PlainPlatform));
				}).pipe(Effect.provide(resolverOver([])));
				assert.strictEqual(fresh._tag, "Refused");
				const refusal = fresh._tag === "Refused" ? fresh.refusal : undefined;
				assert.strictEqual(refusal?.code, "profile-unloadable");
				assert.include(refusal?.message ?? "", "restart");
				assert.strictEqual(loadsOf(key), PROFILE_IMPORT_LIMIT);
			}).pipe(Effect.provide(resolverOver([]))),
		),
	);
});
