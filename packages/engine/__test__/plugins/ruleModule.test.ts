import { realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import { HostRestriction } from "../../src/config/hostRestriction.js";
import type { BundleSet } from "../../src/config/set.js";
import type { PluginResolver } from "../../src/plugins/resolver.js";
import { PluginResolver as Resolver } from "../../src/plugins/resolver.js";
import type { RuleModule } from "../../src/plugins/ruleModule.js";
import { withDir } from "../utils/git.js";
import { PlainPlatform } from "../utils/platform.js";
import { resolverOver } from "../utils/profiles.js";
import { loadsOf, oneRule, ruleRepo, throwing, twoRules, uniqueKey } from "../utils/ruleModules.js";
import { setAt, writeTree } from "../utils/set.js";

// A module of the project's own markdown rules is repository code: it goes through the gate the project's plugins go through.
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

/** Resolves the project of `files` on a host that says `held`, and hands `body` its set and how often the module ran. */
const over = (
	files: (key: string) => Readonly<Record<string, string>>,
	body: (set: BundleSet, loads: () => number, dir: string) => void,
	{ prepare = () => undefined, held }: { readonly prepare?: (dir: string) => void; readonly held?: string } = {},
) =>
	withDir("okfit-rules-", (dir) =>
		Effect.gen(function* () {
			const key = uniqueKey();
			yield* writeTree(dir, files(key));
			prepare(dir);
			const set = yield* setAt(dir).pipe(Effect.provideService(HostRestriction, { reason: () => held }));
			body(set, () => loadsOf(key), dir);
		}),
	);

const heldFor = (says: string) => (set: BundleSet, loads: () => number) => {
	const module = only(set);
	assert.strictEqual(module.state, "disallowed");
	assert.isUndefined(module.rules);
	assert.strictEqual(loads(), 0, "the module was imported");
	const [issue, ...rest] = rulesIssues(set);
	assert.lengthOf(rest, 0);
	assert.strictEqual(issue?.code, "markdown-rules-skipped");
	assert.include(issue?.message, 'the markdown rules "house" (rules/house.js) did not run');
	assert.include(issue?.message, says);
};

describe("a module of markdown rules that may not run is never imported", { timeout: 60_000 }, () => {
	it.effect("while load_plugins is false, even one that would throw", () =>
		over((key) => ruleRepo(throwing(key), { top: "load_plugins = false\n" }), heldFor("load_plugins is false in")),
	);
	it.effect("while the older allow_code is false", () =>
		over(
			(key) => ruleRepo(twoRules(key), { config: "[profiles]\nallow_code = false\n" }),
			heldFor("allow_code is false in"),
		),
	);
	it.effect("while the host holds code", () =>
		over((key) => ruleRepo(twoRules(key)), heldFor("the workspace is not trusted"), {
			held: "the workspace is not trusted",
		}),
	);
	it.effect("when no level of the config can switch a rule of it on: off costs nothing and says nothing", () =>
		over(
			(key) => ruleRepo(throwing(key), { levels: '[lint.markdown]\nno_trailing_spaces = "warn"\nno_foo = "off"\n' }),
			(set, loads) => {
				assert.strictEqual(only(set).state, "off");
				assert.lengthOf(rulesIssues(set), 0);
				assert.strictEqual(loads(), 0);
			},
		),
	);
});

describe("a module of markdown rules that the project's config names", { timeout: 60_000 }, () => {
	it.effect("loads its two rules once, under the digest of the text that was read", () =>
		over(
			(key) => ruleRepo(twoRules(key)),
			(set, loads, dir) => {
				const module = only(set);
				assert.strictEqual(module.state, "loaded");
				assert.deepStrictEqual(codesOf(module), ["markdown/no-bar", "markdown/no-foo"]);
				assert.strictEqual(module.source?.module, join(dir, KEY));
				assert.lengthOf(rulesIssues(set), 0);
				assert.strictEqual(loads(), 1);
			},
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
	it.effect("that throws on import is a finding, and the run goes on", () =>
		over((key) => ruleRepo(throwing(key)), refused("boom from the module", 1)),
	);
	it.effect("that is not there is a finding", () =>
		over((key) => ruleRepo(twoRules(key)), refused("rules/house.js", 0), { prepare: (dir) => rmSync(join(dir, KEY)) }),
	);
	it.effect("that a link takes out of the project is not read", () =>
		withDir("okfit-rules-out-", (outside) =>
			over((key) => ruleRepo(twoRules(key)), refused("rules/house.js", 0), {
				prepare: (dir) => {
					writeFileSync(join(outside, "x.js"), "globalThis.okfitEscaped = true;\n");
					rmSync(join(dir, KEY));
					symlinkSync(join(outside, "x.js"), join(dir, KEY));
				},
			}),
		),
	);
	it.effect("with the name of a built-in rule is refused, naming the module", () =>
		over((key) => ruleRepo(oneRule(key, "MD009")), refused("MD009", 1)),
	);
	it.effect("with a name another module took is refused, and the first stays in force", () =>
		over(
			(key) => ({
				...ruleRepo(oneRule(key, "no-foo"), {
					config: '[markdown.custom_rules.zed]\nmodule = "rules/zed.js"\nfiles = ["**/*.md"]\n',
				}),
				"rules/zed.js": oneRule(uniqueKey(), "NO-FOO"),
			}),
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

const load = (dir: string, digest: Layer.Layer<Digest.Digest> = PlainPlatform) =>
	Effect.gen(function* () {
		const resolver = yield* Resolver;
		return yield* resolver
			.resolveRules({ id: "house", module: KEY, files: ["**/*.md"], root: dir, taken: [] })
			.pipe(Effect.provide(digest), Effect.provide(PlainPlatform));
	});

describe("one resolver over several texts of a module", { timeout: 60_000 }, () => {
	const inDir = <A, E>(body: (dir: string) => Effect.Effect<A, E, PluginResolver>) =>
		withDir("okfit-rules-", body).pipe(Effect.provide(resolverOver([])));

	it.effect(
		"a module that changes while it loads is refused, although code of it ran, and none of its rules is used",
		() =>
			inDir((dir) =>
				Effect.gen(function* () {
					const [read, ran] = [uniqueKey(), uniqueKey()];
					yield* writeTree(dir, ruleRepo(twoRules(read)));
					const text = twoRules(read);
					const swap = swapping(text, () => writeFileSync(join(dir, KEY), twoRules(ran)));
					const module = yield* load(dir, swap);
					assert.strictEqual(loadsOf(ran), 1, "the swap did not reach the import");
					assert.strictEqual(module.state, "unloadable");
					assert.include(module.refusal, "changed while it was loading");
					assert.isUndefined(module.rules);
				}),
			),
	);

	it.effect("keeps the last good rules when a later text is refused, and says so", () =>
		inDir((dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, ruleRepo(twoRules(key)));
				assert.strictEqual((yield* load(dir)).state, "loaded");
				writeFileSync(join(dir, KEY), oneRule(key, "MD009"));
				const kept = yield* load(dir);
				assert.strictEqual(kept.state, "loaded");
				assert.deepStrictEqual(codesOf(kept), ["markdown/no-bar", "markdown/no-foo"]);
				assert.include(kept.refusal, "MD009");
			}),
		),
	);

	it.effect("a module that is missing is a source, one outside the project is not, and a new one loads", () =>
		inDir((dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, ruleRepo(twoRules(key)));
				rmSync(join(dir, KEY));
				const missing = yield* load(dir);
				assert.strictEqual(missing.state, "unloadable");
				assert.strictEqual(missing.source?.module, join(realpathSync(dir), KEY));
				assert.strictEqual(missing.source?.refusal, missing.refusal);
				symlinkSync(join(dir, "..", "okfit-not-there.js"), join(dir, KEY));
				assert.isUndefined((yield* load(dir)).source);
				rmSync(join(dir, KEY));
				writeFileSync(join(dir, KEY), twoRules(key));
				assert.strictEqual((yield* load(dir)).state, "loaded");
			}),
		),
	);

	it.effect("a module whose import failed is imported again once what it needs is there", () =>
		inDir((dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, ruleRepo(`import "./late.js";\n${twoRules(uniqueKey())}`));
				assert.strictEqual((yield* load(dir)).state, "unloadable");
				writeFileSync(join(dir, "rules", "late.js"), "export {};\n");
				assert.strictEqual((yield* load(dir)).state, "loaded");
			}),
		),
	);
});
