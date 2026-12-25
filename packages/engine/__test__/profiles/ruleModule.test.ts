import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import type { BundleSet } from "../../src/config/set.js";
import type { GrantLookup } from "../../src/grants/reference.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import type { RuleModule } from "../../src/profiles/ruleModule.js";
import { withDir } from "../utils/git.js";
import type { Seams } from "../utils/grantRun.js";
import { resolveUnder } from "../utils/grantRun.js";
import { grantAllValue, grantNoneValue, grantPinnedValue, pinnedGrant, trackedGrant } from "../utils/grants.js";
import { entryNamed as named, testOwner } from "../utils/owner.js";
import { PlainPlatform } from "../utils/platform.js";
import { resolverOver } from "../utils/profiles.js";
import { loadsOf, oneRule, ruleRepo, throwing, twoRules, uniqueKey } from "../utils/ruleModules.js";
import { writeTree } from "../utils/set.js";

// A module of the project's own markdown rules is repository code: it goes through the gate a profile's code goes through.
// Each test counts how often the module ran, so "never imported" is measured, not read off a status.

const KEY = "rules/house.js";
const rulesIssues = (set: BundleSet) => set.issues.filter(({ code }) => code.startsWith("markdown-rules-"));
const only = (set: BundleSet): RuleModule => {
	const [module, ...rest] = set.ruleModules ?? [];
	assert.lengthOf(rest, 0);
	if (module === undefined) throw new Error("the set has no rule module");
	return module;
};
const codesOf = (module: RuleModule) => module.rules?.rules.map(({ code }) => code);

/** Resolves the project of `files` under `seams` and hands `body` its set and how often the module ran. */
const over = (
	files: (key: string) => Readonly<Record<string, string>>,
	seams: Seams | ((dir: string) => Seams),
	body: (set: BundleSet, loads: () => number, dir: string, key: string) => Effect.Effect<void> | void,
	prepare: (dir: string) => void = () => undefined,
) =>
	withDir("okfit-rules-", (dir) =>
		Effect.gen(function* () {
			const key = uniqueKey();
			yield* writeTree(dir, files(key));
			prepare(dir);
			const { set } = yield* resolveUnder(dir, typeof seams === "function" ? seams(dir) : seams);
			yield* body(set, () => loadsOf(key), dir, key) ?? Effect.void;
		}),
	);

const heldFor = (state: RuleModule["state"], reason: string, says: string) => (set: BundleSet, loads: () => number) => {
	const module = only(set);
	assert.strictEqual(module.state, state);
	assert.strictEqual(module.held?.reason, reason);
	assert.isUndefined(module.rules);
	assert.strictEqual(loads(), 0, "the module was imported");
	const [issue, ...rest] = rulesIssues(set);
	assert.lengthOf(rest, 0);
	assert.strictEqual(issue?.code, "markdown-rules-skipped");
	assert.include(issue?.message, 'the markdown rules "house" (rules/house.js) did not run');
	assert.include(issue?.message, says);
};

describe("a module of markdown rules that may not run is never imported", { timeout: 60_000 }, () => {
	it.effect("while allow_code is not set, whatever is granted, even one that would throw", () =>
		over(
			(key) => ruleRepo(throwing(key), { allow: "" }),
			{ grants: grantAllValue },
			heldFor("disallowed", "config-unset", "[profiles] allow_code is not set"),
		),
	);
	it.effect("while allow_code is false", () =>
		over(
			(key) => ruleRepo(twoRules(key), { allow: "[profiles]\nallow_code = false\n" }),
			{ grants: grantAllValue },
			heldFor("disallowed", "config-false", "allow_code"),
		),
	);
	it.effect("while the host holds code", () =>
		over(
			(key) => ruleRepo(twoRules(key)),
			{ grants: grantAllValue, host: "the workspace is not trusted" },
			heldFor("disallowed", "host", "the workspace is not trusted"),
		),
	);
	it.effect("with no grant, and the finding names what the user runs", () =>
		over(
			(key) => ruleRepo(twoRules(key)),
			{ grants: grantNoneValue },
			heldFor("untrusted", "ungranted", "to review and allow it"),
		),
	);
	it.effect("when the file is not the one that was granted", () =>
		over(
			(key) => ruleRepo(twoRules(key)),
			(dir) => ({ grants: grantPinnedValue(dir, { [KEY]: "0".repeat(64) }) }),
			heldFor("untrusted", "grant-stale", 'markdown rules "house" changed since you granted it'),
		),
	);
	it.effect("when the grant covers other code only", () =>
		over(
			(key) => ruleRepo(twoRules(key)),
			(dir) => ({ grants: grantPinnedValue(dir, { "prof/okfit-profile.toml": "0".repeat(64) }) }),
			heldFor("untrusted", "grant-stale", 'markdown rules "house" is not among the code you granted'),
		),
	);
	it.effect("when another user owns it", () =>
		over(
			(key) => ruleRepo(twoRules(key)),
			{ grants: grantAllValue, foreign: named("house.js") },
			heldFor("untrusted", "owner", "owned by another user"),
		),
	);
	it.effect("in a repository of its own that no checkout declares", () =>
		over(
			(key) => ({ ...ruleRepo(twoRules(key)), "rules/.git/HEAD": "ref: refs/heads/main\n" }),
			{ grants: grantAllValue },
			heldFor("untrusted", "nested-repository", "nested git repository"),
		),
	);
	const checkout = (trusted: boolean) =>
		`[checkouts.shared]\nrepo = "o/n"\npath = "rules"\nkind = "path"\nbundles = ["none"]\n${trusted ? "trusted = true\n" : ""}`;
	it.effect("in a declared checkout that is not trusted", () =>
		over(
			(key) => ({ ...ruleRepo(twoRules(key), { config: checkout(false) }), "rules/.git/HEAD": "x" }),
			{ grants: grantAllValue },
			heldFor("untrusted", "checkout", "trusted"),
		),
	);
	it.effect("and one in a trusted checkout runs once the grant covers it too", () =>
		over(
			(key) => ({ ...ruleRepo(twoRules(key), { config: checkout(true) }), "rules/.git/HEAD": "x" }),
			{ grants: grantAllValue },
			(set, loads) => {
				assert.strictEqual(only(set).state, "loaded");
				assert.strictEqual(loads(), 1);
			},
		),
	);
	it.effect("when no level of the config can switch a rule of it on: off costs nothing and says nothing", () =>
		over(
			(key) => ruleRepo(throwing(key), { levels: '[lint.markdown]\nno_trailing_spaces = "warn"\nno_foo = "off"\n' }),
			{ grants: grantAllValue },
			(set, loads) => {
				assert.strictEqual(only(set).state, "off");
				assert.lengthOf(rulesIssues(set), 0);
				assert.strictEqual(loads(), 0);
			},
		),
	);
});

describe("a module of markdown rules that is granted", { timeout: 60_000 }, () => {
	it.effect("loads its two rules once, under the digest of the text that was read", () =>
		over(
			(key) => ruleRepo(twoRules(key)),
			{ grants: grantAllValue },
			(set, loads, dir) => {
				const module = only(set);
				assert.strictEqual(module.state, "loaded");
				assert.deepStrictEqual(codesOf(module), ["markdown/no-bar", "markdown/no-foo"]);
				assert.strictEqual(module.source?.manifest, join(dir, KEY));
				assert.lengthOf(rulesIssues(set), 0);
				assert.strictEqual(loads(), 1);
			},
		),
	);

	it.effect("runs under a pinned grant of its text, and is held once the file is edited", () =>
		over(
			(key) => ruleRepo(twoRules(key)),
			{ grants: grantNoneValue },
			(held, loads, dir, key) =>
				Effect.gen(function* () {
					const seams = { grants: grantPinnedValue(dir, { [KEY]: only(held).source?.digest ?? "" }) };
					assert.strictEqual(only((yield* resolveUnder(dir, seams).pipe(Effect.orDie)).set).state, "loaded");
					assert.strictEqual(loads(), 1);
					writeFileSync(join(dir, KEY), `${twoRules(key)}// edited\n`);
					const { set } = yield* resolveUnder(dir, seams).pipe(Effect.orDie);
					assert.strictEqual(only(set).held?.reason, "grant-stale");
					assert.strictEqual(loads(), 1, "the edited module was imported");
				}),
		),
	);

	const refused = (says: string, runs: number) => (set: BundleSet, loads: () => number, dir: string) => {
		const module = only(set);
		assert.strictEqual(module.state, "unloadable");
		assert.strictEqual(loads(), runs);
		const [issue] = rulesIssues(set);
		assert.strictEqual(issue?.code, "markdown-rules-unloadable");
		assert.strictEqual(issue?.severity, "error");
		assert.include(issue?.message, says);
		assert.include(issue?.message, "none of its rules run");
		assert.notInclude(issue?.message, dir);
	};
	const granted = { grants: grantAllValue };
	it.effect("that throws on import is a finding, and the run goes on", () =>
		over((key) => ruleRepo(throwing(key)), granted, refused("boom from the module", 1)),
	);
	it.effect("that is not there is a finding", () =>
		over(
			(key) => ruleRepo(twoRules(key)),
			granted,
			refused("rules/house.js", 0),
			(dir) => rmSync(join(dir, KEY)),
		),
	);
	it.effect("that a link takes out of the project is not read", () =>
		withDir("okfit-rules-out-", (outside) =>
			over(
				(key) => ruleRepo(twoRules(key)),
				granted,
				refused("rules/house.js", 0),
				(dir) => {
					writeFileSync(join(outside, "x.js"), "globalThis.okfitEscaped = true;\n");
					rmSync(join(dir, KEY));
					symlinkSync(join(outside, "x.js"), join(dir, KEY));
				},
			),
		),
	);
	it.effect("with the name of a built-in rule is refused, naming the module", () =>
		over((key) => ruleRepo(oneRule(key, "MD009")), granted, refused("MD009", 1)),
	);
	it.effect("with a name another module took is refused, and the first stays in force", () =>
		over(
			(key) => ({
				...ruleRepo(oneRule(key, "no-foo"), {
					config: '[markdown.custom_rules.zed]\nmodule = "rules/zed.js"\nfiles = ["**/*.md"]\n',
				}),
				"rules/zed.js": oneRule(uniqueKey(), "NO-FOO"),
			}),
			granted,
			(set) => {
				assert.deepStrictEqual(
					set.ruleModules?.map(({ id, state }) => [id, state]),
					[
						["house", "loaded"],
						["zed", "unloadable"],
					],
				);
				assert.include(rulesIssues(set)[0]?.message, '"house"');
			},
		),
	);
});

/** A `Digest` that runs `swap` once, right after it hashes `text`: between the digest and the import. */
const swapping = (text: string, swap: () => void): Layer.Layer<Digest.Digest> =>
	Layer.effect(
		Digest.Digest,
		Digest.Digest.use((digest) => {
			let done = false;
			return Effect.succeed({
				...digest,
				digestHex: (algorithm: Digest.Algorithm, data: Uint8Array) =>
					Effect.tap(digest.digestHex(algorithm, data), () =>
						Effect.sync(() => {
							if (done || new TextDecoder().decode(data) !== text) return;
							done = true;
							swap();
						}),
					),
			});
		}),
	).pipe(Layer.provide(PlainPlatform));

const load = (dir: string, grant: GrantLookup, digest: Layer.Layer<Digest.Digest> = PlainPlatform) =>
	Effect.gen(function* () {
		const resolver = yield* ProfileResolver;
		return yield* resolver
			.resolveRules({
				id: "house",
				module: KEY,
				files: ["**/*.md"],
				root: dir,
				owner: testOwner,
				grant,
				gate: () => Effect.succeed(undefined),
				taken: [],
			})
			.pipe(Effect.provide(digest), Effect.provide(PlainPlatform));
	});

describe("one resolver over several texts of a module", { timeout: 60_000 }, () => {
	const inDir = <A, E>(body: (dir: string) => Effect.Effect<A, E, ProfileResolver>) =>
		withDir("okfit-rules-", body).pipe(Effect.provide(resolverOver([])));

	it.effect(
		"a module that changes while it loads is held, although code of it ran, and none of its rules is used",
		() =>
			inDir((dir) =>
				Effect.gen(function* () {
					const [read, ran] = [uniqueKey(), uniqueKey()];
					yield* writeTree(dir, ruleRepo(twoRules(read)));
					const text = twoRules(read);
					const digest = (yield* load(dir, { ...pinnedGrant(dir, {}), state: "absent" })).source?.digest ?? "";
					const swap = swapping(text, () => writeFileSync(join(dir, KEY), twoRules(ran)));
					const module = yield* load(dir, pinnedGrant(dir, { [KEY]: digest }), swap);
					assert.strictEqual(loadsOf(ran), 1, "the swap did not reach the import");
					assert.strictEqual(module.state, "untrusted");
					assert.strictEqual(module.held?.reason, "changed-while-loading");
					assert.include(
						module.held?.because,
						'the code module of markdown rules "house" changed while it was loading',
					);
					assert.isUndefined(module.rules);
				}),
			),
	);

	it.effect("keeps the last good rules when a later text is refused, and says so", () =>
		inDir((dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, ruleRepo(twoRules(key)));
				assert.strictEqual((yield* load(dir, trackedGrant(dir))).state, "loaded");
				writeFileSync(join(dir, KEY), oneRule(key, "MD009"));
				const kept = yield* load(dir, trackedGrant(dir));
				assert.strictEqual(kept.state, "loaded");
				assert.deepStrictEqual(codesOf(kept), ["markdown/no-bar", "markdown/no-foo"]);
				assert.include(kept.refusal, "MD009");
			}),
		),
	);

	it.effect("keeps nothing once the grant no longer covers the text the rules came from", () =>
		inDir((dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, ruleRepo(twoRules(key)));
				yield* load(dir, trackedGrant(dir));
				const bad = oneRule(key, "MD009");
				writeFileSync(join(dir, KEY), bad);
				const digest = (yield* load(dir, { ...pinnedGrant(dir, {}), state: "absent" })).source?.digest ?? "";
				const module = yield* load(dir, pinnedGrant(dir, { [KEY]: digest }));
				assert.strictEqual(module.state, "unloadable");
				assert.isUndefined(module.rules);
			}),
		),
	);
});
