import { mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { readGrants } from "../../src/grants/store.js";
import { TrustError, applyTrust, planTrust } from "../../src/grants/trust.js";
import { TrustEnvelope, trustEnvelope } from "../../src/render/grants.js";
import { withDir } from "../utils/git.js";
import { resolveFound, resolveUnder } from "../utils/grantRun.js";
import { grantNoneValue, grantPinnedValue, grantsUnreadableValue } from "../utils/grants.js";
import { entryNamed as named, ownedByAnother, testOwner } from "../utils/owner.js";
import { PlainPlatform } from "../utils/platform.js";
import { loadsOf, oneRule, ruleRepo, uniqueKey } from "../utils/ruleModules.js";
import { entryNamed as bundleNamed, writeTree } from "../utils/set.js";

// What `okfit trust` plans and records, over a real temporary repository and the resolution under no grants.

const MANIFEST = '[profile]\nname = "prof"\ncontract = 1\nchecks = "./checks.js"\n';
const MODULE = "export default () => ({ checks: [] });\n";
const repo = (config = "[profiles]\nallow_code = true\n") => ({
	".git/HEAD": "ref: refs/heads/main\n",
	"okfit.toml": `[bundle]\npath = "okf"\n[bundle.profile]\npath = "prof"\n${config}`,
	"okf/index.md": "# Index\n",
	"prof/okfit-profile.toml": MANIFEST,
	"prof/checks.js": MODULE,
});

// A repository that mounts a trusted sibling directory holding a profile: that profile lies outside the repository root.
const outsideTree = (ownProfile: boolean) => ({
	"repo/.git/HEAD": "ref: refs/heads/main\n",
	"repo/okfit.toml": `[profiles]\nallow_code = true\n\n[bundle]\npath = "okf"\n${ownProfile ? '[bundle.profile]\npath = "prof"\n' : ""}\n[checkouts.sib]\nrepo = "o/n"\npath = "../sib"\nkind = "path"\nbundles = ["aa"]\ntrusted = true\n`,
	"repo/okf/index.md": "# Index\n",
	...(ownProfile ? { "repo/prof/okfit-profile.toml": MANIFEST, "repo/prof/checks.js": MODULE } : {}),
	"sib/aa/okfit.toml": '[bundle]\npath = "."\n[bundle.profile]\npath = "../prof"\n',
	"sib/aa/index.md": "# Index\n",
	"sib/prof/okfit-profile.toml": MANIFEST,
	"sib/prof/checks.js": MODULE,
});

const planOver = (
	dir: string,
	foreignOwner = false,
	foreign: (path: string) => boolean = () => false,
	grants = grantNoneValue,
) =>
	Effect.gen(function* () {
		const { resolved, set } = yield* resolveUnder(dir, { grants, foreign });
		return yield* planTrust({ resolved, set, foreignOwner, mode: "pinned", existing: [] }).pipe(
			ownedByAnother(foreign),
			Effect.provide(PlainPlatform),
		);
	});

describe("planTrust", { timeout: 60_000 }, () => {
	it.effect("names the repository, the profile's two files relative to it, and the digest the load read", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, repo());
				const plan = yield* planOver(dir);
				assert.strictEqual(plan.root, dir);
				assert.strictEqual(plan.owner, null);
				assert.lengthOf(plan.profiles, 1);
				const [profile] = plan.profiles;
				assert.strictEqual(profile?.manifest, "prof/okfit-profile.toml");
				assert.strictEqual(profile?.module, "prof/checks.js");
				assert.match(profile?.digest ?? "", /^[0-9a-f]{64}$/u);
				assert.deepStrictEqual(profile?.pin, { manifest: "prof/okfit-profile.toml", module: "prof/checks.js" });
				assert.strictEqual(profile?.bytes, MANIFEST.length + MODULE.length);
			}),
		),
	);

	it.effect("a manifest-only profile needs no grant: nothing is planned", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...repo(), "prof/okfit-profile.toml": '[profile]\nname = "prof"\ncontract = 1\n' });
				assert.lengthOf((yield* planOver(dir)).profiles, 0);
			}),
		),
	);

	it.effect("refuses when allow_code is not set: a grant never turns the switch on", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, repo(""));
				const failure = yield* Effect.flip(planOver(dir));
				assert.instanceOf(failure, TrustError);
				assert.strictEqual((failure as TrustError).reason, "blocked");
				assert.include((failure as TrustError).message, "[profiles] allow_code is not set");
			}),
		),
	);

	it.effect("over a grants file that cannot be trusted nothing is planned, and each bundle is skipped with why", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, repo());
				const plan = yield* planOver(dir, false, undefined, grantsUnreadableValue("/g/profiles.json", "is a link"));
				assert.deepStrictEqual(plan.profiles, []);
				assert.deepStrictEqual(plan.skipped, [
					{ bundle: "okf", because: "the profile-code grants file /g/profiles.json is a link, so no grant counts" },
				]);
			}),
		),
	);

	it.effect("over a grants file that cannot be trusted an ownership hold stays blocked, whatever flag is given", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, repo());
				for (const foreignOwner of [false, true]) {
					const failure = yield* Effect.flip(
						planOver(dir, foreignOwner, named(".git"), grantsUnreadableValue("/g/profiles.json", "is a link")),
					);
					assert.instanceOf(failure, TrustError);
					assert.strictEqual(failure.reason, "blocked");
					assert.strictEqual(
						failure.message,
						"profile code cannot be granted here: the profile-code grants file /g/profiles.json is a link, so no grant counts",
					);
				}
			}),
		),
	);

	it.effect("a user-level config is no project's: refused in the same words, whatever switch it sets", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, repo());
				const { resolved, set } = yield* resolveFound(
					dir,
					{ path: join(dir, "user.toml"), resolver: "xdg", value: { extensions: {}, profiles: { allow_code: true } } },
					{ grants: grantNoneValue },
				);
				assert.strictEqual(resolved.codeHold?.reason, "not-project");
				const failure = yield* Effect.flip(
					planTrust({ resolved, set, foreignOwner: false, mode: "pinned", existing: [] }).pipe(
						Effect.provide(PlainPlatform),
					),
				);
				assert.strictEqual(
					failure.message,
					"profile code is off here, so there is nothing to grant: [profiles] allow_code is not set in the project's config",
				);
			}),
		),
	);

	it.effect(
		"a .git that is a link is a hold trust cannot lift: refused with the hold's own words, nothing planned",
		() =>
			withDir("okfit-trust-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { ...repo(), "gitdir/HEAD": "ref: refs/heads/main\n" });
					yield* Effect.promise(async () => {
						await mkdir(join(dir, "gitdir"), { recursive: true });
						await rm(join(dir, ".git"), { recursive: true, force: true });
						await symlink(join(dir, "gitdir"), join(dir, ".git"));
					});
					const { resolved } = yield* resolveUnder(dir, { grants: grantNoneValue });
					assert.strictEqual(resolved.codeHold?.reason, "repository-marker");
					assert.isNull(resolved.codeHold?.remedy);
					const failure = yield* Effect.flip(planOver(dir));
					assert.instanceOf(failure, TrustError);
					assert.strictEqual((failure as TrustError).reason, "blocked");
					assert.include((failure as TrustError).message, "is a link or cannot be inspected");
				}),
			),
	);

	it.effect("a profile that fails to load is listed under skipped with why, and is not planned", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...repo(),
					"prof/okfit-profile.toml": '[profile]\nname = "Not A Name"\ncontract = 1\n',
				});
				const plan = yield* planOver(dir);
				assert.lengthOf(plan.profiles, 0);
				assert.lengthOf(plan.skipped, 1);
				assert.include(plan.skipped[0]?.because ?? "", "did not load");
			}),
		),
	);

	it.effect(
		"a profile in a nested repository no checkout declares stays held after a grant, so it is skipped, not pinned",
		() =>
			withDir("okfit-trust-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						".git/HEAD": "ref: refs/heads/main\n",
						".gitignore": "clone/\n",
						"okfit.toml":
							'[profiles]\nallow_code = true\n\n[bundle]\npath = "okf"\n\n[bundles.clone]\npath = "clone"\n',
						"okf/index.md": "# Index\n",
						"clone/.git/HEAD": "ref: refs/heads/main\n",
						"clone/okfit.toml": '[bundle]\npath = "."\n\n[bundle.profile]\npath = "prof"\n',
						"clone/index.md": "# Index\n",
						"clone/prof/okfit-profile.toml": MANIFEST,
						"clone/prof/checks.js": MODULE,
					});
					const plan = yield* planOver(dir);
					assert.lengthOf(plan.profiles, 0);
					assert.lengthOf(plan.skipped, 1);
					assert.include(plan.skipped[0]?.because ?? "", "nested git repository");
				}),
			),
	);

	it.effect(
		"a profile that lies outside the repository cannot be pinned: it is skipped with why, and carries no path",
		() =>
			withDir("okfit-trust-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, outsideTree(true));
					const plan = yield* planOver(join(dir, "repo"));
					assert.deepStrictEqual(
						plan.profiles.map((profile) => profile.manifest),
						["prof/okfit-profile.toml"],
					);
					assert.lengthOf(plan.skipped, 1);
					assert.strictEqual(plan.skipped[0]?.bundle, "aa");
					assert.include(plan.skipped[0]?.because ?? "", "outside the repository");
					assert.include(plan.skipped[0]?.because ?? "", "--track");
					assert.notInclude(JSON.stringify(plan.skipped), dir);
				}),
			),
	);

	it.effect(
		"a local overlay another user owns needs --foreign-owner, which records that uid, and then the code runs",
		() =>
			withDir("okfit-trust-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { ...repo(), "okfit.local.toml": "# local\n" });
					const foreign = named("okfit.local.toml");
					const failure = yield* Effect.flip(planOver(dir, false, foreign));
					assert.instanceOf(failure, TrustError);
					assert.strictEqual((failure as TrustError).reason, "owner");
					const plan = yield* planOver(dir, true, foreign);
					assert.strictEqual(plan.owner, (testOwner ?? 0) + 1);
					// What the plan recorded is what a later run needs: with that owner granted, the code runs.
					const { set } = yield* resolveUnder(dir, {
						grants: grantPinnedValue(dir, {}, { mode: "track", owner: plan.owner }),
						foreign,
					});
					assert.strictEqual(Option.getOrThrow(bundleNamed(set, "okf").profile).code, "ran");
				}),
			),
	);

	it.effect("a mounted bundle's own okfit.toml another user owns needs --foreign-owner too", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					".git/HEAD": "ref: refs/heads/main\n",
					"okfit.toml": `[profiles]\nallow_code = true\n\n[bundle]\npath = "okf"\n\n[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\ntrusted = true\n`,
					"okf/index.md": "# Index\n",
					"ss/aa/okfit.toml": '[bundle]\npath = "."\n[bundle.profile]\npath = "../prof"\n',
					"ss/aa/index.md": "# Index\n",
					"ss/prof/okfit-profile.toml": MANIFEST,
					"ss/prof/checks.js": MODULE,
				});
				const foreign = (path: string) => path.endsWith("/ss/aa/okfit.toml");
				const failure = yield* Effect.flip(planOver(dir, false, foreign));
				assert.instanceOf(failure, TrustError);
				assert.strictEqual((failure as TrustError).reason, "owner");
				const plan = yield* planOver(dir, true, foreign);
				assert.strictEqual(plan.owner, (testOwner ?? 0) + 1);
				const { set } = yield* resolveUnder(dir, {
					grants: grantPinnedValue(dir, {}, { mode: "track", owner: plan.owner }),
					foreign,
				});
				assert.strictEqual(Option.getOrThrow(bundleNamed(set, "aa").profile).code, "ran");
			}),
		),
	);

	it.effect("a pinned grant with nothing pinnable and nothing kept is refused, nothing written", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, outsideTree(false));
				const failure = yield* Effect.flip(planOver(join(dir, "repo")));
				assert.instanceOf(failure, TrustError);
				assert.strictEqual((failure as TrustError).reason, "blocked");
				assert.include((failure as TrustError).message, "--track");
			}),
		),
	);

	it.effect("--track still plans a profile outside the repository (it is the only grant that covers it)", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, outsideTree(false));
				const { resolved, set } = yield* resolveUnder(join(dir, "repo"), { grants: grantNoneValue });
				const plan = yield* planTrust({ resolved, set, foreignOwner: false, mode: "track", existing: [] }).pipe(
					Effect.provide(PlainPlatform),
				);
				assert.lengthOf(plan.profiles, 1);
				assert.isNull(plan.profiles[0]?.pin);
				assert.notInclude(plan.profiles[0]?.manifest ?? "", dir);
				assert.strictEqual(plan.profiles[0]?.manifest, "../sib/prof/okfit-profile.toml");
			}),
		),
	);

	it.effect(
		"the envelope of a --track plan says which profiles are pinned: the one outside the repository is not",
		() =>
			withDir("okfit-trust-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, outsideTree(true));
					const { resolved, set } = yield* resolveUnder(join(dir, "repo"), { grants: grantNoneValue });
					const plan = yield* planTrust({ resolved, set, foreignOwner: false, mode: "track", existing: [] }).pipe(
						Effect.provide(PlainPlatform),
					);
					const envelope = trustEnvelope({
						okfitVersion: "0.0.0",
						command: "trust",
						root: plan.root,
						action: "dry-run",
						mode: "track",
						profiles: plan.profiles,
					});
					assert.deepStrictEqual(envelope.profiles.map(({ manifest, pinned }) => [manifest, pinned]).sort(), [
						["../sib/prof/okfit-profile.toml", false],
						["prof/okfit-profile.toml", true],
					]);
					assert.deepStrictEqual(Schema.decodeUnknownSync(TrustEnvelope)(envelope), envelope);
				}),
			),
	);

	it.effect("files of another user need --foreign-owner, which records that one uid", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, repo());
				const failure = yield* Effect.flip(planOver(dir, false, named(".git")));
				assert.instanceOf(failure, TrustError);
				assert.strictEqual((failure as TrustError).reason, "owner");
				assert.include((failure as TrustError).message, "run `okfit trust --foreign-owner` in it");
				const plan = yield* planOver(dir, true, named(".git"));
				assert.strictEqual(plan.owner, (testOwner ?? 0) + 1);
			}),
		),
	);

	it.effect(
		"applyTrust records the grant, a second identical one is unchanged, and a pinned grant lists the digests",
		() =>
			withDir("okfit-trust-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, repo());
					const plan = yield* planOver(dir);
					const file = join(dir, "data", "profile-grants.json");
					const first = yield* applyTrust(file, plan, "pinned").pipe(Effect.provide(PlainPlatform));
					assert.strictEqual(first.outcome, "recorded");
					const again = yield* applyTrust(file, plan, "pinned").pipe(Effect.provide(PlainPlatform));
					// the time differs, so only the shape is judged here: the store keeps the first time on an identical grant
					assert.strictEqual(again.outcome, "unchanged");
					const read = yield* readGrants(file).pipe(Effect.provide(PlainPlatform));
					assert.strictEqual(read._tag, "Read");
					if (read._tag === "Read") {
						assert.strictEqual(read.file.grants[0]?.root, dir);
						assert.strictEqual(read.file.grants[0]?.profiles[0]?.digest, plan.profiles[0]?.digest);
					}
				}),
			),
	);

	it.effect("a grant that a later run would not count fails loudly after the write, naming why", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, repo());
				const plan = yield* planOver(dir);
				// A root spelled through a link is recorded as spelled, and a later run looks the real path up: it finds no grant.
				yield* Effect.promise(() => symlink(dir, `${dir}-link`));
				const failure = yield* Effect.flip(
					applyTrust(join(dir, "data", "profile-grants.json"), { ...plan, root: `${dir}-link` }, "pinned").pipe(
						Effect.provide(PlainPlatform),
					),
				);
				assert.instanceOf(failure, TrustError);
				assert.strictEqual((failure as TrustError).reason, "unusable");
				assert.include((failure as TrustError).message, "would not count");
			}),
		),
	);

	it.effect("a grant that would not lift the hold fails loudly and is taken back, whatever the plan judged", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, repo());
				const plan = yield* planOver(dir);
				const file = join(dir, "data", "profile-grants.json");
				// Something the plan did not see: by the time the grant is written the project's config is another user's file.
				const failure = yield* Effect.flip(
					applyTrust(file, plan, "pinned").pipe(ownedByAnother(named("okfit.toml")), Effect.provide(PlainPlatform)),
				);
				assert.instanceOf(failure, TrustError);
				assert.strictEqual((failure as TrustError).reason, "blocked");
				assert.include((failure as TrustError).message, "would not let this repository's profile code run");
				assert.include((failure as TrustError).message, "okfit.toml is owned by another user");
				const read = yield* readGrants(file).pipe(Effect.provide(PlainPlatform));
				assert.strictEqual(read._tag === "Read" ? read.file.grants.length : 0, 0);
			}),
		),
	);

	it.effect("when the grant is taken back the root's earlier grant is the one that stays", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, repo());
				const plan = yield* planOver(dir);
				const file = join(dir, "data", "profile-grants.json");
				yield* applyTrust(file, plan, "pinned").pipe(Effect.provide(PlainPlatform));
				const failure = yield* Effect.flip(
					applyTrust(file, plan, "track").pipe(ownedByAnother(named("okfit.toml")), Effect.provide(PlainPlatform)),
				);
				assert.strictEqual((failure as TrustError).reason, "blocked");
				const read = yield* readGrants(file).pipe(Effect.provide(PlainPlatform));
				assert.strictEqual(read._tag === "Read" ? read.file.grants[0]?.mode : undefined, "pinned");
				assert.strictEqual(read._tag === "Read" ? read.file.grants[0]?.profiles.length : undefined, 1);
			}),
		),
	);
});

describe("a module of markdown rules", { timeout: 60_000 }, () => {
	it.effect("is planned, listed by path and digest, recorded like a profile, and never imported while it is", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const text = oneRule(key, "no-foo");
				yield* writeTree(dir, ruleRepo(text));
				const plan = yield* planOver(dir);
				const [module, ...rest] = plan.profiles;
				assert.lengthOf(rest, 0);
				assert.deepInclude(module, {
					kind: "markdown-rules",
					bundle: "",
					name: "house",
					manifest: "rules/house.js",
					module: "rules/house.js",
					pin: { manifest: "rules/house.js", module: "rules/house.js" },
					bytes: text.length,
				});
				assert.include(plan.judged.ownedFiles, join(dir, "rules/house.js"));
				const file = join(dir, "data", "profile-grants.json");
				yield* applyTrust(file, plan, "pinned").pipe(Effect.provide(PlainPlatform));
				const read = yield* readGrants(file).pipe(Effect.provide(PlainPlatform));
				const pins = read._tag === "Read" ? (read.file.grants[0]?.profiles ?? []) : [];
				assert.deepStrictEqual(
					pins.map(({ manifest, digest }) => [manifest, digest]),
					[["rules/house.js", module?.digest ?? ""]],
				);
				assert.strictEqual(loadsOf(key), 0);
				const seams = { grants: grantPinnedValue(dir, { [pins[0]?.manifest ?? ""]: pins[0]?.digest ?? "" }) };
				const { set } = yield* resolveUnder(dir, seams);
				assert.strictEqual(set.ruleModules?.[0]?.state, "loaded");
			}),
		),
	);

	it.effect("that cannot be read is left out, with why", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, ruleRepo(""));
				yield* Effect.promise(() => rm(join(dir, "rules/house.js")));
				const plan = yield* planOver(dir);
				assert.lengthOf(plan.profiles, 0);
				assert.strictEqual(plan.skipped[0]?.bundle, "");
				assert.include(plan.skipped[0]?.because, 'markdown rules "house": the module did not load');
			}),
		),
	);
});
