import { randomUUID } from "node:crypto";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { GrantLookup } from "../../src/grants/reference.js";
import type { ExternalOutcome, ProfileScope } from "../../src/profiles/external.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import { withDir } from "../utils/git.js";
import { pinnedGrant } from "../utils/grants.js";
import { testOwner } from "../utils/owner.js";
import { PlainPlatform } from "../utils/platform.js";
import { resolverOver } from "../utils/profiles.js";
import { writeTree } from "../utils/set.js";

// A grant pins the revision of each profile it covers: the digest of the manifest text and the code module text. Any change to
// either is held until the user grants again; a tracked grant runs the new text and reports the drift.

const KEY = "prof/okfit-profile.toml";
const uniqueKey = (): string => `__okfit_${randomUUID().replaceAll("-", "")}`;
const loadsOf = (key: string): number => ((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;
const module_ = (key: string, extra = ""): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\n${extra}\nexport default () => ({ checks: [] });\n`;
const manifest = (extra = ""): string => `[profile]\nname = "prof"\ncontract = 1\nchecks = "./checks.js"\n${extra}`;

const scopeOf = (root: string, grant: GrantLookup): ProfileScope => ({
	projectRoot: root,
	confineRoot: root,
	code: "run",
	owner: testOwner,
	grant,
});

const resolveWith = (root: string, grant: GrantLookup) =>
	Effect.gen(function* () {
		const resolver = yield* ProfileResolver;
		return yield* resolver.resolveExternal({ path: "prof" }, scopeOf(root, grant));
	}).pipe(Effect.provide(PlainPlatform));

const loaded = (outcome: ExternalOutcome) => {
	if (outcome._tag !== "Loaded") throw new Error(`profile did not load: ${JSON.stringify(outcome)}`);
	return outcome;
};

describe("a pinned grant", { timeout: 60_000 }, () => {
	it.effect("runs the profile at the digest it recorded, and a changed module is held with nothing imported", () =>
		withDir("okfit-pinned-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, { "prof/okfit-profile.toml": manifest(), "prof/checks.js": module_(key) });
				// the digest the grant would have recorded: read it with a tracked grant, then pin it
				const probe = loaded(yield* resolveWith(dir, pinnedGrant(dir, {}, "track")));
				const digest = probe.sources.digest;
				const before = loadsOf(key);
				const pinned = pinnedGrant(dir, { [KEY]: digest });
				const ran = loaded(yield* resolveWith(dir, pinned));
				assert.strictEqual(ran.profile.code, "ran");
				assert.isUndefined(ran.heldReason);
				assert.strictEqual(ran.digestMatches, true);
				// the module is edited: the grant no longer covers it
				yield* writeTree(dir, { "prof/checks.js": module_(key, "// edited") });
				const imports = loadsOf(key);
				const held = loaded(yield* resolveWith(dir, pinned));
				assert.strictEqual(held.profile.code, "untrusted");
				assert.strictEqual(held.heldReason, "grant-stale");
				assert.strictEqual(
					held.heldBecause,
					'profile "prof" changed since you granted it (its manifest or its code module differs); run `okfit trust` to review and allow it',
				);
				assert.strictEqual(held.digestMatches, false);
				assert.strictEqual(loadsOf(key), imports, "the edited module must not be imported");
				assert.isAtLeast(before, 1);
			}),
		).pipe(Effect.provide(resolverOver([]))),
	);

	it.effect("holds an edited manifest too, and re-granting at the new digest runs the new text", () =>
		withDir("okfit-pinned-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, { "prof/okfit-profile.toml": manifest(), "prof/checks.js": module_(key) });
				const first = loaded(yield* resolveWith(dir, pinnedGrant(dir, {}, "track")));
				const pinned = pinnedGrant(dir, { [KEY]: first.sources.digest });
				yield* writeTree(dir, { "prof/okfit-profile.toml": manifest("# edited\n") });
				const imports = loadsOf(key);
				const held = loaded(yield* resolveWith(dir, pinned));
				assert.strictEqual(held.heldReason, "grant-stale");
				assert.strictEqual(loadsOf(key), imports);
				// the user grants again: the new digest runs
				const again = loaded(yield* resolveWith(dir, pinnedGrant(dir, {}, "track")));
				const regranted = loaded(yield* resolveWith(dir, pinnedGrant(dir, { [KEY]: again.sources.digest })));
				assert.strictEqual(regranted.profile.code, "ran");
				assert.isUndefined(regranted.heldReason);
			}),
		).pipe(Effect.provide(resolverOver([]))),
	);

	it.effect("holds a profile the grant does not list, with the words for a profile that was never granted", () =>
		withDir("okfit-pinned-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, { "prof/okfit-profile.toml": manifest(), "prof/checks.js": module_(key) });
				const held = loaded(yield* resolveWith(dir, pinnedGrant(dir, { "other/okfit-profile.toml": "0".repeat(64) })));
				assert.strictEqual(held.profile.code, "untrusted");
				assert.strictEqual(held.heldReason, "grant-stale");
				assert.strictEqual(
					held.heldBecause,
					'profile "prof" is not among the profiles you granted; run `okfit trust` to review and allow it',
				);
				assert.strictEqual(loadsOf(key), 0);
			}),
		).pipe(Effect.provide(resolverOver([]))),
	);

	it.effect("a tracked grant runs the edited text and says its digest no longer matches", () =>
		withDir("okfit-pinned-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, { "prof/okfit-profile.toml": manifest(), "prof/checks.js": module_(key) });
				const first = loaded(yield* resolveWith(dir, pinnedGrant(dir, {}, "track")));
				const tracked = pinnedGrant(dir, { [KEY]: first.sources.digest }, "track");
				assert.strictEqual(loaded(yield* resolveWith(dir, tracked)).digestMatches, true);
				yield* writeTree(dir, { "prof/checks.js": module_(key, "// edited") });
				const drifted = loaded(yield* resolveWith(dir, tracked));
				assert.strictEqual(drifted.profile.code, "ran");
				assert.isUndefined(drifted.heldReason);
				assert.strictEqual(drifted.digestMatches, false);
			}),
		).pipe(Effect.provide(resolverOver([]))),
	);

	it.effect("never serves code that ran at an older digest once the grant moved on and the new text fails", () =>
		withDir("okfit-pinned-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const resolver = yield* ProfileResolver;
				const resolve = (grant: GrantLookup) =>
					resolver.resolveExternal({ path: "prof" }, scopeOf(dir, grant)).pipe(Effect.provide(PlainPlatform));
				yield* writeTree(dir, { "prof/okfit-profile.toml": manifest(), "prof/checks.js": module_(key) });
				const d1 = yield* resolve(pinnedGrant(dir, {}, "track"));
				const digest1 = loaded(d1).sources.digest;
				assert.strictEqual(loaded(yield* resolve(pinnedGrant(dir, { [KEY]: digest1 }))).profile.code, "ran");
				// the module is edited into text that cannot be imported, and the user grants that digest: the code that ran at the
				// first digest is not the profile in force any more
				yield* writeTree(dir, { "prof/checks.js": "export default (\n" });
				const broken = yield* resolve(pinnedGrant(dir, {}, "track"));
				const digest2 = broken._tag === "Loaded" ? broken.sources.digest : broken.sources?.digest;
				assert.isDefined(digest2);
				const second = yield* resolve(pinnedGrant(dir, { [KEY]: digest2 ?? "" }));
				assert.strictEqual(second._tag, "Refused");
				// control: under a tracked grant, which covers any text, the code that ran is still served as the last good profile
				const control = yield* resolve(pinnedGrant(dir, {}, "track"));
				assert.strictEqual(control._tag, "Loaded");
				assert.strictEqual(control._tag === "Loaded" ? control.profile.code : "none", "ran");
				assert.isDefined(control._tag === "Loaded" ? control.retained : undefined);
			}),
		).pipe(Effect.provide(resolverOver([]))),
	);

	it.effect("a grant removed between two reloads holds the next one, and the module is not imported again", () =>
		withDir("okfit-pinned-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const resolver = yield* ProfileResolver;
				const resolve = (grant: GrantLookup) =>
					resolver.resolveExternal({ path: "prof" }, scopeOf(dir, grant)).pipe(Effect.provide(PlainPlatform));
				yield* writeTree(dir, { "prof/okfit-profile.toml": manifest(), "prof/checks.js": module_(key) });
				assert.strictEqual(loaded(yield* resolve(pinnedGrant(dir, {}, "track"))).profile.code, "ran");
				const imports = loadsOf(key);
				yield* writeTree(dir, { "prof/checks.js": module_(key, "// edited after the grant was removed") });
				const removed = loaded(yield* resolve({ ...pinnedGrant(dir, {}), state: "absent" }));
				assert.strictEqual(removed.profile.code, "untrusted");
				assert.strictEqual(removed.heldReason, "ungranted");
				assert.strictEqual(loadsOf(key), imports);
			}),
		).pipe(Effect.provide(resolverOver([]))),
	);
});
