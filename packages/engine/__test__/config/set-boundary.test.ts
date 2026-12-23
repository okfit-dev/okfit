// The checkout boundary as one rule (boundary-rule.md): a symbolic link that physically lives inside a declared
// checkout may not lead outside that checkout; a link stored anywhere else is the consumer's and is followed. These
// cases are the path shapes the per-route checks missed: whoever names the path, and however it is spelled, a link
// stored in a checkout is held to it.

import { chmod, mkdir, readFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { assertWritable } from "../../src/config/access.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import {
	entryNamed,
	gitAnswering,
	makeDirs,
	recordedSetAt,
	resolvedAt,
	setAt,
	touching,
	writeTree,
} from "../utils/set.js";

const OWN = '[bundle]\npath = "."\n';
const SECRET = (prefix: string) => ({
	[`${prefix}/okfit.toml`]: OWN,
	[`${prefix}/index.md`]: "# Secret\n",
	[`${prefix}/leak.md`]: "leak\n",
});
const shared = (access: "read" | "read-write", extra = "") =>
	`[checkouts.shared]\nrepo = "acme/shared"\npath = "bundles/shared"\naccess = "${access}"\n${extra}`;

/** Asserts one `bundle-config-invalid` finding that names the checkout the link lives in and the link. */
const assertLeaves = (
	issues: ReadonlyArray<{ readonly code: string; readonly message: string }>,
	checkout: string,
	link: string,
) => {
	assert.strictEqual(issues.length, 1, JSON.stringify(issues));
	assert.strictEqual(issues[0]?.code, "bundle-config-invalid");
	assert.include(issues[0]?.message ?? "", `checkout "${checkout}"`);
	assert.include(issues[0]?.message ?? "", "leaves the checkout");
	assert.include(issues[0]?.message ?? "", link);
};

describe("a consumer alias into a checkout (boundary rule, case 1)", () => {
	it.effect(
		"[bundles.kit] through a consumer link to a checkout's link out is invalid and nothing outside is touched",
		() =>
			withDir("okfit-alias-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": `${shared("read")}[bundles.kit]\npath = "alias/kit"\n`,
						"bundles/shared/README.md": "checkout\n",
						...SECRET("outside"),
					});
					yield* Effect.promise(async () => {
						await symlink("bundles/shared", join(dir, "alias"));
						await symlink("../../outside", join(dir, "bundles", "shared", "kit"));
					});
					const { set, calls, gitCalls } = yield* recordedSetAt(dir);
					const kit = entryNamed(set, "kit");
					assert.strictEqual(kit.state, "invalid");
					assert.strictEqual(kit.configPath, undefined);
					assert.strictEqual(kit.access, "read");
					assertLeaves(kit.issues, "shared", join(dir, "bundles", "shared", "kit"));
					assert.isAbove(calls.length, 0);
					assert.deepStrictEqual(touching(calls, join(dir, "outside"), join(dir, "bundles", "shared", "kit")), []);
					assert.deepStrictEqual(gitCalls, []);
				}),
			),
	);

	it.effect(
		"the same alias over a real directory in a read checkout is present and read, access omitted (case 2)",
		() =>
			withDir("okfit-alias-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": `${shared("read")}[bundles.kit]\npath = "alias/kit"\n`,
						"bundles/shared/kit/okfit.toml": OWN,
						"bundles/shared/kit/index.md": "# kit\n",
					});
					yield* Effect.promise(() => symlink("bundles/shared", join(dir, "alias")));
					const kit = entryNamed(yield* setAt(dir), "kit");
					assert.strictEqual(kit.state, "present");
					assert.strictEqual(kit.access, "read");
					assert.deepStrictEqual(kit.checkout, Option.some("shared"));
					assert.deepStrictEqual(kit.issues, []);
				}),
			),
	);
});

describe("nested checkouts (boundary rule, cases 3 and 4)", () => {
	const inner = (access: "read" | "read-write") =>
		`[checkouts.inner]\nrepo = "acme/inner"\npath = "bundles/shared/inner"\naccess = "${access}"\nbundles = ["team"]\n`;

	it.effect("an inner checkout whose path is a link out of the outer one contributes no bundles and one finding", () =>
		withDir("okfit-nest-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `${shared("read")}${inner("read-write")}`,
					"bundles/shared/README.md": "outer\n",
					...SECRET("outside/team"),
				});
				yield* Effect.promise(() => symlink("../../outside", join(dir, "bundles", "shared", "inner")));
				const { set, calls, gitCalls } = yield* recordedSetAt(dir);
				assert.deepStrictEqual(
					set.bundles.map((b) => b.name),
					[],
				);
				assert.strictEqual(set.checkouts.find((c) => c.name === "inner")?.state, "invalid");
				assert.strictEqual(set.checkouts.find((c) => c.name === "shared")?.state, "present");
				assertLeaves(set.issues, "shared", join(dir, "bundles", "shared", "inner"));
				assert.include(set.issues[0]?.message ?? "", 'checkout "inner"');
				assert.deepStrictEqual(touching(calls, join(dir, "outside"), join(dir, "bundles", "shared", "inner")), []);
				assert.deepStrictEqual(gitCalls, []);
			}),
		),
	);

	it.effect(
		"an inner checkout that is a real directory inside the outer one serves its bundles at the narrowest access",
		() =>
			withDir("okfit-nest-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": `${shared("read")}${inner("read-write")}`,
						"bundles/shared/inner/team/okfit.toml": OWN,
						"bundles/shared/inner/team/index.md": "# team\n",
					});
					const set = yield* setAt(dir);
					const team = entryNamed(set, "team");
					assert.strictEqual(team.state, "present");
					// outer read, inner read-write: read
					assert.strictEqual(team.access, "read");
					assert.deepStrictEqual(team.checkout, Option.some("inner"));
					assert.deepStrictEqual(set.issues, []);
				}),
			),
	);
});

describe("the own [bundle] is held to the rule like any other root (case 5)", () => {
	it.effect("at a checkout's link out it is invalid and nothing outside is touched", () =>
		withDir("okfit-own-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `[bundle]\npath = "bundles/shared/kit"\n${shared("read-write")}`,
					"bundles/shared/README.md": "checkout\n",
					...SECRET("outside"),
				});
				yield* Effect.promise(() => symlink("../../outside", join(dir, "bundles", "shared", "kit")));
				const { set, calls, gitCalls } = yield* recordedSetAt(dir);
				const own = entryNamed(set, "kit");
				assert.strictEqual(own.state, "invalid");
				assert.deepStrictEqual(set.own.pipe(Option.map((b) => b.state)), Option.some("invalid"));
				assertLeaves(own.issues, "shared", join(dir, "bundles", "shared", "kit"));
				assert.deepStrictEqual(touching(calls, join(dir, "outside"), join(dir, "bundles", "shared", "kit")), []);
				assert.deepStrictEqual(gitCalls, []);
			}),
		),
	);

	it.effect("at a real bundle directory in a read checkout it is present and read", () =>
		withDir("okfit-own-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `[bundle]\npath = "bundles/shared/kit"\n${shared("read")}`,
					"bundles/shared/kit/index.md": "# kit\n",
				});
				const own = entryNamed(yield* setAt(dir), "kit");
				assert.strictEqual(own.state, "present");
				assert.strictEqual(own.access, "read");
				assert.deepStrictEqual(own.checkout, Option.some("shared"));
			}),
		),
	);

	it.effect(
		"with no checkout, a single-bundle resolve looks up nothing beside the project and the directories above it",
		() =>
			withDir("okfit-own-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { "p/okfit.toml": '[bundle]\npath = "okf"\n', "p/okf/index.md": "# x\n" });
					const project = join(dir, "p");
					const { set, calls, gitCalls } = yield* recordedSetAt(project);
					assert.strictEqual(entryNamed(set, "okf").state, "present");
					const walked = calls.filter((call) => /^(lstat|realPath|readLink) /.test(call));
					assert.isAbove(walked.length, 0);
					for (const call of walked) {
						const subject = call.slice(call.indexOf(" ") + 1);
						const above = call.startsWith("lstat ") && (subject === "/" || project.startsWith(`${subject}/`));
						assert.isTrue(above || subject === project || subject.startsWith(`${project}/`), call);
					}
					assert.deepStrictEqual(gitCalls, []);
				}),
			),
	);
});

describe("a checkout reached through a consumer link (case 6)", () => {
	it.effect("works as before, and a link stored inside the real checkout is still held to it", () =>
		withDir("okfit-real-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"p/okfit.toml": `${shared("read-write", 'bundles = ["good", "kit"]\n')}`,
					"realco/good/okfit.toml": OWN,
					"realco/good/index.md": "# good\n",
					...SECRET("outside"),
				});
				yield* Effect.promise(async () => {
					await mkdir(join(dir, "p", "bundles"), { recursive: true });
					await symlink("../../realco", join(dir, "p", "bundles", "shared"));
					await symlink("../outside", join(dir, "realco", "kit"));
				});
				const { set, calls } = yield* recordedSetAt(join(dir, "p"));
				assert.strictEqual(set.checkouts[0]?.state, "present");
				assert.strictEqual(entryNamed(set, "good").state, "present");
				const kit = entryNamed(set, "kit");
				assert.strictEqual(kit.state, "invalid");
				assertLeaves(kit.issues, "shared", join(dir, "realco", "kit"));
				assert.deepStrictEqual(touching(calls, join(dir, "outside"), join(dir, "realco", "kit")), []);
			}),
		),
	);
});

describe("consumer link chains and checkout links (cases 7 and 8)", () => {
	const tree = {
		"okfit.toml": `${shared("read-write")}[checkouts.other]\nrepo = "acme/other"\npath = "bundles/other"\naccess = "read-write"\n[bundles.stays]\npath = "chain/stays"\n[bundles.leaves]\npath = "chain/leaves"\n[bundles.across]\npath = "bundles/shared/across"\n[bundles.through]\npath = "through"\n`,
		"bundles/shared/real/okfit.toml": OWN,
		"bundles/shared/real/index.md": "# real\n",
		"bundles/other/okfit.toml": OWN,
		"bundles/other/index.md": "# other\n",
		...SECRET("outside"),
	};
	const links = (dir: string) =>
		Effect.promise(async () => {
			// consumer: chain -> hop -> bundles/shared; through's text runs through the checkout's leaves link
			await symlink("hop", join(dir, "chain"));
			await symlink("bundles/shared", join(dir, "hop"));
			await symlink("bundles/shared/leaves", join(dir, "through"));
			// checkout: stays -> real (inside), leaves -> outside, across -> another declared checkout
			await symlink("real", join(dir, "bundles", "shared", "stays"));
			await symlink("../../outside", join(dir, "bundles", "shared", "leaves"));
			await symlink("../other", join(dir, "bundles", "shared", "across"));
		});

	it.effect(
		"a chain ending in a checkout link that stays is present; one that leaves, or crosses to another checkout, is not",
		() =>
			withDir("okfit-chain-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, tree);
					yield* links(dir);
					const { set, calls, gitCalls } = yield* recordedSetAt(dir);
					assert.strictEqual(entryNamed(set, "stays").state, "present");
					assert.deepStrictEqual(entryNamed(set, "stays").checkout, Option.some("shared"));
					const leaves = join(dir, "bundles", "shared", "leaves");
					assertLeaves(entryNamed(set, "leaves").issues, "shared", leaves);
					// a consumer link whose text runs through the checkout's link out is held to the checkout too
					assertLeaves(entryNamed(set, "through").issues, "shared", leaves);
					// a link stored in one checkout that points at another declared checkout leaves its own
					assertLeaves(entryNamed(set, "across").issues, "shared", join(dir, "bundles", "shared", "across"));
					assert.deepStrictEqual(touching(calls, join(dir, "outside"), leaves), []);
					assert.deepStrictEqual(gitCalls, []);
				}),
			),
	);
});

describe("the consumer's own discovery walk (case 9)", () => {
	it.effect("a pattern crossing a checkout's link out discovers nothing and touches nothing outside", () =>
		withDir("okfit-disc-", (dir) =>
			Effect.gen(function* () {
				const project = join(dir, "p");
				const kit = join(project, "bundles", "shared", "kit");
				for (const glob of ["bundles/shared/*/okfit.toml", "bundles/shared/kit/okfit.toml", "**/okfit.toml"]) {
					yield* writeTree(dir, {
						"p/okfit.toml": `[bundle_set]\ndiscover = [${JSON.stringify(glob)}]\n${shared("read-write")}`,
						"p/bundles/shared/README.md": "checkout\n",
						...SECRET("outside/kit"),
					});
					yield* Effect.promise(async () => {
						await rm(kit, { force: true });
						await symlink("../../../outside/kit", kit);
					});
					const { set, calls, gitCalls } = yield* recordedSetAt(project);
					assert.deepStrictEqual(
						set.bundles.map((b) => b.name),
						[],
						glob,
					);
					assert.deepStrictEqual(touching(calls, join(dir, "outside"), kit), [], glob);
					assert.deepStrictEqual(gitCalls, [], glob);
				}
			}),
		),
	);
});

describe("a reference root through each shape (case 10)", () => {
	it.effect("is local only where the rule resolves it, and a root that leaves says so", () =>
		withDir("okfit-refroot-", (dir) =>
			Effect.gen(function* () {
				const roots = {
					inside: "real",
					stays: "stays",
					leaves: "leaves",
					across: "across",
					nested: "inner/up",
					innerok: "inner/team",
				} as const;
				yield* writeTree(dir, {
					"okfit.toml": `${shared("read")}[checkouts.inner]\nrepo = "acme/inner"\npath = "bundles/shared/inner"\n[checkouts.other]\nrepo = "acme/other"\npath = "bundles/other"\n[bundles.mm]\npath = "mm"\n[bundles.alias]\npath = "alias-bundle"\n`,
					"mm/okfit.toml": `${OWN}${Object.entries(roots)
						.map(([name, sub]) => `[references.${name}]\nrepo = "acme/shared"\npath = "${sub}"\n`)
						.join("")}`,
					"alias-bundle/okfit.toml": `${OWN}[references.viaalias]\nrepo = "acme/me"\npath = "alias/leaves"\n[references.viaaliasok]\nrepo = "acme/me"\npath = "alias/real"\n`,
					"bundles/shared/real/x.md": "x\n",
					"bundles/shared/inner/team/x.md": "x\n",
					"bundles/other/x.md": "x\n",
					...SECRET("outside"),
				});
				const consumer = yield* Effect.promise(() => readFile(join(dir, "okfit.toml"), "utf8"));
				yield* writeTree(dir, { "okfit.toml": `repo = "acme/me"\n${consumer}` });
				yield* Effect.promise(async () => {
					await symlink("bundles/shared", join(dir, "alias"));
					await symlink("real", join(dir, "bundles", "shared", "stays"));
					await symlink("../../outside", join(dir, "bundles", "shared", "leaves"));
					await symlink("../other", join(dir, "bundles", "shared", "across"));
					await symlink("..", join(dir, "bundles", "shared", "inner", "up"));
				});
				const { set, calls, gitCalls } = yield* recordedSetAt(dir);
				const refs = entryNamed(set, "mm").references;
				const local = (name: string) => Option.getOrUndefined(refs.get(name)?.local ?? Option.none());
				assert.strictEqual(local("inside"), join(dir, "bundles", "shared", "real"));
				assert.strictEqual(local("stays"), join(dir, "bundles", "shared", "stays"));
				assert.strictEqual(local("innerok"), join(dir, "bundles", "shared", "inner", "team"));
				for (const name of ["leaves", "across", "nested"]) {
					assert.isUndefined(local(name), name);
					assert.strictEqual(refs.get(name)?.missing, false, name);
					assert.strictEqual(refs.get(name)?.escapes, true, name);
				}
				// through the consumer's own alias into the checkout: held to the checkout the same way
				const viaAlias = entryNamed(set, "alias").references;
				assert.isTrue(Option.isNone(viaAlias.get("viaalias")?.local ?? Option.some("wrong")));
				assert.strictEqual(viaAlias.get("viaalias")?.escapes, true);
				assert.deepStrictEqual(viaAlias.get("viaaliasok")?.local, Option.some(join(dir, "alias", "real")));
				assert.deepStrictEqual(touching(calls, join(dir, "outside"), join(dir, "bundles", "shared", "leaves")), []);
				assert.deepStrictEqual(gitCalls, []);
			}),
		),
	);
});

describe("a checkout may not be the project root or contain it (Y3)", () => {
	for (const at of [".", ".."]) {
		it.effect(`[checkouts.x] path = "${at}" is a BundleSetConfigError naming the checkout`, () =>
			withDir("okfit-y3-", (dir) =>
				Effect.gen(function* () {
					const project = join(dir, "p");
					yield* writeTree(dir, {
						"p/okfit.toml": `[bundle]\npath = "okf"\n[checkouts.whole]\nrepo = "acme/whole"\npath = "${at}"\n`,
						"p/okf/index.md": "# x\n",
					});
					const resolved = yield* resolvedAt(project);
					const error = yield* Effect.flip(resolveBundleSet(resolved)).pipe(
						Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
					);
					assert.strictEqual(error._tag, "BundleSetConfigError");
					assert.include(error.message, 'checkout "whole" may not be the project root or contain it');
					assert.include(error.message, `[checkouts.whole] path = "${at}"`);
					assert.include(error.message, `(path "${at}")`, "the path as the user wrote it");
					assert.notInclude(error.message, dir, "no absolute project path");
				}),
			),
		);
	}

	it.effect("a checkout outside the project stays allowed", () =>
		withDir("okfit-y3-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"p/okfit.toml": `[bundle]\npath = "okf"\n[checkouts.private]\nrepo = "acme/private"\npath = "../private-okf"\nbundles = ["planning"]\n`,
					"p/okf/index.md": "# x\n",
					"private-okf/planning/okfit.toml": OWN,
					"private-okf/planning/index.md": "# planning\n",
				});
				const set = yield* setAt(join(dir, "p"));
				assert.strictEqual(entryNamed(set, "planning").state, "present");
				assert.strictEqual(entryNamed(set, "planning").access, "read");
			}),
		),
	);
});

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
	"an unreadable directory inside a checkout is that bundle's finding, never a failed set (Y4)",
	() => {
		it.effect(
			"the bundle is invalid, the other bundles still load, and the consumer-territory control still fails",
			() =>
				withDir("okfit-y4-", (dir) =>
					Effect.gen(function* () {
						yield* writeTree(dir, {
							"okfit.toml": `[bundle]\npath = "okf"\n${shared("read-write", 'bundles = ["good", "kit"]\n')}[bundles.deep]\npath = "bundles/shared/locked/deep"\n`,
							"okf/index.md": "# own\n",
							"bundles/shared/good/okfit.toml": OWN,
							"bundles/shared/good/index.md": "# good\n",
							"bundles/shared/kit/okfit.toml": OWN,
							"bundles/shared/locked/deep/okfit.toml": OWN,
						});
						const locked = [join(dir, "bundles", "shared", "kit"), join(dir, "bundles", "shared", "locked")];
						yield* Effect.promise(async () => {
							for (const d of locked) await chmod(d, 0);
						});
						const set = yield* setAt(dir).pipe(
							Effect.ensuring(
								Effect.promise(async () => {
									for (const d of locked) await chmod(d, 0o755);
								}),
							),
						);
						assert.strictEqual(entryNamed(set, "okf").state, "present");
						assert.strictEqual(entryNamed(set, "good").state, "present");
						for (const name of ["kit", "deep"]) {
							const entry = entryNamed(set, name);
							assert.strictEqual(entry.state, "invalid", name);
							assert.strictEqual(entry.issues.length, 1, name);
							assert.strictEqual(entry.issues[0]?.code, "bundle-config-invalid", name);
							assert.include(entry.issues[0]?.message ?? "", "cannot be read", name);
							assert.include(entry.issues[0]?.message ?? "", 'checkout "shared"', name);
						}

						// the same failure in the consumer's own territory still propagates
						yield* writeTree(dir, {
							"okfit.toml": '[bundle]\npath = "okf"\n[bundles.mine]\npath = "mine/locked/deep"\n',
						});
						yield* makeDirs(dir, ["mine/locked/deep"]);
						yield* Effect.promise(() => chmod(join(dir, "mine", "locked"), 0));
						const failure = yield* Effect.flip(setAt(dir)).pipe(
							Effect.ensuring(Effect.promise(() => chmod(join(dir, "mine", "locked"), 0o755))),
						);
						assert.strictEqual((failure as { readonly _tag: string })._tag, "PlatformError");
					}),
				),
		);

		it.effect("a checkout directory that cannot be listed is invalid with one finding, and the set resolves", () =>
			withDir("okfit-y4-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": `[bundle]\npath = "okf"\n${shared("read-write", 'bundles = ["kit"]\n')}`,
						"okf/index.md": "# own\n",
						"bundles/shared/kit/okfit.toml": OWN,
					});
					yield* Effect.promise(() => chmod(join(dir, "bundles", "shared"), 0));
					const set = yield* setAt(dir).pipe(
						Effect.ensuring(Effect.promise(() => chmod(join(dir, "bundles", "shared"), 0o755))),
					);
					assert.strictEqual(entryNamed(set, "okf").state, "present");
					assert.strictEqual(set.checkouts[0]?.state, "invalid");
					assert.deepStrictEqual(
						set.bundles.map((b) => b.name),
						["okf"],
					);
					assert.strictEqual(set.issues.length, 1);
					assert.include(set.issues[0]?.message ?? "", "cannot be read");
				}),
			),
		);
	},
);

describe("the read-only refusal names the checkout whose access made it read (Y5)", () => {
	it.effect("outer read, inner read-write: the refusal names outer, not inner", () =>
		withDir("okfit-y5-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `${shared("read")}[checkouts.inner]\nrepo = "acme/inner"\npath = "bundles/shared/inner"\naccess = "read-write"\nbundles = ["team"]\n`,
					"bundles/shared/inner/team/okfit.toml": OWN,
				});
				const team = entryNamed(yield* setAt(dir), "team");
				assert.deepStrictEqual(team.checkout, Option.some("inner"));
				assert.deepStrictEqual(team.readOnlyBy, ["shared"]);
				const error = yield* Effect.flip(assertWritable(team));
				assert.strictEqual(error.checkout, "shared");
				assert.include(error.message, 'It comes from checkout "shared".');
			}),
		),
	);

	it.effect("two read checkouts that both contain the bundle are both named", () =>
		withDir("okfit-y5-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `${shared("read")}[checkouts.inner]\nrepo = "acme/inner"\npath = "bundles/shared/inner"\naccess = "read"\nbundles = ["team"]\n`,
					"bundles/shared/inner/team/okfit.toml": OWN,
				});
				const error = yield* Effect.flip(assertWritable(entryNamed(yield* setAt(dir), "team")));
				assert.include(error.message, 'Its access comes from checkouts "shared", "inner".');
			}),
		),
	);
});

describe("the branches a checkout controls, each named for what failed", () => {
	const unreadable = describe.skipIf(process.platform === "win32" || process.getuid?.() === 0);

	unreadable("unreadable files and directories", () => {
		it.effect("a checkout root config that cannot be read is one set finding; no bundle of the checkout resolves", () =>
			withDir("okfit-minor-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": `[bundle]\npath = "okf"\n${shared("read-write", 'bundles = ["kit"]\n')}`,
						"okf/index.md": "# own\n",
						"bundles/shared/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
						"bundles/shared/kit/okfit.toml": OWN,
					});
					const file = join(dir, "bundles", "shared", "okfit.toml");
					yield* Effect.promise(() => chmod(file, 0));
					const set = yield* setAt(dir).pipe(Effect.ensuring(Effect.promise(() => chmod(file, 0o644))));
					assert.deepStrictEqual(
						set.bundles.map((b) => b.name),
						["okf"],
					);
					assert.strictEqual(set.issues.length, 1);
					assert.include(set.issues[0]?.message ?? "", `${file} could not be read`);
				}),
			),
		);

		it.effect("a bundle okfit.toml that cannot be read says so, not that its directory goes through anything", () =>
			withDir("okfit-minor-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": `${shared("read-write", 'bundles = ["kit"]\n')}`,
						"bundles/shared/kit/okfit.toml": OWN,
						"bundles/shared/kit/index.md": "# kit\n",
					});
					const file = join(dir, "bundles", "shared", "kit", "okfit.toml");
					yield* Effect.promise(() => chmod(file, 0));
					const kit = entryNamed(
						yield* setAt(dir).pipe(Effect.ensuring(Effect.promise(() => chmod(file, 0o644)))),
						"kit",
					);
					assert.strictEqual(kit.state, "invalid");
					assert.strictEqual(kit.issues.length, 1);
					assert.include(kit.issues[0]?.message ?? "", `its okfit.toml cannot be read (${file})`);
					assert.notInclude(kit.issues[0]?.message ?? "", "its directory");
				}),
			),
		);

		it.effect(
			"a reference root under an unreadable checkout directory is not mounted and says it cannot be read (Z3)",
			() =>
				withDir("okfit-minor-", (dir) =>
					Effect.gen(function* () {
						yield* writeTree(dir, {
							"okfit.toml": `[bundle]\npath = "okf"\n[references.kit]\nrepo = "acme/shared"\npath = "locked/kit"\n${shared("read-write")}`,
							"okf/index.md": "# own\n",
							"bundles/shared/README.md": "x\n",
							"bundles/shared/locked/kit/x.md": "x\n",
						});
						const locked = join(dir, "bundles", "shared", "locked");
						yield* Effect.promise(() => chmod(locked, 0));
						const set = yield* setAt(dir).pipe(Effect.ensuring(Effect.promise(() => chmod(locked, 0o755))));
						const root = entryNamed(set, "okf").references.get("kit");
						assert.isTrue(Option.isNone(root?.local ?? Option.some("wrong")));
						assert.strictEqual(root?.unreadable, true);
						assert.isUndefined(root?.escapes);
						assert.strictEqual(root?.missing, false);
					}),
				),
		);
	});

	it.effect(
		"a discovery pattern that does not compile is quoted as a pattern; one that compiles oddly is not a finding",
		() =>
			withDir("okfit-minor-", (dir) =>
				Effect.gen(function* () {
					const deep = `${"{a,".repeat(300)}b${"}".repeat(300)}/okfit.toml`;
					yield* writeTree(dir, {
						"okfit.toml": `[bundle]\npath = "okf"\n${shared("read-write")}`,
						"okf/index.md": "# own\n",
						"bundles/shared/okfit.toml": `[bundle_set]\ndiscover = [${JSON.stringify(deep)}]\n`,
						"bundles/shared/kit/okfit.toml": OWN,
					});
					const set = yield* setAt(dir);
					assert.deepStrictEqual(
						set.bundles.map((b) => b.name),
						["okf"],
					);
					assert.strictEqual(set.issues.length, 1);
					assert.include(set.issues[0]?.message ?? "", "the discovery pattern");
					assert.include(set.issues[0]?.message ?? "", JSON.stringify(deep));
					assert.include(set.issues[0]?.message ?? "", "does not compile");
					assert.notInclude(set.issues[0]?.message ?? "", "could not be read");

					// the control: `[unclosed` compiles (as a literal), so it is not a finding
					yield* writeTree(dir, { "bundles/shared/okfit.toml": '[bundle_set]\ndiscover = ["[unclosed/okfit.toml"]\n' });
					assert.deepStrictEqual((yield* setAt(dir)).issues, []);
				}),
			),
	);

	it.effect("a parent link out with the bundle directory absent is still refused, and nothing outside is touched", () =>
		withDir("okfit-minor-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `${shared("read-write")}[bundles.kit]\npath = "bundles/shared/groups/kit"\n`,
					"bundles/shared/README.md": "x\n",
					"outside/README.md": "x\n",
				});
				yield* Effect.promise(() => symlink("../../outside", join(dir, "bundles", "shared", "groups")));
				const { set, calls } = yield* recordedSetAt(dir);
				const kit = entryNamed(set, "kit");
				assert.strictEqual(kit.state, "invalid");
				assertLeaves(kit.issues, "shared", join(dir, "bundles", "shared", "groups"));
				assert.deepStrictEqual(touching(calls, join(dir, "outside"), join(dir, "bundles", "shared", "groups")), []);
			}),
		),
	);

	it.effect("a checkout declared only in the local file is held to the rule like any other", () =>
		withDir("okfit-minor-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "bundles/shared/kit"\n',
					"okfit.local.toml": shared("read"),
					"bundles/shared/README.md": "x\n",
					...SECRET("outside"),
				});
				yield* Effect.promise(() => symlink("../../outside", join(dir, "bundles", "shared", "kit")));
				const { set, calls } = yield* recordedSetAt(dir);
				assert.strictEqual(set.checkouts[0]?.declaredIn, "local");
				assertLeaves(entryNamed(set, "kit").issues, "shared", join(dir, "bundles", "shared", "kit"));
				assert.deepStrictEqual(touching(calls, join(dir, "outside"), join(dir, "bundles", "shared", "kit")), []);
			}),
		),
	);
});
