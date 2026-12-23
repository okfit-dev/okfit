import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { withDir } from "../utils/git.js";
import type { Seams } from "../utils/grantRun.js";
import { resolveFound, resolveUnder } from "../utils/grantRun.js";
import { grantAllValue, grantNoneValue, grantPinnedValue, grantsUnreadableValue } from "../utils/grants.js";
import { entryNamed as named } from "../utils/owner.js";
import { loadsOf, manifestText, moduleText, projectConfig, realIn, uniqueKey } from "../utils/profileReload.js";
import { entryNamed, writeTree } from "../utils/set.js";

// `codeHold` is the one field that answers "is this config's profile code held, why, and how is it lifted". The words of
// each reason are pinned by the suites of the decision table; these tests pin that the field holds the hold that decided,
// that it is the one the bundle reports, and that a hold on the project's own profile alone stays on that profile.

const ALLOW = "[profiles]\nallow_code = true\n";

/** A repository whose own bundle names the profile `prof`, which counts under `key`. */
const repo = (key: string, profiles = ALLOW) => ({
	".git/HEAD": "ref: refs/heads/main\n",
	"okfit.toml": projectConfig(profiles),
	"okf/index.md": "# Index\n",
	"prof/okfit-profile.toml": manifestText(),
	"prof/checks.js": moduleText(key),
});

/** {@link repo} with a second bundle `aa` of the same repository, whose own config names a profile of its own. */
const twoProfiles = (own: string, other: string) => ({
	...repo(own, `${ALLOW}\n[bundles.aa]\npath = "aa"\n`),
	"aa/okfit.toml": '[bundle]\npath = "."\n[bundle.profile]\npath = "../other"\n',
	"aa/index.md": "# Index\n",
	"other/okfit-profile.toml": manifestText("warn", "other").replaceAll("reload/", "other/"),
	"other/checks.js": moduleText(other).replaceAll("reload/", "other/"),
});

describe("codeHold, the one hold that decided", { timeout: 60_000 }, () => {
	it.effect("is undefined when the project's profile code may run", () =>
		withDir("okfit-hold-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const { resolved, set } = yield* resolveUnder(dir, { grants: grantAllValue });
				assert.isUndefined(resolved.codeHold);
				assert.isUndefined(entryNamed(set, "okf").held);
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	const cases: ReadonlyArray<{
		readonly name: string;
		readonly profiles?: string;
		readonly seams: Seams;
		readonly reason: string;
		readonly remedy: string | null;
	}> = [
		{
			name: "the host, before a config that says false",
			profiles: "[profiles]\nallow_code = false\n",
			seams: { grants: grantNoneValue, host: "restricted" },
			reason: "host",
			remedy: null,
		},
		{
			name: "a config's false, before a file another user owns",
			profiles: "[profiles]\nallow_code = false\n",
			seams: { grants: grantNoneValue, foreign: named("okfit.toml") },
			reason: "config-false",
			remedy: "remove allow_code = false from the config that sets it",
		},
		{
			name: "a switch that was never set, before the missing grant",
			profiles: "",
			seams: { grants: grantNoneValue },
			reason: "config-unset",
			remedy: "set [profiles] allow_code = true in the project's config",
		},
		{
			name: "a config file another user owns, before the missing grant",
			seams: { grants: grantNoneValue, foreign: named("okfit.toml") },
			reason: "owner",
			remedy: "okfit trust --foreign-owner",
		},
		{
			name: "a grants file that cannot be trusted, before the ownership it would lift",
			seams: {
				grants: grantsUnreadableValue("/data/grants.json", "is owned by another user"),
				foreign: named("okfit.toml"),
			},
			reason: "grants-unreadable",
			remedy: "move the grants file aside or delete it, then run `okfit trust`",
		},
		{
			name: "the missing grant",
			seams: { grants: grantNoneValue },
			reason: "ungranted",
			remedy: "okfit trust",
		},
	];
	for (const { name, profiles, seams, reason, remedy } of cases) {
		it.effect(`${name}: covers the project, and is what the bundle reports`, () =>
			withDir("okfit-hold-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(dir, repo(key, profiles));
					const { resolved, set } = yield* resolveUnder(dir, seams);
					assert.strictEqual(resolved.codeHold?.reason, reason);
					assert.strictEqual(resolved.codeHold?.remedy, remedy);
					assert.strictEqual(resolved.codeHold?.covers, "project");
					assert.strictEqual(loadsOf(key), 0);
					const entry = entryNamed(set, "okf");
					// the public hold is the same three values: what it covers is the resolver's, never a front end's
					assert.deepStrictEqual(entry.held, {
						reason: resolved.codeHold?.reason,
						because: resolved.codeHold?.because,
						remedy: resolved.codeHold?.remedy,
					} as typeof entry.held);
					const skipped = entry.issues.filter((issue) => issue.code === "profile-code-skipped");
					assert.lengthOf(skipped, 1);
					assert.include(skipped[0]?.message ?? "", `did not run: ${resolved.codeHold?.because};`);
				}),
			),
		);
	}

	it.effect("a config that is not a project's is not-project, in the words its bundles report", () =>
		withDir("okfit-hold-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, repo(uniqueKey()));
				const { resolved } = yield* resolveFound(
					dir,
					{ path: join(dir, "user.toml"), resolver: "xdg", value: { extensions: {}, profiles: { allow_code: true } } },
					{ grants: grantAllValue },
				);
				assert.deepStrictEqual(resolved.codeHold, {
					reason: "not-project",
					because: "the config that governs this run is not a project's config, which cannot allow profile code",
					remedy: "name the profile in the project's own config (okfit.toml), not in a user-level or system config",
					covers: "project",
				});
			}),
		),
	);
});

describe("a hold on the project's own profile alone", { timeout: 60_000 }, () => {
	it.effect("a module another user owns holds that profile and leaves another bundle's to run", () =>
		withDir("okfit-hold-", (dir) =>
			Effect.gen(function* () {
				const own = uniqueKey();
				const other = uniqueKey();
				yield* writeTree(dir, twoProfiles(own, other));
				const { resolved, set } = yield* resolveUnder(dir, {
					grants: grantAllValue,
					foreign: named("prof/checks.js"),
				});
				assert.strictEqual(resolved.codeHold?.reason, "owner");
				assert.strictEqual(resolved.codeHold?.remedy, "okfit trust --foreign-owner");
				assert.strictEqual(resolved.codeHold?.covers, "profile");
				assert.strictEqual(entryNamed(set, "okf").held?.reason, "owner");
				assert.notProperty(entryNamed(set, "okf").held, "covers");
				assert.strictEqual(loadsOf(own), 0);
				// the same reason held by the project's config would hold this one too: only `covers` tells the two apart
				const aa = entryNamed(set, "aa");
				assert.strictEqual(Option.getOrThrow(aa.profile).code, "ran");
				assert.isUndefined(aa.held);
				assert.strictEqual(loadsOf(other), 1);
			}),
		),
	);

	it.effect("a grant that no longer matches is grant-stale, on that profile", () =>
		withDir("okfit-hold-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const { resolved, set } = yield* resolveUnder(dir, {
					grants: grantPinnedValue(yield* realIn(dir, "."), { "prof/okfit-profile.toml": "0".repeat(64) }),
				});
				assert.strictEqual(resolved.codeHold?.reason, "grant-stale");
				assert.strictEqual(resolved.codeHold?.remedy, "okfit trust");
				assert.strictEqual(resolved.codeHold?.covers, "profile");
				assert.strictEqual(entryNamed(set, "okf").held?.because, resolved.codeHold?.because);
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);
});
