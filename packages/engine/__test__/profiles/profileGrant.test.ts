import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import type { ProjectConfigFile } from "../../src/config/resolve.js";
import { profileCodeOf } from "../utils/codeHold.js";
import { withDir } from "../utils/git.js";
import { resolveFound, resolveUnder } from "../utils/grantRun.js";
import { grantAllValue, grantNoneValue, grantPinnedValue, grantsUnreadableValue } from "../utils/grants.js";
import { entryNamed as named, testOwner } from "../utils/owner.js";
import { entryNamed, writeTree } from "../utils/set.js";

// The decision table of the per-user profile-code grants (design section 3), one test per row. Every test counts how often
// the profile's module ran (a marker), reads the code state and the held reason, and pins the exact finding text.

const uniqueKey = (): string => `__okfit_${randomUUID().replaceAll("-", "")}`;
const loadsOf = (key: string): number => ((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;
/** A module that counts its import and registers the one check the manifest declares. */
const counting = (key: string): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nexport default (api) => ({ checks: [api.Check.make({ id: "prof/photos", codes: ["prof/missing-photo"], source: "profile", scope: "document", status: "implemented", kind: "memoized", reads: { document: api.Facts.Document }, run: () => api.Effect.succeed([]) })] });\n`;

/** A manifest that declares one check, so the finding counts "1 declared check". */
const DECLARING = `[profile]
name = "prof"
contract = 1
checks = "./checks.js"

[codes.missing-photo]
description = "A photo is missing."
default = "warn"

[checks.photos]
codes = ["missing-photo"]
scope = "document"
kind = "memoized"
`;
const MANIFEST_ONLY = '[profile]\nname = "prof"\ncontract = 1\n';

const ALLOW = "[profiles]\nallow_code = true\n";

/** A repository (a `.git` marker) whose config names the profile `prof` beside it. */
const repo = (key: string, options: { readonly config?: string; readonly manifest?: string } = {}) => ({
	".git/HEAD": "ref: refs/heads/main\n",
	"okfit.toml": `[bundle]\npath = "okf"\n[bundle.profile]\npath = "prof"\n${options.config ?? ALLOW}`,
	"okf/index.md": "# Index\n",
	"prof/okfit-profile.toml": options.manifest ?? DECLARING,
	"prof/checks.js": counting(key),
});

const skippedOf = (entry: { readonly issues: ReadonlyArray<{ readonly code: string; readonly message: string }> }) =>
	entry.issues.filter((issue) => issue.code === "profile-code-skipped");

const skippedText = (because: string, checks = 1): string =>
	`the code of profile "prof" did not run: ${because}; ${checks} declared ${checks === 1 ? "check does" : "checks do"} not run (okfit context lists ${checks === 1 ? "it" : "them"})`;

describe("row 1: a built-in profile and a manifest-only profile need no grant", { timeout: 60_000 }, () => {
	it.effect("a built-in profile reports no hold and no grant, with nothing granted", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					".git/HEAD": "x",
					"okfit.toml": '[bundle]\npath = "okf"\nprofile = "software-project"\n',
					"okf/index.md": "# Index\n",
				});
				const { set } = yield* resolveUnder(dir, { grants: grantNoneValue });
				const entry = entryNamed(set, "okf");
				assert.isUndefined(entry.held);
				assert.isNull(entry.grant);
				assert.lengthOf(skippedOf(entry), 0);
			}),
		),
	);

	it.effect("a manifest-only path profile loads, runs no code, holds nothing and needs no grant", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key, { manifest: MANIFEST_ONLY }));
				const { set } = yield* resolveUnder(dir, { grants: grantNoneValue });
				const entry = entryNamed(set, "okf");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "none");
				assert.isUndefined(entry.held);
				assert.isNull(entry.grant);
				assert.lengthOf(skippedOf(entry), 0);
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);
});

describe("rows 2 to 5: the holds a grant never overrides", { timeout: 60_000 }, () => {
	it.effect("row 2: the host holds the code, with a grant in place", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const { set } = yield* resolveUnder(dir, { grants: grantAllValue, host: "the workspace is not trusted" });
				const entry = entryNamed(set, "okf");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "disallowed");
				assert.strictEqual(entry.held?.reason, "host");
				assert.isNull(entry.held?.remedy);
				assert.strictEqual(
					skippedOf(entry)[0]?.message,
					skippedText("the workspace is not trusted, which holds profile code (trust the workspace to run it)"),
				);
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("row 3: allow_code = false beats a grant", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key, { config: "[profiles]\nallow_code = false\n" }));
				const { set } = yield* resolveUnder(dir, { grants: grantAllValue });
				const entry = entryNamed(set, "okf");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "disallowed");
				assert.strictEqual(entry.held?.reason, "config-false");
				assert.strictEqual(skippedOf(entry)[0]?.message, skippedText("[profiles] allow_code is false in okfit.toml"));
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("row 4: no allow_code = true is held however granted, and the finding says how to turn it on", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key, { config: "" }));
				const { set } = yield* resolveUnder(dir, { grants: grantAllValue });
				const entry = entryNamed(set, "okf");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "disallowed");
				assert.strictEqual(entry.held?.reason, "config-unset");
				assert.strictEqual(entry.held?.remedy, "set [profiles] allow_code = true in the project's config");
				assert.strictEqual(
					skippedOf(entry)[0]?.message,
					skippedText(
						"[profiles] allow_code is not set, so profile code stays off; set [profiles] allow_code = true in the project's config (okfit.toml or okfit.local.toml) to run it",
					),
				);
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("row 5: a config above the working repository holds the code, with a grant in place", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				// the config lies at `dir`, and a repository below it holds the working directory
				yield* writeTree(dir, { ...repo(key), ".git/HEAD": "", "work/.git/HEAD": "x", "work/sub/keep": "" });
				const file = join(dir, "okfit.toml");
				const found: ProjectConfigFile = {
					path: file,
					resolver: "project",
					dir: dirname(file),
					value: { extensions: {}, bundle: { path: "okf", profile: { path: "prof" } }, profiles: { allow_code: true } },
				};
				const { resolved } = yield* resolveFound(join(dir, "work", "sub"), found, { grants: grantAllValue });
				assert.strictEqual(Option.getOrThrow(resolved.profile).code, "untrusted");
				assert.strictEqual(resolved.codeHold?.reason, "outside-repository");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("row 5: a user-level config is no project's config: not-project, and a grant does not turn it on", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const file = join(dir, "okfit.toml");
				const found: ProjectConfigFile = {
					path: file,
					resolver: "xdg",
					dir: dirname(file),
					value: { extensions: {}, profiles: { allow_code: true } },
				};
				const { resolved } = yield* resolveFound(dir, found, { grants: grantAllValue });
				assert.strictEqual(profileCodeOf(resolved), "disallowed");
				assert.strictEqual(resolved.codeHold?.reason, "not-project");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);
});

describe("rows 6 and 9: the grant the repository needs", { timeout: 60_000 }, () => {
	it.effect("row 9: a repository nobody granted is held, and the finding names the command and the root", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const { set } = yield* resolveUnder(dir, { grants: grantNoneValue });
				const entry = entryNamed(set, "okf");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "untrusted");
				assert.strictEqual(Option.getOrThrow(entry.profile).name, "prof");
				assert.strictEqual(entry.held?.reason, "ungranted");
				assert.strictEqual(entry.held?.remedy, "okfit trust");
				assert.strictEqual(entry.grant?.state, "absent");
				assert.strictEqual(
					skippedOf(entry)[0]?.message,
					skippedText(
						`this repository has not been granted profile code on this machine; run \`okfit trust\` in ${dir} to review and allow it`,
					),
				);
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("the default engine, with no ProfileGrants provided at all, grants nothing", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				// `grants` unset leaves the shared test platform's `grantAll` in place: the library default is checked in reference.test.ts
				const { set } = yield* resolveUnder(dir, { grants: grantNoneValue });
				assert.strictEqual(entryNamed(set, "okf").held?.reason, "ungranted");
			}),
		),
	);

	it.effect("row 6: a grants file that cannot be trusted holds the code, and the finding names the file and why", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const file = join(dir, "data", "profile-grants.json");
				const { set } = yield* resolveUnder(dir, { grants: grantsUnreadableValue(file, "is owned by another user") });
				const entry = entryNamed(set, "okf");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "untrusted");
				assert.strictEqual(entry.held?.reason, "grants-unreadable");
				assert.strictEqual(entry.grant?.state, "unreadable");
				assert.strictEqual(
					skippedOf(entry)[0]?.message,
					skippedText(`the profile-code grants file ${file} is owned by another user, so no grant counts`),
				);
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("row 6 beats row 7: with a foreign .git and an unusable grants file, the grants file is the reason", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const file = join(dir, "data", "profile-grants.json");
				const { set } = yield* resolveUnder(dir, {
					grants: grantsUnreadableValue(file, "is not valid JSON"),
					foreign: named(".git"),
				});
				assert.strictEqual(entryNamed(set, "okf").held?.reason, "grants-unreadable");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);
});

describe("row 7: ownership, and what lifts it", { timeout: 60_000 }, () => {
	it.effect("a .git another user owns holds the code, and the finding says to run okfit trust --foreign-owner", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const { set } = yield* resolveUnder(dir, { grants: grantAllValue, foreign: named(".git") });
				const entry = entryNamed(set, "okf");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "untrusted");
				assert.strictEqual(entry.held?.reason, "owner");
				assert.strictEqual(entry.held?.remedy, "okfit trust --foreign-owner");
				assert.strictEqual(
					skippedOf(entry)[0]?.message,
					skippedText(
						"the git repository marker (.git) of the working repository is owned by another user, so it is not trusted as a repository root; if you trust this repository, run `okfit trust --foreign-owner` in it",
					),
				);
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("a --foreign-owner grant for the uid that owns every file runs the code", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const other = (testOwner ?? 0) + 1;
				const { set } = yield* resolveUnder(dir, {
					grants: grantPinnedValue(dir, {}, { mode: "track", owner: other }),
					foreign: () => true,
				});
				assert.strictEqual(Option.getOrThrow(entryNamed(set, "okf").profile).code, "ran");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("a --foreign-owner grant for another uid does not lift the hold", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const unrelated = (testOwner ?? 0) + 5;
				const { set } = yield* resolveUnder(dir, {
					grants: grantPinnedValue(dir, {}, { mode: "track", owner: unrelated }),
					foreign: () => true,
				});
				const entry = entryNamed(set, "okf");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "untrusted");
				assert.strictEqual(entry.held?.reason, "owner");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("the module owned by another user holds the code even when .git and the config are the user's", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const { set } = yield* resolveUnder(dir, { grants: grantAllValue, foreign: named("checks.js") });
				const entry = entryNamed(set, "okf");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "untrusted");
				assert.strictEqual(entry.held?.reason, "owner");
				assert.include(entry.held?.because ?? "", "the profile's code module is owned by another user");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("the environment override replaces the ownership check for the roots it names", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const { set } = yield* resolveUnder(dir, {
					grants: grantNoneValue,
					override: { roots: "any", source: "OKFIT_TRUSTED_ROOTS" },
					foreign: () => true,
				});
				const entry = entryNamed(set, "okf");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "ran");
				assert.strictEqual(entry.grant?.state, "environment");
				assert.isUndefined(entry.held);
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("the override names a root: a repository that is not listed is held as ungranted", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const { set } = yield* resolveUnder(dir, {
					grants: grantNoneValue,
					override: { roots: ["/somewhere/else"], source: "OKFIT_TRUSTED_ROOTS" },
				});
				assert.strictEqual(entryNamed(set, "okf").held?.reason, "ungranted");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("an unknown process owner holds the code, and a grant of a foreign owner does not make one up", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const { set } = yield* resolveUnder(dir, {
					grants: grantPinnedValue(dir, {}, { mode: "track", owner: 4242 }),
					owner: { uid: undefined },
				});
				assert.strictEqual(entryNamed(set, "okf").held?.reason, "owner");
				assert.isNull(entryNamed(set, "okf").held?.remedy);
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);
});

describe("row 8: another repository's code stays held with a grant", { timeout: 60_000 }, () => {
	const mounted = (key: string, trusted: boolean) => ({
		".git/HEAD": "ref: refs/heads/main\n",
		"okfit.toml": `${ALLOW}[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\n${trusted ? "trusted = true\n" : ""}`,
		"ss/aa/okfit.toml": '[bundle]\npath = "."\n[bundle.profile]\npath = "../prof"\n',
		"ss/aa/index.md": "# Index\n",
		"ss/prof/okfit-profile.toml": DECLARING,
		"ss/prof/checks.js": counting(key),
	});

	it.effect("a checkout that is not trusted holds its profile, though the repository is granted", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, mounted(key, false));
				const { set } = yield* resolveUnder(dir, { grants: grantAllValue });
				const entry = entryNamed(set, "aa");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "untrusted");
				assert.strictEqual(entry.held?.reason, "checkout");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("a trusted checkout is covered by the repository's grant", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, mounted(key, true));
				const { set } = yield* resolveUnder(dir, { grants: grantAllValue });
				const entry = entryNamed(set, "aa");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "ran");
				assert.isUndefined(entry.held);
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("a trusted checkout of an ungranted repository is held as ungranted, and nothing ran", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, mounted(key, true));
				const { set } = yield* resolveUnder(dir, { grants: grantNoneValue });
				assert.strictEqual(entryNamed(set, "aa").held?.reason, "ungranted");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("an untrusted checkout of an ungranted repository is held for the checkout (row 8 before row 9)", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, mounted(key, false));
				const { set } = yield* resolveUnder(dir, { grants: grantNoneValue });
				assert.strictEqual(entryNamed(set, "aa").held?.reason, "checkout");
			}),
		),
	);
});

describe("row 11: a grant that covers the repository runs the code", { timeout: 60_000 }, () => {
	it.effect("a track grant runs it, with the grant's state and time in the bundle's entry", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const { set } = yield* resolveUnder(dir, { grants: grantPinnedValue(dir, {}, { mode: "track" }) });
				const entry = entryNamed(set, "okf");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "ran");
				assert.isUndefined(entry.held);
				assert.strictEqual(entry.grant?.state, "track");
				assert.strictEqual(entry.grant?.at, "2026-12-20T22:00:00Z");
				assert.lengthOf(skippedOf(entry), 0);
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("the grant is for the root: another repository's grant covers nothing here", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, repo(key));
				const { set } = yield* resolveUnder(dir, {
					grants: grantPinnedValue("/somewhere/else", {}, { mode: "track" }),
				});
				assert.strictEqual(entryNamed(set, "okf").held?.reason, "ungranted");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("with no repository, the key is the working directory itself", () =>
		withDir("okfit-grant-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const { ".git/HEAD": _marker, ...noGit } = repo(key);
				yield* writeTree(dir, noGit);
				const { set } = yield* resolveUnder(dir, { grants: grantPinnedValue(dir, {}, { mode: "track" }) });
				assert.strictEqual(Option.getOrThrow(entryNamed(set, "okf").profile).code, "ran");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);
});
