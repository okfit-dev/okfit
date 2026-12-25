import { mkdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { AppDirs, Xdg } from "@effected/xdg";
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path } from "effect";
import { Digest } from "effect/crypto";
import { ProcessOwner } from "../../src/config/owner.js";
import { configServicesLayer } from "../../src/config/services.js";
import { GrantOverride, ProfileGrants } from "../../src/grants/reference.js";
import { GRANTS_FILE_NAME, recordGrant } from "../../src/grants/store.js";
import type { ProfileCodeTrustInput } from "../../src/grants/trustLayer.js";
import { profileCodeTrust } from "../../src/grants/trustLayer.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import { withDir } from "../utils/git.js";
import { testOwner, testProcessOwner } from "../utils/owner.js";
import { PlainPlatform } from "../utils/platform.js";

const trustOf = (overrides: Partial<ProfileCodeTrustInput> = {}) =>
	profileCodeTrust({ trustedRoots: undefined, uid: 7, delimiter, isAbsolute, ...overrides });

/** The live layer under a home of its own, so the grants file it reads is the test's. */
const servicesAt = (home: string, trust?: ReturnType<typeof trustOf>) =>
	configServicesLayer({ builtins: [], trust }).pipe(
		Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home } }))),
	);

/** What the gate answers under a layer: who the user is, what the environment trusts, and the grant of `root`. */
const gate = (root: string) =>
	Effect.gen(function* () {
		const grants = yield* ProfileGrants;
		return {
			owner: yield* ProcessOwner,
			roots: (yield* GrantOverride).roots,
			grant: (yield* grants.lookup(root)).state,
		};
	});

describe("profileCodeTrust", () => {
	it("has a note only for entries that are not absolute paths", () => {
		assert.isUndefined(trustOf().note);
		assert.isUndefined(trustOf({ trustedRoots: "/work" }).note);
		assert.include(
			trustOf({ trustedRoots: `/work${delimiter}rel` }).note ?? "",
			"names 1 entry that is not an absolute",
		);
	});

	it.effect("each value reaches the reference it is for", () =>
		withDir("okfit-services-", (home) =>
			Effect.gen(function* () {
				const real = yield* Effect.provide(
					gate(home),
					servicesAt(home, trustOf({ trustedRoots: `/work${delimiter}rel` })),
				);
				assert.deepStrictEqual(real, { owner: { uid: 7 }, roots: ["/work"], grant: "absent" });
				// A platform with no user id says so, and the working directory's owner stands in.
				const windows = yield* Effect.provide(gate(home), servicesAt(home, trustOf({ uid: undefined })));
				assert.deepStrictEqual(windows.owner, { uid: undefined, workingDirectory: true });
			}),
		),
	);

	it.effect("the user's grants file is read at each lookup", () =>
		withDir("okfit-services-", (home) =>
			Effect.gen(function* () {
				const repo = join(home, "repo");
				yield* Effect.promise(() => mkdir(repo));
				const grants = yield* ProfileGrants;
				assert.strictEqual((yield* grants.lookup(repo)).state, "absent");
				const { dirs } = yield* AppDirs;
				assert.isTrue(dirs.data.startsWith(home), dirs.data);
				yield* recordGrant(join(dirs.data, GRANTS_FILE_NAME), {
					root: repo,
					at: "2026-12-20T22:00:00Z",
					mode: "track",
					owner: null,
					profiles: [],
				}).pipe(Effect.provide(testProcessOwner));
				assert.strictEqual((yield* grants.lookup(repo)).state, "track");
			}).pipe(Effect.provide(servicesAt(home, trustOf({ uid: testOwner })))),
		).pipe(Effect.provide(PlainPlatform)),
	);

	it.effect("an input with no uid asks for no fallback, so the owner stays unknown", () =>
		withDir("okfit-services-", (home) =>
			Effect.gen(function* () {
				const { uid: _left, ...rest } = { trustedRoots: undefined, uid: 7, delimiter, isAbsolute };
				const trust = profileCodeTrust(rest as ProfileCodeTrustInput);
				assert.deepStrictEqual((yield* Effect.provide(gate(home), servicesAt(home, trust))).owner, { uid: undefined });
			}),
		),
	);
});

describe("configServicesLayer", () => {
	it.effect("provides every service config resolution needs", () =>
		withDir("okfit-services-", (home) =>
			Effect.gen(function* () {
				mkdirSync(join(home, "here"));
				assert.isTrue(yield* (yield* FileSystem.FileSystem).exists(join(home, "here")));
				assert.strictEqual((yield* Path.Path).join("a", "b"), join("a", "b"));
				for (const service of [yield* Digest.Digest, yield* Xdg, yield* AppDirs, yield* Git]) assert.isDefined(service);
				assert.isTrue(Option.isNone(yield* (yield* ProfileResolver).resolve("none")));
			}).pipe(Effect.provide(servicesAt(home, trustOf()))),
		),
	);

	it.effect("with no gate the user is not known and nothing is granted", () =>
		withDir("okfit-services-", (home) =>
			Effect.gen(function* () {
				assert.deepStrictEqual(yield* Effect.provide(gate(home), servicesAt(home)), {
					owner: { uid: undefined },
					roots: undefined,
					grant: "absent",
				});
			}),
		),
	);
});
