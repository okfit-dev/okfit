import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { ProfileScope } from "../../src/profiles/external.js";
import { PROFILE_IMPORT_LIMIT, PROFILE_IMPORT_MANIFEST_LIMIT } from "../../src/profiles/external.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import { withDir } from "../utils/git.js";
import { trackedGrant } from "../utils/grants.js";
import { testOwner } from "../utils/owner.js";
import { PlainPlatform } from "../utils/platform.js";
import { manifestText, moduleText, uniqueKey } from "../utils/profileReload.js";
import { resolverOver } from "../utils/profiles.js";
import { writeTree } from "../utils/set.js";

// The count of imported versions is kept per manifest for the life of the process, so the number of manifests it holds is
// bounded too: past it a profile that was never imported is refused as the version bound refuses, and one already imported
// still loads.

const owned = (root: string): ProfileScope => ({
	projectRoot: root,
	confineRoot: root,
	code: "run",
	owner: testOwner,
	grant: trackedGrant(root),
});

describe("the manifests whose imports a process counts", { timeout: 60_000 }, () => {
	it.effect(
		"past the bound a profile never imported before is refused, and an imported one still loads",
		() =>
			withDir("okfit-import-manifests-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					const files: Record<string, string> = {};
					for (let index = 0; index <= PROFILE_IMPORT_MANIFEST_LIMIT; index++) {
						files[`p${index}/okfit-profile.toml`] = manifestText("warn");
						files[`p${index}/checks.js`] = moduleText(key, `// profile ${index}`);
					}
					yield* writeTree(dir, files);
					const resolver = yield* ProfileResolver;
					const resolve = (index: number) =>
						resolver.resolveExternal({ path: `p${index}` }, owned(dir)).pipe(Effect.provide(PlainPlatform));
					for (let index = 0; index < PROFILE_IMPORT_MANIFEST_LIMIT; index++) {
						assert.strictEqual((yield* resolve(index))._tag, "Loaded", `profile ${index}`);
					}
					const over = yield* resolve(PROFILE_IMPORT_MANIFEST_LIMIT);
					assert.strictEqual(over._tag, "Refused");
					const refusal = over._tag === "Refused" ? over.refusal : undefined;
					assert.strictEqual(refusal?.code, "profile-unloadable");
					assert.include(refusal?.message ?? "", `${PROFILE_IMPORT_MANIFEST_LIMIT} profiles`);
					assert.include(refusal?.message ?? "", "restart");
					// control: a profile already counted is no new entry, so it loads again from a resolver of its own
					const again = yield* Effect.gen(function* () {
						const fresh = yield* ProfileResolver;
						return yield* fresh.resolveExternal({ path: "p0" }, owned(dir)).pipe(Effect.provide(PlainPlatform));
					}).pipe(Effect.provide(resolverOver([])));
					assert.strictEqual(again._tag, "Loaded");
					assert.isAbove(PROFILE_IMPORT_MANIFEST_LIMIT, PROFILE_IMPORT_LIMIT);
				}).pipe(Effect.provide(resolverOver([]))),
			),
		// writes and imports one more profile than the manifest bound, which is slow under a loaded machine; 60 s is the package's norm
		60_000,
	);
});
