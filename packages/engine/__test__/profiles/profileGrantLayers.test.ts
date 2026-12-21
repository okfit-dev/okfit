import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { grantHoldOf } from "../../src/grants/held.js";
import type { GrantLookup } from "../../src/grants/reference.js";
import { grantsNothing } from "../../src/grants/reference.js";
import type { ExternalOutcome, ProfileScope } from "../../src/profiles/external.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import { withDir } from "../utils/git.js";
import { resolveUnder } from "../utils/grantRun.js";
import { grantNoneValue, grantsUnreadableValue, pinnedGrant } from "../utils/grants.js";
import { testOwner } from "../utils/owner.js";
import { PlainPlatform } from "../utils/platform.js";
import { resolverOver } from "../utils/profiles.js";
import { writeTree } from "../utils/set.js";

// The grant is judged twice, and each layer has to hold on its own. The decision table's tests (profileGrant.test.ts) see only
// the combined result, where either layer's text is the same, so removing one of them leaves them green. These tests look at
// what only one layer produces:
//
//   - the scope-level hold (`grantHoldOf`, applied in `resolveProjectConfigFrom` and read by `set.ts`'s `codeFor`) is the
//     `grantHold` of the resolved config: the loader is never asked to run the code;
//   - the resolver-level check (`judgeCover` in `resolveExternal`, and `retain`) is asked with a scope that says `run` and a
//     grant that does not cover it, the way a hand-built or stale scope would: nothing is imported. `retain` only matters for row 10:
//     rows 6 and 9 are decided before it, from the grant alone, and profileGrantPinned.test.ts pins it (the retained last good
//     profile is not served once the grant no longer covers the text it ran from).

const uniqueKey = (): string => `__okfit_${randomUUID().replaceAll("-", "")}`;
const loadsOf = (key: string): number => ((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;
const counting = (key: string): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nexport default () => ({ checks: [] });\n`;
const MANIFEST = '[profile]\nname = "prof"\ncontract = 1\nchecks = "./checks.js"\n';
const KEY = "prof/okfit-profile.toml";

const repo = (key: string) => ({
	".git/HEAD": "ref: refs/heads/main\n",
	"okfit.toml": '[bundle]\npath = "okf"\n[bundle.profile]\npath = "prof"\n[profiles]\nallow_code = true\n',
	"okf/index.md": "# Index\n",
	"prof/okfit-profile.toml": MANIFEST,
	"prof/checks.js": counting(key),
});

const unreadable = (root: string): GrantLookup => ({
	...grantsNothing(root),
	state: "unreadable",
	file: "/data/okfit/profile-grants.json",
	why: "is owned by another user",
});

describe("the scope-level hold (grantHoldOf), alone", { timeout: 60_000 }, () => {
	it("holds an absent grant as ungranted and an unreadable one as grants-unreadable, and nothing else", () => {
		assert.strictEqual(grantHoldOf(grantsNothing("/r"))?.reason, "ungranted");
		assert.strictEqual(grantHoldOf(unreadable("/r"))?.reason, "grants-unreadable");
		// the digest is not known at the scope, so a pinned grant (row 10) is the resolver's to judge
		assert.isUndefined(grantHoldOf(pinnedGrant("/r", {})));
		assert.isUndefined(grantHoldOf(pinnedGrant("/r", {}, "track")));
		assert.isUndefined(grantHoldOf({ ...grantsNothing("/r"), state: "environment" }));
	});

	it.effect("row 9: the resolved config itself carries the hold, before any profile is asked to load", () =>
		withDir("okfit-layer-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const { resolved } = yield* resolveUnder(dir, { grants: grantNoneValue });
				assert.strictEqual(resolved.grantHold?.reason, "ungranted");
				assert.strictEqual(resolved.grantHold?.remedy, "okfit trust");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("row 6: the resolved config itself carries the hold, before any profile is asked to load", () =>
		withDir("okfit-layer-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const file = join(dir, "data", "profile-grants.json");
				const { resolved } = yield* resolveUnder(dir, {
					grants: grantsUnreadableValue(file, "is owned by another user"),
				});
				assert.strictEqual(resolved.grantHold?.reason, "grants-unreadable");
				assert.include(resolved.grantHold?.because ?? "", file);
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);
});

const scopeOf = (root: string, grant: GrantLookup): ProfileScope => ({
	projectRoot: root,
	confineRoot: root,
	code: "run",
	owner: testOwner,
	grant,
});

describe("the resolver-level check (judgeCover, retain), alone", { timeout: 60_000 }, () => {
	const resolve = (root: string, grant: GrantLookup) =>
		Effect.gen(function* () {
			const resolver = yield* ProfileResolver;
			return yield* resolver.resolveExternal({ path: "prof" }, scopeOf(root, grant));
		}).pipe(Effect.provide(PlainPlatform));

	const held = (outcome: ExternalOutcome) =>
		outcome._tag === "Loaded" ? { code: outcome.profile.code, reason: outcome.heldReason } : { code: "refused" };

	it.effect(
		"row 9: a scope that says run over an absent grant is held as ungranted, and the module is not imported",
		() =>
			withDir("okfit-layer-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(dir, repo(key));
					const outcome = yield* resolve(dir, grantsNothing(dir));
					assert.deepStrictEqual(held(outcome), { code: "untrusted", reason: "ungranted" });
					assert.strictEqual(loadsOf(key), 0);
				}),
			).pipe(Effect.provide(resolverOver([]))),
	);

	it.effect("row 6: a scope that says run over an unreadable grants file is held, and the module is not imported", () =>
		withDir("okfit-layer-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const outcome = yield* resolve(dir, unreadable(dir));
				assert.deepStrictEqual(held(outcome), { code: "untrusted", reason: "grants-unreadable" });
				assert.strictEqual(loadsOf(key), 0);
			}),
		).pipe(Effect.provide(resolverOver([]))),
	);

	it.effect("row 10: a pinned grant at another digest is held, and the module is not imported", () =>
		withDir("okfit-layer-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const outcome = yield* resolve(dir, pinnedGrant(dir, { [KEY]: "0".repeat(64) }));
				assert.deepStrictEqual(held(outcome), { code: "untrusted", reason: "grant-stale" });
				assert.strictEqual(loadsOf(key), 0);
			}),
		).pipe(Effect.provide(resolverOver([]))),
	);
});
