import { randomUUID } from "node:crypto";
import { cp, mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import type { Diagnostic } from "@okfit/core";
import { OkfitConfig } from "@okfit/core";
import { GitHistory } from "@okfit/profiles";
import { DateTime, Duration, Effect, Layer, Option } from "effect";
import { NO_PROFILE_PROSE } from "../../src/config/prose.js";
import { selectBundles } from "../../src/config/set.js";
import type { ExternalOutcome, ProfileRefusal, ProfileScope, ProfileSpec } from "../../src/profiles/external.js";
import { MAX_MANIFEST_BYTES, MAX_MODULE_BYTES, PROFILE_IMPORT_TIMEOUT } from "../../src/profiles/external.js";
import type { LoadedProfile } from "../../src/profiles/load.js";
import type { ProfileResolverShape } from "../../src/profiles/resolver.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import { describeProfile } from "../../src/render/context.js";
import { diagnosticsOf, runSet } from "../../src/validate/runSet.js";
import { withDir } from "../utils/git.js";
import { trackedGrant } from "../utils/grants.js";
import { testOwner } from "../utils/owner.js";
import { PlainPlatform, TestPlatform } from "../utils/platform.js";
import { resolverOver } from "../utils/profiles.js";
import { entryNamed, setAt, writeTree } from "../utils/set.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "profiles");
const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));
const now = DateTime.makeUnsafe("2026-09-05T00:00:00Z");

const RECIPE = "---\ntype: Recipe\ntitle: Lasagna\ndescription: Layers.\nstatus: stable\n---\n\n# Lasagna\n\nLayers.\n";
const INDEX = "# Index\n";

/** Copies the fixture directory `name` of `fixtures/profiles` to `to` under `dir`. */
const copyFixture = (dir: string, name: string, to: string) =>
	Effect.promise(async () => {
		await mkdir(join(dir, to), { recursive: true });
		await cp(join(FIXTURES, name), join(dir, to), { recursive: true });
	});

/** A project's config naming `profile`, with profile code switched on: the module of a path or package profile runs only then. */
const CONFIG = (profile: string): string =>
	`[profiles]\nallow_code = true\n\n[bundle]\npath = "okf"\n\n[bundle.profile]\n${profile}\n`;

/** The diagnostics, sorted into one list, of validating the whole set of the project at `dir`. */
const validateProject = (dir: string) =>
	Effect.gen(function* () {
		const set = yield* setAt(dir);
		const bundles = yield* selectBundles(set, Option.none());
		const result = yield* runSet({ set, bundles, now, tier: "edit" });
		return result.runs.flatMap((run) =>
			Option.isSome(run.result)
				? [...run.result.value.report.lint, ...run.result.value.profileDiagnostics]
				: diagnosticsOf(run),
		);
	}).pipe(Effect.provide(platform));

const codes = (found: ReadonlyArray<Diagnostic>): ReadonlyArray<string> => found.map((d) => d.code);

describe("a profile named by path", { timeout: 60_000 }, () => {
	it.effect("a bundle naming { path } reports the fixture's recipes/missing-photo", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				yield* copyFixture(dir, "recipes", "profiles/recipes");
				yield* writeTree(dir, {
					"okfit.toml": CONFIG('path = "profiles/recipes"'),
					"okf/index.md": INDEX,
					"okf/lasagna.md": RECIPE,
				});
				const found = yield* validateProject(dir);
				assert.include(codes(found), "recipes/missing-photo");
				// control: no other path finding, no refusal
				assert.notInclude(codes(found), "profile-unloadable");
			}),
		),
	);

	it.effect(
		"the same bundle with a contract-2 manifest reports profile-contract-unsupported and validates against the defaults",
		() =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					yield* copyFixture(dir, "recipes", "profiles/recipes");
					const manifest = join(dir, "profiles/recipes/okfit-profile.toml");
					yield* Effect.promise(async () => {
						const { readFile } = await import("node:fs/promises");
						await writeFile(manifest, (await readFile(manifest, "utf8")).replace("contract = 1", "contract = 2"));
					});
					yield* writeTree(dir, {
						"okfit.toml": CONFIG('path = "profiles/recipes"'),
						"okf/index.md": INDEX,
						"okf/lasagna.md": RECIPE,
					});
					const found = yield* validateProject(dir);
					assert.include(codes(found), "profile-contract-unsupported");
					assert.notInclude(codes(found), "recipes/missing-photo");
					const refusal = found.find((d) => d.code === "profile-contract-unsupported");
					assert.strictEqual(refusal?.file, join(dir, "okfit.toml"));
					assert.include(refusal?.message ?? "", "contract 2");
				}),
			),
	);

	it.effect(
		"a newer contract whose [profile] table this okfit cannot read is still profile-contract-unsupported, and its code is never imported",
		() =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					yield* copyFixture(dir, "recipes", "profiles/recipes");
					const manifest = join(dir, "profiles/recipes/okfit-profile.toml");
					yield* Effect.promise(async () => {
						const { readFile } = await import("node:fs/promises");
						const text = (await readFile(manifest, "utf8")).replace("contract = 1", "contract = 2");
						await writeFile(
							manifest,
							`${text.replace(/checks = "[^"]*"/u, 'checks = ["./checks.js"]')}\n[from_the_future]\nkey = 1\n`,
						);
					});
					yield* writeTree(dir, {
						"okfit.toml": CONFIG('path = "profiles/recipes"'),
						"okf/index.md": INDEX,
						"okf/lasagna.md": RECIPE,
					});
					const found = yield* validateProject(dir);
					assert.include(codes(found), "profile-contract-unsupported");
					assert.notInclude(codes(found), "profile-unloadable");
					assert.notInclude(codes(found), "recipes/missing-photo");
				}),
			),
	);
});

// ---- the resolver, called directly -------------------------------------------------------------------------------

/** One fresh resolver (no built-ins), so a test that loads twice shares one cache and no test shares another's. */
const freshResolver = ProfileResolver.use(Effect.succeed).pipe(Effect.provide(resolverOver([])));

const load = (resolver: ProfileResolverShape, spec: ProfileSpec, scope: ProfileScope) =>
	resolver.resolveExternal(spec, scope).pipe(Effect.provide(PlainPlatform));

/** The scope of a project at `root` that owns its profiles' code. */
const owned = (root: string): ProfileScope => ({
	projectRoot: root,
	confineRoot: root,
	code: "run",
	owner: testOwner,
	grant: trackedGrant(root),
});

const refusalOf = (outcome: ExternalOutcome): ProfileRefusal => {
	if (outcome._tag !== "Refused") throw new Error("expected a refusal, got a loaded profile");
	return outcome.refusal;
};

const profileOf = (outcome: ExternalOutcome): LoadedProfile => {
	if (outcome._tag !== "Loaded") throw new Error(`expected a profile, got: ${outcome.refusal.message}`);
	return outcome.profile;
};

/** A code module that counts its own evaluations under `key` on `globalThis` and returns no checks. */
const countingModule = (key: string, extra = ""): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\n${extra}\nexport default () => ({ checks: [] });\n`;

const loadsOf = (key: string): number => ((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;

/** A manifest of a profile named `name` with the module `checks` (no declared checks), at contract 1. */
const manifestOf = (name: string, checks: string | undefined): string =>
	`[profile]\nname = "${name}"\ncontract = 1\n${checks === undefined ? "" : `checks = "${checks}"\n`}`;

const uniqueKey = (): string => `__okfit_${randomUUID().replaceAll("-", "")}`;

const ESC = String.fromCodePoint(0x1b);
const RLO = String.fromCodePoint(0x202e);
/** Whether `text` holds a control character or a bidi override: nothing a person reads should. */
const hasHidden = (text: string): boolean => /[\p{Cc}\u202a-\u202e\u2066-\u2069\u200b-\u200f]/u.test(text);

describe("where a path profile may resolve", { timeout: 60_000 }, () => {
	const world = (dir: string) =>
		Effect.gen(function* () {
			const project = join(dir, "project");
			yield* writeTree(dir, {
				"outside/okfit-profile.toml": manifestOf("outside", "./checks.js"),
				"outside/checks.js": countingModule("__okfit_outside_never"),
				"project/p/okfit-profile.toml": manifestOf("inside", undefined),
				"project/x.js": "export default () => ({ checks: [] });\n",
			});
			return { project, outside: join(dir, "outside") };
		});

	it.effect("a directory inside the project loads, and so does the manifest file itself", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const { project } = yield* world(dir);
				const resolver = yield* freshResolver;
				const viaDirectory = profileOf(yield* load(resolver, { path: "p" }, owned(project)));
				assert.strictEqual(viaDirectory.name, "inside");
				assert.strictEqual(viaDirectory.origin, "path");
				assert.strictEqual(viaDirectory.path, "p");
				const viaFile = profileOf(yield* load(resolver, { path: "p/okfit-profile.toml" }, owned(project)));
				assert.strictEqual(viaFile.name, "inside");
				// `..` that stays inside the project is allowed
				assert.strictEqual(profileOf(yield* load(resolver, { path: "p/../p" }, owned(project))).name, "inside");
			}),
		),
	);

	it.effect(
		"a path that climbs out, an absolute path and an empty one are refused, and the message holds no absolute path",
		() =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					const { project, outside } = yield* world(dir);
					const resolver = yield* freshResolver;
					for (const [path, expected] of [
						["../outside", "outside the repository"],
						[outside, "relative to the project root"],
						["", "relative to the project root"],
					] as const) {
						const refusal = refusalOf(yield* load(resolver, { path }, owned(project)));
						assert.strictEqual(refusal.code, "profile-unloadable", path);
						assert.include(refusal.message, expected, path);
						assert.notInclude(refusal.message, dir, path);
					}
					assert.strictEqual(loadsOf("__okfit_outside_never"), 0);
				}),
			),
	);

	it.effect(
		"a link out of the project is refused whether it is the profile directory, its manifest or its module",
		() =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					const { project, outside } = yield* world(dir);
					yield* Effect.promise(async () => {
						await symlink(outside, join(project, "linked"));
						await mkdir(join(project, "q"));
						await symlink(join(outside, "okfit-profile.toml"), join(project, "q/okfit-profile.toml"));
						await mkdir(join(project, "r"));
						await writeFile(join(project, "r/okfit-profile.toml"), manifestOf("rr", "./checks.js"));
						await symlink(join(outside, "checks.js"), join(project, "r/checks.js"));
					});
					const resolver = yield* freshResolver;
					for (const path of ["linked", "q", "r"]) {
						const refusal = refusalOf(yield* load(resolver, { path }, owned(project)));
						assert.strictEqual(refusal.code, "profile-unloadable", path);
						assert.include(refusal.message, "outside the repository", path);
						assert.notInclude(refusal.message, dir, path);
					}
					// the module behind the link was never imported
					assert.strictEqual(loadsOf("__okfit_outside_never"), 0);
				}),
			),
	);

	it.effect("a module named outside the manifest's directory, or by an absolute path, is refused", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const { project } = yield* world(dir);
				yield* writeTree(project, {
					"up/okfit-profile.toml": manifestOf("up", "../x.js"),
					"abs/okfit-profile.toml": manifestOf("abs", join(project, "x.js")),
				});
				const resolver = yield* freshResolver;
				const up = refusalOf(yield* load(resolver, { path: "up" }, owned(project)));
				assert.include(up.message, "the code module resolves outside the repository");
				const abs = refusalOf(yield* load(resolver, { path: "abs" }, owned(project)));
				assert.include(abs.message, "relative to the manifest");
				assert.notInclude(abs.message, dir);
			}),
		),
	);

	it.effect("a missing path, a path with no manifest and a hostile path are refused with the path cleaned", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const { project } = yield* world(dir);
				yield* writeTree(project, { "empty/keep.txt": "x" });
				const resolver = yield* freshResolver;
				const missing = refusalOf(yield* load(resolver, { path: "nope" }, owned(project)));
				assert.include(missing.message, "no such path");
				const noManifest = refusalOf(yield* load(resolver, { path: "empty" }, owned(project)));
				assert.strictEqual(noManifest.code, "profile-unloadable");
				const hostile = refusalOf(yield* load(resolver, { path: `no${ESC}[31m${RLO}pe\nline` }, owned(project)));
				assert.isFalse(hasHidden(hostile.message), JSON.stringify(hostile.message));
				assert.notInclude(hostile.message, "\n");
			}),
		),
	);
});

describe("what a profile manifest may be", { timeout: 60_000 }, () => {
	const at = (dir: string, files: Readonly<Record<string, string>>) =>
		Effect.gen(function* () {
			yield* writeTree(dir, files);
			return yield* freshResolver;
		});

	it.effect("a manifest over the size bound is refused before it is parsed", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const resolver = yield* at(dir, {
					"big/okfit-profile.toml": `${manifestOf("big", undefined)}# ${"x".repeat(MAX_MANIFEST_BYTES)}\n`,
				});
				const refusal = refusalOf(yield* load(resolver, { path: "big" }, owned(dir)));
				assert.include(refusal.message, `larger than ${MAX_MANIFEST_BYTES} bytes`);
			}),
		),
	);

	it.effect("a manifest that is not TOML, or does not decode, or has an unknown key, is profile-unloadable", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const resolver = yield* at(dir, {
					"toml/okfit-profile.toml": "[profile\nname = 1",
					"decode/okfit-profile.toml": '[profile]\nname = "Not A Name"\ncontract = 1\n',
					"unknown/okfit-profile.toml": `${manifestOf("unknown", undefined)}\n[surprise]\nx = 1\n`,
				});
				for (const path of ["toml", "decode", "unknown"]) {
					const refusal = refusalOf(yield* load(resolver, { path }, owned(dir)));
					assert.strictEqual(refusal.code, "profile-unloadable", path);
					assert.notInclude(refusal.message, dir, path);
					assert.isFalse(hasHidden(refusal.message), path);
				}
				const unknown = refusalOf(yield* load(resolver, { path: "unknown" }, owned(dir)));
				assert.include(unknown.message, "surprise");
			}),
		),
	);

	it.effect("a manifest with a hostile key or value is refused with every text cleaned, never raw", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const resolver = yield* at(dir, {
					"hostile/okfit-profile.toml": `${manifestOf("hostile", undefined)}\n["sur${"\\u001b"}[31m${"\\u202e"}prise"]\nx = 1\n`,
				});
				const refusal = refusalOf(yield* load(resolver, { path: "hostile" }, owned(dir)));
				assert.strictEqual(refusal.code, "profile-unloadable");
				assert.isFalse(hasHidden(refusal.message), JSON.stringify(refusal.message));
			}),
		),
	);

	it.effect(
		"a contract this okfit does not support is profile-contract-unsupported and names both contracts, without reading the module",
		() =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					const resolver = yield* at(dir, {
						"c2/okfit-profile.toml": manifestOf("c2", "./checks.js").replace("contract = 1", "contract = 2"),
						"c2/checks.js": countingModule(key),
					});
					const refusal = refusalOf(yield* load(resolver, { path: "c2" }, owned(dir)));
					assert.strictEqual(refusal.code, "profile-contract-unsupported");
					assert.include(refusal.message, "contract 2");
					assert.include(refusal.message, "supports 1");
					assert.strictEqual(loadsOf(key), 0);
				}),
			),
	);
});

describe("a profile's code module is loaded totally", { timeout: 60_000 }, () => {
	/** Loads the profile `body` (a code module) is the module of, and returns the refusal or the loaded profile. */
	const loadModule = (dir: string, body: string, manifest = manifestOf("mod", "./checks.js")) =>
		Effect.gen(function* () {
			yield* writeTree(dir, { "m/okfit-profile.toml": manifest, "m/checks.js": body });
			const resolver = yield* freshResolver;
			return yield* load(resolver, { path: "m" }, owned(dir));
		});

	it.effect("a module that throws on import is a finding with the message cleaned and no absolute path", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const refusal = refusalOf(
					yield* loadModule(
						dir,
						`throw new Error("boom\\u001b[31m\\u202e at /Users/someone/secret/home.txt and ${"${"}import.meta.url}\\nnext line");\nexport default () => ({ checks: [] });\n`,
					),
				);
				assert.strictEqual(refusal.code, "profile-unloadable");
				assert.include(refusal.message, "boom");
				assert.isFalse(hasHidden(refusal.message), JSON.stringify(refusal.message));
				assert.notInclude(refusal.message, "/Users/someone");
				assert.notInclude(refusal.message, dir);
				assert.notInclude(refusal.message, "file://");
			}),
		),
	);

	it.effect(
		"a module with a syntax error, with no default function, whose register throws or returns the wrong shape is a finding",
		() =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					const cases: ReadonlyArray<readonly [string, string, string]> = [
						["export default (", "syntax", "importing the code module threw"],
						["export default 5;", "not a function", "no default export that is a function"],
						[
							`export default () => { throw new Error("nope\\u001b[31m"); };`,
							"register throws",
							"register threw: nope",
						],
						["export default () => undefined;", "returns nothing", "register did not return"],
						["export default () => ({ checks: 3 });", "checks not a list", "register did not return"],
						["export default () => ({ checks: [{ id: 5, codes: [] }] });", "check without a string id", "no string id"],
					];
					for (const [body, label, expected] of cases) {
						const refusal = refusalOf(yield* loadModule(dir, `${body}\n// ${label}\n`));
						assert.strictEqual(refusal.code, "profile-unloadable", label);
						assert.include(refusal.message, expected, label);
						assert.isFalse(hasHidden(refusal.message), label);
					}
				}),
			),
	);

	it.effect("a module that mutates the api it is given is refused: the api is frozen", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const refusal = refusalOf(
					yield* loadModule(dir, "export default (api) => { api.contract = 99; return { checks: [] }; };\n"),
				);
				assert.include(refusal.message, "register threw");
				assert.include(refusal.message, "read only");
			}),
		),
	);

	it.effect("a module that registers a check twice, or one the manifest does not declare, is refused", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const make = (id: string): string =>
					`api.Check.make({ id: "${id}", codes: ["mod/missing-photo"], source: "profile", scope: "document", status: "implemented", kind: "memoized", reads: { document: api.Facts.Document }, run: () => api.Effect.succeed([]) })`;
				const manifest = `${manifestOf("mod", "./checks.js")}\n[codes.missing-photo]\ndescription = "x"\ndefault = "warn"\n\n[checks.photos]\ncodes = ["missing-photo"]\nscope = "document"\nkind = "memoized"\n`;
				const twice = refusalOf(
					yield* loadModule(
						dir,
						`export default (api) => ({ checks: [${make("mod/photos")}, ${make("mod/photos")}] });\n`,
						manifest,
					),
				);
				assert.include(twice.message, "is registered twice");
				const undeclared = refusalOf(
					yield* loadModule(
						dir,
						`export default (api) => ({ checks: [${make("mod/photos")}, ${make("mod/extra")}] });\n// 2\n`,
						manifest,
					),
				);
				assert.include(undeclared.message, "not declared in [checks]");
				// control: the right module loads
				const fine = profileOf(
					yield* loadModule(dir, `export default (api) => ({ checks: [${make("mod/photos")}] });\n// 3\n`, manifest),
				);
				assert.strictEqual(fine.code, "ran");
				assert.deepStrictEqual(
					fine.checks.map((check) => check.id),
					["mod/photos"],
				);
			}),
		),
	);

	// `it.live`: `it.effect` runs on a test clock, on which the bound never elapses.
	it.live(
		"a module that never resolves is abandoned at the named bound and reported",
		() =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					const refusal = refusalOf(
						yield* loadModule(dir, "await new Promise(() => {});\nexport default () => ({ checks: [] });\n"),
					);
					assert.strictEqual(refusal.code, "profile-unloadable");
					assert.include(
						refusal.message,
						`did not finish importing within ${Duration.toSeconds(PROFILE_IMPORT_TIMEOUT)} seconds`,
					);
				}),
			),
		20_000,
	);

	it.effect("a module is loaded as TypeScript from a .ts file outside node_modules", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				yield* copyFixture(dir, "recipes", "profiles/recipes");
				const resolver = yield* freshResolver;
				const viaJs = profileOf(yield* load(resolver, { path: "profiles/recipes" }, owned(dir)));
				const viaTs = profileOf(yield* load(resolver, { path: "profiles/recipes/ts" }, owned(dir)));
				for (const profile of [viaJs, viaTs]) {
					assert.strictEqual(profile.code, "ran");
					assert.deepStrictEqual(
						profile.checks.map((check) => check.id),
						["recipes/photos"],
					);
				}
				assert.isAtLeast((globalThis as { __okfitRecipesTsLoads?: number }).__okfitRecipesTsLoads ?? 0, 1);
			}),
		),
	);
});

describe("a hostile module's answer is read defensively", { timeout: 60_000 }, () => {
	const loadModule = (dir: string, body: string) =>
		Effect.gen(function* () {
			yield* writeTree(dir, { "m/okfit-profile.toml": manifestOf("mod", "./checks.js"), "m/checks.js": body });
			const resolver = yield* freshResolver;
			return yield* load(resolver, { path: "m" }, owned(dir));
		});

	const shapes: ReadonlyArray<readonly [string, string]> = [
		[
			"a getter on checks that throws",
			'export default () => ({ get checks() { throw new Error("getter boom at /Users/someone/x.js"); } });',
		],
		[
			"a Proxy whose every read throws",
			'export default () => new Proxy({}, { get() { throw new Error("proxy boom"); } });',
		],
		["a revoked Proxy", "const r = Proxy.revocable({}, {}); r.revoke(); export default () => r.proxy;"],
		[
			"a check whose id getter throws",
			'export default () => ({ checks: [{ get id() { throw new Error("id boom"); } }] });',
		],
		[
			"a check whose codes getter throws",
			'export default () => ({ checks: [{ id: "mod/x", get codes() { throw new Error("codes boom"); } }] });',
		],
		[
			"a checks array that is a Proxy",
			'export default () => ({ checks: new Proxy([], { get() { throw new Error("array boom"); } }) });',
		],
		[
			"a check that is a Proxy",
			'export default () => ({ checks: [new Proxy({}, { ownKeys() { throw new Error("keys boom"); }, get() { throw new Error("get boom"); } })] });',
		],
		["a thrown value with no text form", "export default () => { throw Object.create(null); };"],
		[
			"a thrown Error whose message getter throws",
			'export default () => { const e = new Error("x"); Object.defineProperty(e, "message", { get() { throw new Error("nested"); } }); throw e; };',
		],
	];

	for (const [label, body] of shapes) {
		it.effect(`${label} is one cleaned profile-unloadable finding, never a defect, a stack or an absolute path`, () =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					const refusal = refusalOf(yield* loadModule(dir, `${body}\n// ${label}\n`));
					assert.strictEqual(refusal.code, "profile-unloadable", label);
					assert.isFalse(hasHidden(refusal.message), JSON.stringify(refusal.message));
					assert.notInclude(refusal.message, dir, label);
					assert.notInclude(refusal.message, "/Users/someone", label);
					assert.isFalse(/\bat\s.*:\d+/u.test(refusal.message), `a stack frame: ${refusal.message}`);
				}),
			),
		);
	}

	it.effect("a home path with non-ASCII letters in a thrown message leaves no tail of it", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const refusal = refusalOf(
					yield* loadModule(
						dir,
						`export default () => { throw new Error("boom at /Users/jos\u00e9/\u00fcber/secret.txt and C:\\\\Users\\\\\u00e9l\\\\x"); };\n`,
					),
				);
				assert.include(refusal.message, "boom");
				assert.notInclude(refusal.message, "jos");
				assert.notInclude(refusal.message, "\u00fcber");
				assert.notInclude(refusal.message, "secret.txt");
				assert.notInclude(refusal.message, "\u00e9l");
			}),
		),
	);

	it.effect("a module whose answer reads differently the second time is read once", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const manifest = `${manifestOf("mod", "./checks.js")}\n[codes.missing-photo]\ndescription = "x"\ndefault = "warn"\n\n[checks.photos]\ncodes = ["missing-photo"]\nscope = "document"\nkind = "memoized"\n`;
				yield* writeTree(dir, {
					"m/okfit-profile.toml": manifest,
					"m/checks.js": `export default (api) => {
	const check = api.Check.make({ id: "mod/photos", codes: ["mod/missing-photo"], source: "profile", scope: "document", status: "implemented", kind: "memoized", reads: { document: api.Facts.Document }, run: () => api.Effect.succeed([]) });
	let reads = 0;
	return { checks: [new Proxy(check, { get(target, key) { if (key === "id") { reads += 1; if (reads > 1) throw new Error("second read"); } return target[key]; } })] };
};
`,
				});
				const resolver = yield* freshResolver;
				const profile = profileOf(yield* load(resolver, { path: "m" }, owned(dir)));
				// the loaded check is a plain snapshot: reading it again never reaches the module's object
				assert.strictEqual(profile.checks[0]?.id, "mod/photos");
				assert.strictEqual(profile.checks[0]?.id, "mod/photos");
			}),
		),
	);
});

describe("a manifest is judged before its module is imported", { timeout: 60_000 }, () => {
	it.effect("a manifest that does not decode never runs the module's top-level code", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, {
					"unknown/okfit-profile.toml": `${manifestOf("unknown", "./checks.js")}\n[surprise]\nx = 1\n`,
					"unknown/checks.js": countingModule(key, "// unknown key"),
					"invalid/okfit-profile.toml": '[profile]\nname = "Not A Name"\ncontract = 1\nchecks = "./checks.js"\n',
					"invalid/checks.js": countingModule(key, "// invalid name"),
					// a module that would throw on import: the finding must be the manifest's, not the import's
					"throws/okfit-profile.toml": `${manifestOf("throws", "./checks.js")}\n[surprise]\nx = 1\n`,
					"throws/checks.js": 'throw new Error("module ran");\nexport default () => ({ checks: [] });\n',
				});
				const resolver = yield* freshResolver;
				for (const path of ["unknown", "invalid", "throws"]) {
					const refusal = refusalOf(yield* load(resolver, { path }, owned(dir)));
					assert.strictEqual(refusal.code, "profile-unloadable", path);
					assert.notInclude(refusal.message, "module ran", path);
					assert.notInclude(refusal.message, "importing the code module", path);
				}
				assert.strictEqual(loadsOf(key), 0);
				// control: the same module under a manifest that decodes is imported
				yield* writeTree(dir, {
					"fine/okfit-profile.toml": manifestOf("fine", "./checks.js"),
					"fine/checks.js": countingModule(key),
				});
				profileOf(yield* load(resolver, { path: "fine" }, owned(dir)));
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);
});

describe("a result is kept per code trust, whichever is asked first", { timeout: 60_000 }, () => {
	it.effect("a profile that ran is not handed to a request whose code may not run, and the reverse", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, {
					"p/okfit-profile.toml": manifestOf("order", "./checks.js"),
					"p/checks.js": countingModule(key),
				});
				const resolver = yield* freshResolver;
				const ran = profileOf(yield* load(resolver, { path: "p" }, owned(dir)));
				assert.strictEqual(ran.code, "ran");
				assert.strictEqual(loadsOf(key), 1);
				// the same manifest and revision, now asked by a request whose code may not run
				const held = profileOf(yield* load(resolver, { path: "p" }, { ...owned(dir), code: "untrusted" }));
				assert.strictEqual(held.code, "untrusted");
				assert.deepStrictEqual(held.checks, []);
				assert.notStrictEqual(held, ran);
				assert.strictEqual(loadsOf(key), 1);
				// and the first answer is still the one a request that may run gets
				assert.strictEqual(profileOf(yield* load(resolver, { path: "p" }, owned(dir))), ran);
			}),
		),
	);

	it.effect("a profile held first is not handed to a request whose code may run", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, {
					"p/okfit-profile.toml": manifestOf("order2", "./checks.js"),
					"p/checks.js": countingModule(key),
				});
				const resolver = yield* freshResolver;
				const held = profileOf(yield* load(resolver, { path: "p" }, { ...owned(dir), code: "untrusted" }));
				assert.strictEqual(held.code, "untrusted");
				assert.strictEqual(loadsOf(key), 0);
				const ran = profileOf(yield* load(resolver, { path: "p" }, owned(dir)));
				assert.strictEqual(ran.code, "ran");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);
});

describe("what a profile path may name, and what its failures may say", { timeout: 60_000 }, () => {
	const SECRET = "sk-live-ABCDEF123456";
	const everything = (refusal: ProfileRefusal): string => `${refusal.code} ${refusal.message}`;

	it.effect("a file that is not okfit-profile.toml is refused before it is read, so its content is never echoed", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"secret.env": `API_TOKEN = ${SECRET} and more\n`,
					"d/keep.txt": "x",
				});
				yield* Effect.promise(async () => {
					await mkdir(join(dir, "linked"));
					await symlink(join(dir, "secret.env"), join(dir, "linked/okfit-profile.toml"));
				});
				const resolver = yield* freshResolver;
				for (const path of ["secret.env", "linked", "linked/okfit-profile.toml", "d"]) {
					const refusal = refusalOf(yield* load(resolver, { path }, owned(dir)));
					assert.strictEqual(refusal.code, "profile-unloadable", path);
					assert.notInclude(everything(refusal), SECRET, path);
					assert.notInclude(everything(refusal), "API_TOKEN", path);
				}
				const file = refusalOf(yield* load(resolver, { path: "secret.env" }, owned(dir)));
				assert.include(file.message, "okfit-profile.toml");
			}),
		),
	);

	it.effect("a manifest that is not valid TOML says where, never what", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "bad/okfit-profile.toml": `API_TOKEN = ${SECRET} and more\n` });
				const resolver = yield* freshResolver;
				const refusal = refusalOf(yield* load(resolver, { path: "bad" }, owned(dir)));
				assert.strictEqual(refusal.code, "profile-unloadable");
				assert.include(refusal.message, "not valid TOML");
				assert.match(refusal.message, /InvalidValue at 1:13/u);
				assert.notInclude(everything(refusal), SECRET);
				assert.notInclude(everything(refusal), "API_TOKEN");
			}),
		),
	);

	it.effect("a manifest whose value is a secret and does not decode does not echo the value", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"bad/okfit-profile.toml": `[profile]\nname = "${SECRET}"\ncontract = 1\n`,
				});
				const resolver = yield* freshResolver;
				const refusal = refusalOf(yield* load(resolver, { path: "bad" }, owned(dir)));
				assert.strictEqual(refusal.code, "profile-unloadable");
				assert.notInclude(everything(refusal), SECRET);
			}),
		),
	);

	it.effect("a package.json that is not JSON says nothing of its content", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "node_modules/leaky/package.json": `{ "token": ${SECRET} and more` });
				const resolver = yield* freshResolver;
				const refusal = refusalOf(yield* load(resolver, { package: "leaky" }, owned(dir)));
				assert.strictEqual(refusal.code, "profile-unloadable");
				assert.notInclude(everything(refusal), SECRET);
				assert.notInclude(everything(refusal), "token");
			}),
		),
	);

	it.effect("a package.json that is missing, too large, not JSON or not UTF-8 is refused with that reason", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const named = JSON.stringify({ name: "p", okfit: { profile: "./okfit-profile.toml" } });
				yield* writeTree(dir, {
					"node_modules/missing/README.md": "",
					"node_modules/large/package.json": named + " ".repeat(MAX_MODULE_BYTES),
					"node_modules/broken/package.json": "{",
				});
				const latin1 = join(dir, "node_modules", "latin1");
				yield* Effect.promise(async () => {
					await mkdir(latin1);
					await writeFile(join(latin1, "package.json"), Buffer.from(named.replace('"p"', '"Jos\u00e9"'), "latin1"));
				});
				const resolver = yield* freshResolver;
				for (const [name, reason] of [
					["missing", "its package.json could not be read (missing)"],
					["large", `its package.json is larger than ${MAX_MODULE_BYTES} bytes`],
					["broken", "its package.json is not valid JSON in UTF-8"],
					["latin1", "its package.json is not valid JSON in UTF-8"],
				] as const) {
					const refusal = refusalOf(yield* load(resolver, { package: name }, owned(dir)));
					assert.strictEqual(refusal.code, "profile-unloadable", name);
					assert.include(refusal.message, reason, name);
					assert.notInclude(refusal.message, dir, name);
				}
			}),
		),
	);

	it.effect("a package whose package.json names a file that is not okfit-profile.toml is refused unread", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"node_modules/named/package.json": JSON.stringify({ name: "named", okfit: { profile: "./secret.env" } }),
					"node_modules/named/secret.env": `API_TOKEN = ${SECRET}\n`,
				});
				const resolver = yield* freshResolver;
				const refusal = refusalOf(yield* load(resolver, { package: "named" }, owned(dir)));
				assert.strictEqual(refusal.code, "profile-unloadable");
				assert.notInclude(everything(refusal), SECRET);
				assert.include(refusal.message, "okfit-profile.toml");
			}),
		),
	);
});

describe("a loaded profile is kept per revision", { timeout: 60_000 }, () => {
	it.effect(
		"an unchanged profile is imported once however many bundles name it, and two bundles share one frozen value",
		() =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(dir, {
						"p/okfit-profile.toml": manifestOf("shared", "./checks.js"),
						"p/checks.js": countingModule(key),
					});
					const resolver = yield* freshResolver;
					const first = profileOf(yield* load(resolver, { path: "p" }, owned(dir)));
					const second = profileOf(yield* load(resolver, { path: "p/../p" }, owned(dir)));
					assert.strictEqual(loadsOf(key), 1);
					assert.strictEqual(first, second);
					// a second resolver is another process's cache: the module is not evaluated again either, the URL is the same
					assert.isTrue(Object.isFrozen(first));
					assert.isTrue(Object.isFrozen(first.manifest));
					assert.isTrue(Object.isFrozen(first.config));
					assert.isTrue(Object.isFrozen(first.checks));
					assert.throws(() => {
						(first.manifest.profile as { name: string }).name = "changed";
					});
					assert.strictEqual(second.manifest.profile.name, "shared");
				}),
			),
	);

	it.effect("a changed module is imported again, and a changed manifest alone is a new revision too", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, {
					"p/okfit-profile.toml": manifestOf("changing", "./checks.js"),
					"p/checks.js": countingModule(key, "// one"),
				});
				const resolver = yield* freshResolver;
				const before = profileOf(yield* load(resolver, { path: "p" }, owned(dir)));
				assert.strictEqual(loadsOf(key), 1);
				yield* writeTree(dir, { "p/checks.js": countingModule(key, "// two") });
				const after = profileOf(yield* load(resolver, { path: "p" }, owned(dir)));
				assert.strictEqual(loadsOf(key), 2);
				assert.notStrictEqual(before, after);
				// the same text again is the revision already held
				profileOf(yield* load(resolver, { path: "p" }, owned(dir)));
				assert.strictEqual(loadsOf(key), 2);
				// control: the manifest alone changes the revision; the module text is the same so Node serves it from its cache
				yield* writeTree(dir, { "p/okfit-profile.toml": `${manifestOf("changing", "./checks.js")}version = "2"\n` });
				const reread = profileOf(yield* load(resolver, { path: "p" }, owned(dir)));
				assert.strictEqual(reread.manifest.profile.version, "2");
			}),
		),
	);

	it.effect("a manifest keeps only its current revision: an older one is loaded again when it comes back", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const textOne = countingModule(key, "// one");
				yield* writeTree(dir, {
					"p/okfit-profile.toml": manifestOf("evicted", "./checks.js"),
					"p/checks.js": textOne,
				});
				const resolver = yield* freshResolver;
				const one = profileOf(yield* load(resolver, { path: "p" }, owned(dir)));
				assert.strictEqual(profileOf(yield* load(resolver, { path: "p" }, owned(dir))), one);
				yield* writeTree(dir, { "p/checks.js": countingModule(key, "// two") });
				profileOf(yield* load(resolver, { path: "p" }, owned(dir)));
				yield* writeTree(dir, { "p/checks.js": textOne });
				// the first revision was evicted when the second was asked for: it is a new value, though Node serves its module from cache
				const again = profileOf(yield* load(resolver, { path: "p" }, owned(dir)));
				assert.notStrictEqual(again, one);
				assert.strictEqual(loadsOf(key), 2);
			}),
		),
	);

	it.effect("a profile whose code may not run loads its manifest and never imports the module", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, {
					"p/okfit-profile.toml": `${manifestOf("held", "./checks.js")}\n[codes.missing-photo]\ndescription = "x"\ndefault = "warn"\n\n[checks.photos]\ncodes = ["missing-photo"]\nscope = "document"\nkind = "memoized"\n`,
					"p/checks.js": countingModule(key),
				});
				const resolver = yield* freshResolver;
				const held = profileOf(yield* load(resolver, { path: "p" }, { ...owned(dir), code: "untrusted" }));
				assert.strictEqual(held.code, "untrusted");
				assert.deepStrictEqual(held.checks, []);
				// what the front ends print: where it came from, the path as the config wrote it, and that the code was held
				const described = describeProfile({
					config: OkfitConfig.merge(OkfitConfig.DEFAULTS, held.config),
					profile: Option.some(held),
					profileProse: NO_PROFILE_PROSE,
				});
				assert.strictEqual(described.source?.origin, "path");
				assert.strictEqual(described.source?.path, "p");
				assert.strictEqual(described.source?.code_state, "untrusted");
				assert.deepStrictEqual(Object.keys(held.manifest.checks ?? {}), ["photos"]);
				assert.strictEqual(loadsOf(key), 0);
				// control: the same profile with the code allowed runs the module
				const ran = refusalOf(yield* load(resolver, { path: "p" }, owned(dir)));
				assert.strictEqual(loadsOf(key), 1);
				// (the counting module returns no checks, so the manifest's declared check is unmatched: a finding)
				assert.include(ran.message, "declared in [checks] but the module did not register it");
			}),
		),
	);
});

describe("a profile named by package", { timeout: 60_000 }, () => {
	const PKG = "@acme/okfit-profile-recipes";
	/** An installed package: `node_modules/<PKG>` holding `package.json` naming `./okfit-profile.toml`, and a JavaScript module. */
	const installed = (at: string, key: string, name = PKG) =>
		writeTree(at, {
			[`node_modules/${name}/package.json`]: JSON.stringify({
				name,
				version: "1.0.0",
				okfit: { profile: "./okfit-profile.toml" },
			}),
			[`node_modules/${name}/okfit-profile.toml`]: manifestOf("pkgp", "./checks.js"),
			[`node_modules/${name}/checks.js`]: countingModule(key),
		});

	it.effect(
		"a package installed in the project, or in a parent inside the repository, loads from the manifest its package.json names",
		() =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* installed(dir, key);
					yield* writeTree(dir, { "sub/deeper/keep.txt": "x" });
					const resolver = yield* freshResolver;
					const here = profileOf(yield* load(resolver, { package: PKG }, owned(dir)));
					assert.strictEqual(here.origin, "package");
					assert.strictEqual(here.path, PKG);
					assert.strictEqual(here.name, "pkgp");
					// from a subdirectory the lookup climbs, and stops at the repository root
					const nested = profileOf(
						yield* load(
							resolver,
							{ package: PKG },
							{
								projectRoot: join(dir, "sub/deeper"),
								confineRoot: dir,
								code: "run",
								owner: testOwner,
								grant: trackedGrant(dir),
							},
						),
					);
					assert.strictEqual(nested, here);
					assert.strictEqual(loadsOf(key), 1);
				}),
			),
	);

	it.effect("a package past the repository root is never found, and one that is not installed says so", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* installed(dir, key);
				yield* writeTree(dir, { "repo/sub/keep.txt": "x" });
				const resolver = yield* freshResolver;
				const refusal = refusalOf(
					yield* load(
						resolver,
						{ package: PKG },
						{
							projectRoot: join(dir, "repo/sub"),
							confineRoot: join(dir, "repo"),
							code: "run",
							owner: testOwner,
							grant: trackedGrant(join(dir, "repo")),
						},
					),
				);
				assert.include(refusal.message, "not installed among the project's dependencies");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("a package linked in (pnpm) from inside the repository loads; one linked from outside is refused", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const project = join(dir, "project");
				yield* installed(join(project, "node_modules/.pnpm/store"), key);
				yield* installed(join(dir, "elsewhere"), uniqueKey(), "@out/pkg");
				yield* Effect.promise(async () => {
					await mkdir(join(project, "node_modules/@acme"), { recursive: true });
					await symlink(
						join(project, "node_modules/.pnpm/store/node_modules", PKG),
						join(project, "node_modules", PKG),
					);
					await mkdir(join(project, "node_modules/@out"), { recursive: true });
					await symlink(join(dir, "elsewhere/node_modules/@out/pkg"), join(project, "node_modules/@out/pkg"));
				});
				const resolver = yield* freshResolver;
				assert.strictEqual(profileOf(yield* load(resolver, { package: PKG }, owned(project))).name, "pkgp");
				const refusal = refusalOf(yield* load(resolver, { package: "@out/pkg" }, owned(project)));
				assert.include(refusal.message, "outside the repository");
				assert.notInclude(refusal.message, dir);
			}),
		),
	);

	describe("a package outside the repository", () => {
		/** A project whose `node_modules` links `PKG` to `at`, where the package is, with pnpm's record of its virtual store. */
		const linked = (dir: string, at: string, modulesYaml: string | undefined) =>
			Effect.gen(function* () {
				const project = join(dir, "project");
				yield* installed(join(dir, at), uniqueKey());
				yield* writeTree(project, {
					"package.json": "{}",
					...(modulesYaml === undefined ? {} : { "node_modules/.modules.yaml": modulesYaml }),
				});
				yield* Effect.promise(async () => {
					await mkdir(join(project, "node_modules/@acme"), { recursive: true });
					await symlink(join(dir, at, "node_modules", PKG), join(project, "node_modules", PKG));
				});
				const resolver = yield* freshResolver;
				const { message } = refusalOf(yield* load(resolver, { package: PKG }, owned(project)));
				assert.notInclude(message, dir);
				return message;
			});
		const GLOBAL = `store/v11/links/${PKG}/1.0.0/${"a".repeat(64)}`;
		const record = (virtualStoreDir: unknown) => JSON.stringify({ layoutVersion: 5, virtualStoreDir });

		it.effect("in pnpm's global virtual store is refused with the cause and the setting that turns it off", () =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					const message = yield* linked(dir, GLOBAL, record("../../store/v11/links"));
					assert.include(message, "the package resolves outside the repository");
					assert.include(message, "pnpm's global virtual store");
					assert.include(message, "`virtualStoreType: project`");
					assert.include(message, "`enableGlobalVirtualStore: false`");
					assert.include(message, "pnpm-workspace.yaml");
				}),
			),
		);

		it.effect("in the store of a workspace, whose record is in the root's node_modules, names the cause too", () =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					const member = join(dir, "project/packages/a");
					yield* installed(join(dir, GLOBAL), uniqueKey());
					yield* writeTree(join(dir, "project"), {
						"node_modules/.modules.yaml": record("../../store/v11/links"),
						"packages/a/package.json": "{}",
					});
					yield* Effect.promise(async () => {
						await mkdir(join(member, "node_modules/@acme"), { recursive: true });
						await symlink(join(dir, GLOBAL, "node_modules", PKG), join(member, "node_modules", PKG));
					});
					const scope = { ...owned(join(dir, "project")), projectRoot: member };
					const refusal = refusalOf(yield* load(yield* freshResolver, { package: PKG }, scope));
					assert.include(refusal.message, "pnpm's global virtual store");
				}),
			),
		);

		it.effect("anywhere else keeps the plain message: the cause is detected, not guessed", () =>
			Effect.gen(function* () {
				const others: ReadonlyArray<readonly [string, string, string | undefined]> = [
					["no record at all", GLOBAL, undefined],
					["a record that is not JSON", GLOBAL, "virtualStoreDir: ["],
					["a record with no such key", GLOBAL, "{}"],
					["a record whose value is no text", GLOBAL, record(3)],
					["a project's own store, moved outside", "store/@acme+okfit-profile-recipes@1.0.0", record("../../store")],
					["a package linked in from beside the store", "elsewhere", record("../../store/v11/links")],
					["the project's own store, in place", GLOBAL, record(".pnpm")],
				];
				for (const [what, at, modulesYaml] of others) {
					const message = yield* withDir("okfit-extprofile-", (dir) => linked(dir, at, modulesYaml));
					assert.include(message, "the package resolves outside the repository", what);
					assert.notInclude(message, "virtual", what);
				}
			}),
		);
	});

	it.effect("a name that is a path, a URL or a specifier is never looked up", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* installed(dir, key);
				yield* writeTree(dir, { "x/okfit-profile.toml": manifestOf("xx", undefined) });
				const resolver = yield* freshResolver;
				for (const name of [
					"file:./x",
					"file:///etc/passwd",
					"https://example.com/p.tgz",
					"data:text/javascript,export default 1",
					"node:fs",
					"../x",
					"./x",
					"/abs/x",
					"@acme/okfit-profile-recipes/../x",
					"Upper",
					"",
					`ev${ESC}[31m${RLO}il\n`,
				]) {
					const refusal = refusalOf(yield* load(resolver, { package: name }, owned(dir)));
					assert.strictEqual(refusal.code, "profile-unloadable", name);
					assert.include(refusal.message, "not an npm package name", name);
					assert.isFalse(hasHidden(refusal.message), JSON.stringify(refusal.message));
				}
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect(
		"a package with no okfit.profile, a manifest outside the package, or a TypeScript module in node_modules is refused",
		() =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"node_modules/nomanifest/package.json": JSON.stringify({ name: "nomanifest" }),
						"node_modules/escaping/package.json": JSON.stringify({
							name: "escaping",
							okfit: { profile: "../nomanifest/package.json" },
						}),
						"node_modules/tsmod/package.json": JSON.stringify({
							name: "tsmod",
							okfit: { profile: "./okfit-profile.toml" },
						}),
						"node_modules/tsmod/okfit-profile.toml": manifestOf("tsmod", "./checks.ts"),
						"node_modules/tsmod/checks.ts": "export default () => ({ checks: [] });\n",
					});
					const resolver = yield* freshResolver;
					assert.include(
						refusalOf(yield* load(resolver, { package: "nomanifest" }, owned(dir))).message,
						'names no manifest under "okfit"',
					);
					assert.include(
						refusalOf(yield* load(resolver, { package: "escaping" }, owned(dir))).message,
						"resolves outside the repository",
					);
					assert.include(
						refusalOf(yield* load(resolver, { package: "tsmod" }, owned(dir))).message,
						"cannot be loaded from node_modules",
					);
				}),
			),
	);
});

describe("a [bundle.profile] table in the bundle set", { timeout: 60_000 }, () => {
	const prof = (key: string, name = "setp"): Readonly<Record<string, string>> => ({
		[`profiles/${name}/okfit-profile.toml`]: `${manifestOf(name, "./checks.js")}\n[codes.missing-photo]\ndescription = "x"\ndefault = "warn"\n\n[checks.photos]\ncodes = ["missing-photo"]\nscope = "document"\nkind = "memoized"\n`,
		[`profiles/${name}/checks.js`]: `globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nexport default (api) => ({ checks: [api.Check.make({ id: "${name}/photos", codes: ["${name}/missing-photo"], source: "profile", scope: "document", status: "implemented", kind: "memoized", reads: { document: api.Facts.Document }, run: () => api.Effect.succeed([]) })] });\n`,
	});

	it.effect(
		"the project's own bundle loads it, and a table naming both or neither of path and package is a finding on the config file",
		() =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(dir, { ...prof(key), "okfit.toml": CONFIG('path = "profiles/setp"') });
					const own = Option.getOrThrow((yield* setAt(dir)).own);
					assert.strictEqual(Option.getOrThrow(own.profile).origin, "path");
					assert.strictEqual(own.profileName, "path:profiles/setp");
					assert.deepStrictEqual(own.issues, []);
					assert.strictEqual(loadsOf(key), 1);
					for (const table of ['path = "profiles/setp"\npackage = "x"', ""]) {
						yield* writeTree(dir, { "okfit.toml": CONFIG(table) });
						const bad = Option.getOrThrow((yield* setAt(dir)).own);
						assert.isTrue(Option.isNone(bad.profile), table);
						assert.strictEqual(bad.issues.length, 1, table);
						assert.strictEqual(bad.issues[0]?.code, "profile-unloadable");
						assert.strictEqual(bad.issues[0]?.file, join(dir, "okfit.toml"));
						assert.include(bad.issues[0]?.message ?? "", 'exactly one of "path" and "package"');
					}
				}),
			),
	);

	it.effect("the finding is a lint code at the severity the config gives it: warn, or off", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				for (const [lint, expected] of [
					['profile_unloadable = "warn"', "warning"],
					['profile_unloadable = "off"', undefined],
					["", "error"],
				] as const) {
					yield* writeTree(dir, { "okfit.toml": `[lint]\n${lint}\n${CONFIG('path = "nope"')}` });
					const issues = Option.getOrThrow((yield* setAt(dir)).own).issues;
					assert.strictEqual(issues[0]?.severity, expected, lint);
				}
			}),
		),
	);

	it.effect("the finding is on the file that names the profile: the local overlay, or the bundle's own config", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\n',
					"okfit.local.toml": '[bundle.profile]\npath = "nope"\n',
				});
				const own = Option.getOrThrow((yield* setAt(dir)).own);
				assert.strictEqual(own.issues.length, 1);
				assert.strictEqual(own.issues[0]?.code, "profile-unloadable");
				assert.strictEqual(own.issues[0]?.file, join(dir, "okfit.local.toml"));
				// control: a project file that names it keeps the finding on the project file, and so does a mounted bundle's own config
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.mm]\npath = "mm"\n[bundle.profile]\npath = "nope"\n',
					"okfit.local.toml": "",
					"mm/okfit.toml": '[bundle]\npath = "."\n[bundle.profile]\npath = "alsonope"\n',
					"mm/index.md": INDEX,
				});
				const set = yield* setAt(dir);
				assert.strictEqual(Option.getOrThrow(set.own).issues[0]?.file, join(dir, "okfit.toml"));
				assert.strictEqual(entryNamed(set, "mm").issues[0]?.file, join(dir, "mm/okfit.toml"));
			}),
		),
	);

	it.effect("profile_contract_unsupported is a lint code at the severity the config gives it: warn, or off", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				yield* copyFixture(dir, "recipes", "profiles/recipes");
				const manifest = join(dir, "profiles/recipes/okfit-profile.toml");
				yield* Effect.promise(async () => {
					const { readFile } = await import("node:fs/promises");
					await writeFile(manifest, (await readFile(manifest, "utf8")).replace("contract = 1", "contract = 2"));
				});
				for (const [lint, expected] of [
					['profile_contract_unsupported = "warn"', "warning"],
					['profile_contract_unsupported = "off"', undefined],
					["", "error"],
				] as const) {
					yield* writeTree(dir, { "okfit.toml": `[lint]\n${lint}\n${CONFIG('path = "profiles/recipes"')}` });
					const issues = Option.getOrThrow((yield* setAt(dir)).own).issues;
					assert.strictEqual(
						issues[0]?.code ?? undefined,
						expected === undefined ? undefined : "profile-contract-unsupported",
					);
					assert.strictEqual(issues[0]?.severity, expected, lint);
				}
			}),
		),
	);

	it.effect("a table with a key it does not know is config-unknown-key naming the path", () =>
		withDir("okfit-extprofile-", (dir) =>
			Effect.gen(function* () {
				yield* copyFixture(dir, "recipes", "profiles/recipes");
				yield* writeTree(dir, {
					"okfit.toml": CONFIG('path = "profiles/recipes"\nversion = "1.0"'),
					"okf/index.md": INDEX,
					"okf/lasagna.md": RECIPE,
				});
				const found = yield* validateProject(dir);
				const unknown = found.find((d) => d.code === "config-unknown-key");
				assert.include(unknown?.message ?? "", "bundle.profile.version");
				// the known key still loads the profile
				assert.include(codes(found), "recipes/missing-photo");
			}),
		),
	);

	it.effect(
		"a bundle in the consumer's repository resolves from its own directory and its code runs; one in a checkout does neither beyond the checkout, and its code never runs",
		() =>
			withDir("okfit-extprofile-", (dir) =>
				Effect.gen(function* () {
					const ownKey = uniqueKey();
					const heldKey = uniqueKey();
					yield* writeTree(dir, {
						...prof(ownKey, "ownp"),
						...prof(heldKey, "heldp"),
						"okfit.toml":
							'[profiles]\nallow_code = true\n[bundles.mm]\npath = "mm"\n[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa", "bb"]\n',
						"mm/okfit.toml": '[bundle]\npath = "."\n[bundle.profile]\npath = "../profiles/ownp"\n',
						"mm/index.md": INDEX,
						"ss/aa/okfit.toml": '[bundle]\npath = "."\n[bundle.profile]\npath = "../prof"\n',
						"ss/aa/index.md": INDEX,
						"ss/bb/okfit.toml": '[bundle]\npath = "."\n[bundle.profile]\npath = "../../profiles/heldp"\n',
						"ss/bb/index.md": INDEX,
					});
					// a profile inside the checkout, beside its bundles
					yield* writeTree(dir, {
						"ss/prof/okfit-profile.toml": `${manifestOf("inck", "./checks.js")}\n[codes.missing-photo]\ndescription = "x"\ndefault = "warn"\n\n[checks.photos]\ncodes = ["missing-photo"]\nscope = "document"\nkind = "memoized"\n`,
						"ss/prof/checks.js": countingModule(heldKey),
					});
					const set = yield* setAt(dir);
					const mm = entryNamed(set, "mm");
					assert.strictEqual(Option.getOrThrow(mm.profile).code, "ran");
					assert.deepStrictEqual(mm.issues, []);
					const aa = entryNamed(set, "aa");
					const inCheckout = Option.getOrThrow(aa.profile);
					assert.strictEqual(inCheckout.code, "untrusted");
					assert.deepStrictEqual(inCheckout.checks, []);
					// the checkout is not trusted: one info finding says so, on the bundle's own config
					assert.deepStrictEqual(
						aa.issues.map((d) => [d.code, d.severity]),
						[["profile-code-skipped", "info"]],
					);
					const bb = entryNamed(set, "bb");
					assert.isTrue(Option.isNone(bb.profile));
					assert.strictEqual(bb.issues[0]?.code, "profile-unloadable");
					assert.include(bb.issues[0]?.message ?? "", "outside the repository");
					// no module of the checkout, and none the checkout's config named outside it, was imported
					assert.strictEqual(loadsOf(heldKey), 0);
					assert.strictEqual(loadsOf(ownKey), 1);
				}),
			),
	);
});
