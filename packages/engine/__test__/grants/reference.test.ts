import { symlink, writeFile } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import {
	GrantOverride,
	ProfileGrants,
	lookupGrant,
	parseTrustedRoots,
	profileGrantsFromFile,
} from "../../src/grants/reference.js";
import { GRANTS_FILE_NAME, recordGrant } from "../../src/grants/store.js";
import { withDir } from "../utils/git.js";
import { testProcessOwner } from "../utils/owner.js";

/** The platform without the test grant seam: these tests are about what the grants answer. */
const Platform = Layer.mergeAll(NodeServices.layer, testProcessOwner);

const DIGEST = "c".repeat(64);
const pinned = (root: string, mode: "pinned" | "track" = "pinned", owner: number | null = null) => ({
	root,
	at: "2026-12-20T22:00:00Z",
	mode,
	owner,
	profiles: [{ manifest: "profiles/x/okfit-profile.toml", module: "profiles/x/checks.js", digest: DIGEST }],
});

describe("the default ProfileGrants", { timeout: 60_000 }, () => {
	it.effect("grants nothing, for any root", () =>
		Effect.gen(function* () {
			const grants = yield* ProfileGrants;
			const answer = yield* grants.lookup("/anywhere");
			assert.strictEqual(answer.state, "absent");
			assert.strictEqual(answer.covers.size, 0);
			assert.strictEqual((yield* lookupGrant("/anywhere")).state, "absent");
		}).pipe(Effect.provide(Platform)),
	);
});

describe("profileGrantsFromFile", { timeout: 60_000 }, () => {
	it.effect("answers by the real path of the root, so a link to a granted root is the same root", () =>
		withDir("okfit-ref-", (base) =>
			Effect.gen(function* () {
				const file = join(base, "data", GRANTS_FILE_NAME);
				const repo = join(base, "repo");
				yield* Effect.promise(async () => {
					await import("node:fs/promises").then((fs) => fs.mkdir(repo));
					await symlink(repo, join(base, "alias"));
				});
				yield* recordGrant(file, pinned(repo));
				const grants = profileGrantsFromFile(file);
				const direct = yield* grants.lookup(repo);
				assert.strictEqual(direct.state, "granted");
				assert.strictEqual(direct.at, "2026-12-20T22:00:00Z");
				assert.deepStrictEqual([...direct.covers], [["profiles/x/okfit-profile.toml", DIGEST]]);
				const aliased = yield* grants.lookup(join(base, "alias"));
				assert.strictEqual(aliased.state, "granted");
				assert.strictEqual(aliased.root, repo);
			}),
		).pipe(Effect.provide(Platform)),
	);

	it.effect("a track grant answers track and carries the owner it recorded", () =>
		withDir("okfit-ref-", (base) =>
			Effect.gen(function* () {
				const file = join(base, "data", GRANTS_FILE_NAME);
				yield* recordGrant(file, pinned("/work/repo", "track", 0));
				const answer = yield* profileGrantsFromFile(file).lookup("/work/repo");
				assert.strictEqual(answer.state, "track");
				assert.strictEqual(answer.owner, 0);
			}),
		).pipe(Effect.provide(Platform)),
	);

	it.effect("a worktree of a granted repository is another root and is not granted", () =>
		withDir("okfit-ref-", (base) =>
			Effect.gen(function* () {
				const file = join(base, "data", GRANTS_FILE_NAME);
				yield* recordGrant(file, pinned("/work/repo"));
				const grants = profileGrantsFromFile(file);
				assert.strictEqual((yield* grants.lookup("/work/repo")).state, "granted");
				assert.strictEqual((yield* grants.lookup("/work/repo-worktree")).state, "absent");
				assert.strictEqual((yield* grants.lookup("/work/repo/sub")).state, "absent");
			}),
		).pipe(Effect.provide(Platform)),
	);

	it.effect("an unusable file answers unreadable with its reason, for every root", () =>
		withDir("okfit-ref-", (base) =>
			Effect.gen(function* () {
				const file = join(base, "data", GRANTS_FILE_NAME);
				yield* Effect.promise(async () => {
					const fs = await import("node:fs/promises");
					await fs.mkdir(join(base, "data"), { mode: 0o700 });
					await writeFile(file, "{ nope", { mode: 0o600 });
				});
				const answer = yield* profileGrantsFromFile(file).lookup("/work/repo");
				assert.strictEqual(answer.state, "unreadable");
				assert.include(answer.why ?? "", "not valid JSON");
			}),
		).pipe(Effect.provide(Platform)),
	);
});

describe("the override", { timeout: 60_000 }, () => {
	it.effect("'*' covers every root, in the environment state, and names its source", () =>
		Effect.gen(function* () {
			const answer = yield* lookupGrant("/anywhere").pipe(
				Effect.provideService(GrantOverride, { roots: "any", source: "OKFIT_TRUSTED_ROOTS" }),
			);
			assert.strictEqual(answer.state, "environment");
			assert.strictEqual(answer.source, "OKFIT_TRUSTED_ROOTS");
		}).pipe(Effect.provide(Platform)),
	);

	it.effect("a list covers the roots it names and no others, by real path", () =>
		withDir("okfit-ref-", (base) =>
			Effect.gen(function* () {
				const repo = join(base, "repo");
				yield* Effect.promise(async () => {
					const fs = await import("node:fs/promises");
					await fs.mkdir(repo);
					await symlink(repo, join(base, "alias"));
				});
				const listed = Effect.provideService(GrantOverride, {
					roots: [join(base, "alias")],
					source: "OKFIT_TRUSTED_ROOTS",
				});
				assert.strictEqual((yield* lookupGrant(repo).pipe(listed)).state, "environment");
				assert.strictEqual((yield* lookupGrant(join(base, "other")).pipe(listed)).state, "absent");
			}),
		).pipe(Effect.provide(Platform)),
	);

	it.effect("an override that does not cover the root falls through to the grants file", () =>
		withDir("okfit-ref-", (base) =>
			Effect.gen(function* () {
				const file = join(base, "data", GRANTS_FILE_NAME);
				yield* recordGrant(file, pinned("/work/repo"));
				const answer = yield* lookupGrant("/work/repo").pipe(
					Effect.provideService(ProfileGrants, profileGrantsFromFile(file)),
					Effect.provideService(GrantOverride, { roots: ["/elsewhere"], source: "OKFIT_TRUSTED_ROOTS" }),
				);
				assert.strictEqual(answer.state, "granted");
			}),
		).pipe(Effect.provide(Platform)),
	);

	const parse = (value: string | undefined) => parseTrustedRoots(value, { delimiter, isAbsolute });

	it("an unset or empty value is no override", () => {
		assert.strictEqual(parse(undefined).override.roots, undefined);
		assert.strictEqual(parse("").override.roots, undefined);
	});

	it("'*' is every root", () => {
		assert.strictEqual(parse("*").override.roots, "any");
		assert.strictEqual(parse(`/a${delimiter}*`).override.roots, "any");
	});

	it("a list keeps the absolute entries and counts the relative ones it ignored", () => {
		const parsed = parse(`/a${delimiter}rel/path${delimiter}${delimiter}/b`);
		assert.deepStrictEqual(parsed.override.roots, ["/a", "/b"]);
		assert.strictEqual(parsed.ignored, 1);
	});

	it("a list of only relative entries covers nothing", () => {
		const parsed = parse("rel");
		assert.deepStrictEqual(parsed.override.roots, []);
		assert.strictEqual(parsed.ignored, 1);
	});
});
