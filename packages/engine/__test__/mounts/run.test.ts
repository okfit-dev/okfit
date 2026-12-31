// The mapping from the resolved bundle set onto the mount plumbing, over a recording `MountPlumbing` (no git writes) and
// a real temp project directory. The real-git half is run.int.test.ts.

import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Git, GitCommandError, TreeIdentity } from "@effected/git";
import type { BundleSetConfigError, MountPlumbing, MountState } from "@okfit/engine";
import {
	BundlesEnvelope,
	UnknownCheckoutError,
	adviseCheckouts,
	bundlesEnvelope,
	inspectCheckouts,
	jsonError,
	mountCheckouts,
	mountUrl,
	updateCheckouts,
} from "@okfit/engine";
import type { FileSystem, Path } from "effect";
import { Effect, Layer, Option, Runtime, Schema } from "effect";
import { commit, git, initRepo, withDir } from "../utils/git.js";
import { LEAK, assertLeaky, assertScrubbed, leakyGitFailure } from "../utils/gitLeak.js";
import { GitAndPlatform, gitFailure, outcome, recordingMounts, repositoryState } from "../utils/mountRun.js";
import { makeDirs, setAt, writeTree } from "../utils/set.js";

type Recording = ReturnType<typeof recordingMounts>;

/** Runs `program` over the recording plumbing and the real `Git` and platform. */
const over = <A, E>(
	rec: Recording,
	program: Effect.Effect<A, E, MountPlumbing | Git | FileSystem.FileSystem | Path.Path>,
) => program.pipe(Effect.provide(Layer.mergeAll(rec.layer, GitAndPlatform)));

const checkout = (name: string, extra: string, path = name) =>
	`[checkouts.${name}]\nrepo = "o/${name}"\npath = "${path}"\n${extra}\n`;

/** Writes the project's configs and files, then resolves its bundle set. */
const project = (dir: string, toml: string, files: Readonly<Record<string, string>> = {}, local?: string) =>
	Effect.gen(function* () {
		yield* writeTree(dir, {
			"okfit.toml": toml,
			...files,
			...(local === undefined ? {} : { "okfit.local.toml": local }),
		});
		return yield* setAt(dir);
	});

const failureOf = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.flip(effect);

describe("mountUrl", () => {
	it("reads the consumer's repo as written", () => {
		assert.strictEqual(mountUrl("owner/name"), "https://github.com/owner/name.git");
		assert.strictEqual(mountUrl("Owner/Name.git"), "https://github.com/Owner/Name.git");
		assert.strictEqual(mountUrl("gitlab.com/my.group/proj"), "https://gitlab.com/my.group/proj.git");
		assert.strictEqual(mountUrl("https://github.com/o/n.git"), "https://github.com/o/n.git");
		assert.strictEqual(mountUrl("git@github.com:o/n.git"), "git@github.com:o/n.git");
		assert.strictEqual(mountUrl("ssh://git@h/o/n.git"), "ssh://git@h/o/n.git");
		assert.strictEqual(mountUrl("file:///srv/r.git"), "file:///srv/r.git");
		assert.strictEqual(mountUrl("/srv/r.git"), "/srv/r.git");
		assert.strictEqual(
			mountUrl("../r.git", (p) => `/base/${p}`),
			"/base/../r.git",
		);
		assert.strictEqual(
			mountUrl("./r.git", (p) => `/base/${p}`),
			"/base/./r.git",
		);
	});
});

describe("selection", () => {
	it.effect(
		"empty names is every checkout in declaration order; a name given twice runs once; an unknown name fails",
		() =>
			withDir("okfit-run-", (dir) =>
				Effect.gen(function* () {
					const set = yield* project(dir, checkout("zed", 'kind = "clone"') + checkout("alpha", 'kind = "clone"'));
					const rec = recordingMounts();
					const all = yield* over(rec, inspectCheckouts(set, { fetch: false, names: [] }));
					assert.deepStrictEqual(
						all.map((r) => r.name),
						["zed", "alpha"],
					);
					const twice = yield* over(rec, mountCheckouts(set, { names: ["alpha", "zed", "alpha"] }));
					assert.deepStrictEqual(
						twice.map((r) => r.name),
						["zed", "alpha"],
					);
					assert.strictEqual(rec.calls.filter((c) => c.op === "mount").length, 2);
					const before = rec.calls.length;
					const error = yield* failureOf(over(rec, updateCheckouts(set, { names: ["alpha", "nope"] })));
					assert.instanceOf(error, UnknownCheckoutError);
					if (error instanceof UnknownCheckoutError) {
						assert.strictEqual(error.name, "nope");
						assert.deepStrictEqual(error.declared, ["zed", "alpha"]);
						assert.include(error.message, "zed, alpha");
					}
					assert.strictEqual(rec.calls.length, before, "an unknown name stops before any call");
				}),
			),
	);
});

describe("invalid checkouts", () => {
	it.effect("get no plumbing call of any kind, in the list, mount and update, and report invalid", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const elsewhere = join(dir, "elsewhere");
				yield* writeTree(dir, { "elsewhere/x.md": "x", "outer/readme.md": "r" });
				yield* Effect.promise(() => symlink(elsewhere, join(dir, "outer", "out")));
				const set = yield* project(
					dir,
					checkout("outer", 'kind = "clone"') + checkout("inner", 'kind = "clone"', "outer/out/inner"),
				);
				const inner = set.checkouts.find((c) => c.name === "inner");
				assert.strictEqual(inner?.state, "invalid", "slice 1 refuses a path through a link that leaves its checkout");
				const rec = recordingMounts();
				for (const reports of [
					yield* over(rec, inspectCheckouts(set, { fetch: true, names: ["inner"] })),
					yield* over(rec, mountCheckouts(set, { names: ["inner"] })),
					yield* over(rec, updateCheckouts(set, { names: ["inner"] })),
				]) {
					assert.strictEqual(reports[0]?.state, "invalid");
					assert.deepStrictEqual(reports[0]?.reason, Option.some("invalid"));
					assert.deepStrictEqual(reports[0]?.action, Option.none());
				}
				assert.deepStrictEqual(rec.calls, [], "zero plumbing calls for an invalid checkout");
				// The valid sibling is still handed over.
				yield* over(rec, mountCheckouts(set, { names: [] }));
				assert.deepStrictEqual(
					rec.calls.map((c) => c.spec.name),
					["outer"],
				);
			}),
		),
	);
});

describe("a file in the way of a checkout", () => {
	it.effect("is reported on the row and in the envelope, for the list and for an update that skips", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(dir, checkout("alpha", 'kind = "clone"'));
				const rec = recordingMounts({
					inspect: () => Effect.succeed({ _tag: "Directory", file: true }),
					update: () => Effect.succeed(outcome("skipped", { state: { _tag: "Directory", file: true } })),
				});
				const listed = yield* over(rec, inspectCheckouts(set, { fetch: false, names: [] }));
				assert.strictEqual(listed[0]?.state, "unmanaged-directory");
				assert.strictEqual(listed[0]?.fileInTheWay, true);
				const updated = yield* over(rec, updateCheckouts(set, { names: [] }));
				assert.strictEqual(updated[0]?.fileInTheWay, true);
				const envelope = bundlesEnvelope({
					okfitVersion: "0.0.0",
					command: "bundles",
					projectRoot: dir,
					checkouts: listed,
				});
				assert.strictEqual(envelope.checkouts[0]?.file_in_the_way, true);
				// a plain directory carries no mark
				const plain = yield* over(
					recordingMounts({ inspect: () => Effect.succeed({ _tag: "Directory" }) }),
					inspectCheckouts(set, { fetch: false, names: [] }),
				);
				assert.isUndefined(plain[0]?.fileInTheWay);
			}),
		),
	);
});

describe("unmanaged checkouts", () => {
	it.effect("are inspected (never fetched, even under --fetch) and never mounted or updated", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(dir, checkout("ref", 'kind = "path"', "ref") + checkout("gone", "", "gone"), {
					"ref/readme.md": "r",
				});
				const rec = recordingMounts({ inspect: () => Effect.succeed({ _tag: "Directory" }) });
				const listed = yield* over(rec, inspectCheckouts(set, { fetch: true, names: [] }));
				assert.deepStrictEqual(
					rec.calls.map((c) => [c.op, c.spec.name, c.fetch]),
					[["inspect", "ref", false]],
				);
				assert.deepStrictEqual(
					listed.map((r) => [r.name, r.state, r.managed]),
					[
						["ref", "unmanaged-directory", false],
						["gone", "missing", false],
					],
				);
				for (const run of [mountCheckouts, updateCheckouts]) {
					const reports = yield* over(rec, run(set, { names: [] }));
					for (const report of reports) {
						assert.deepStrictEqual(report.reason, Option.some("unmanaged"));
						assert.deepStrictEqual(report.action, Option.none());
					}
				}
				assert.isTrue(
					rec.calls.every((c) => c.op === "inspect" && c.spec.name === "ref" && c.fetch === false),
					"only read-only inspects, one checkout, no fetch",
				);
			}),
		),
	);
});

describe("access", () => {
	it.effect("a read checkout is still mounted and updated", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(dir, checkout("refs", 'kind = "clone"\naccess = "read"'));
				assert.strictEqual(set.checkouts[0]?.access, "read");
				const rec = recordingMounts();
				const mounted = yield* over(rec, mountCheckouts(set, { names: [] }));
				const updated = yield* over(rec, updateCheckouts(set, { names: [] }));
				assert.deepStrictEqual(
					rec.calls.map((c) => c.op),
					["mount", "update"],
				);
				assert.deepStrictEqual(mounted[0]?.action, Option.some("cloned"));
				assert.deepStrictEqual(updated[0]?.action, Option.some("unchanged"));
			}),
		),
	);
});

describe("the spec handed to the plumbing", () => {
	it.effect(
		"carries the URL as written, the branch, the files to check out (with the okfit config) and the real path",
		() =>
			withDir("okfit-run-", (dir) =>
				Effect.gen(function* () {
					const real = join(dir, "real-vendor");
					yield* writeTree(dir, { "real-vendor/keep": "k" });
					yield* Effect.promise(() => symlink(real, join(dir, "vendor")));
					const set = yield* project(
						dir,
						checkout("alpha", 'kind = "clone"\nsparse = ["docs/xx", "README.md"]\nbranch = "dev"', "vendor/alpha") +
							// Choosing bundles chooses no files: they may sit in any folder of the repository.
							checkout("bravo", 'kind = "clone"\nbundles = ["xx"]', "bravo"),
					);
					const rec = recordingMounts();
					yield* over(rec, mountCheckouts(set, { names: [] }));
					const [a, b] = rec.calls.map((c) => c.spec);
					assert.strictEqual(a?.url, "https://github.com/o/alpha.git");
					assert.deepStrictEqual(
						a?.sparse,
						Option.some(["docs/xx", "README.md", ".okfit.toml", "okfit.toml", ".config/okfit.toml"]),
					);
					assert.deepStrictEqual(a?.branch, Option.some("dev"));
					assert.strictEqual(
						a?.path,
						join(real, "alpha"),
						"the path the resolver resolved: the link inside the project is followed once, here",
					);
					assert.deepStrictEqual(b?.sparse, Option.none());
					assert.deepStrictEqual(b?.branch, Option.none());
					assert.strictEqual(b?.path, join(dir, "bravo"));
					// The report still shows the declared (lexical) path.
					const reports = yield* over(rec, inspectCheckouts(set, { fetch: false, names: ["alpha"] }));
					assert.strictEqual(reports[0]?.path, "vendor/alpha");
				}),
			),
	);

	it.effect("a url key is where the checkout is fetched from; without one the URL is derived from repo", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(
					dir,
					checkout("alpha", 'kind = "clone"\nurl = "file:///srv/a.git"') +
						checkout("bravo", 'kind = "clone"\nurl = "../mirror/b.git"') +
						checkout("charlie", 'kind = "clone"\nurl = "git@ghe.example.com:o/c.git"') +
						checkout("delta", 'kind = "clone"'),
				);
				assert.deepStrictEqual(set.checkouts[0]?.url, Option.some("file:///srv/a.git"));
				assert.deepStrictEqual(set.checkouts[3]?.url, Option.none());
				const rec = recordingMounts();
				yield* over(rec, mountCheckouts(set, { names: [] }));
				assert.deepStrictEqual(
					rec.calls.map((c) => c.spec.url),
					[
						"file:///srv/a.git",
						join(dir, "../mirror/b.git"),
						"git@ghe.example.com:o/c.git",
						"https://github.com/o/delta.git",
					],
				);
			}),
		),
	);

	it.effect("a url wins over a repoRaw, and repo is still what the report shows", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(dir, checkout("alpha", 'kind = "clone"\nurl = "file:///srv/a.git"'));
				const first = set.checkouts[0];
				if (first === undefined) return assert.fail("no checkout");
				const rec = recordingMounts();
				const reports = yield* over(
					rec,
					mountCheckouts({ ...set, checkouts: [{ ...first, repoRaw: "https://elsewhere/o/x.git" }] }, { names: [] }),
				);
				assert.strictEqual(rec.calls[0]?.spec.url, "file:///srv/a.git");
				assert.strictEqual(reports[0]?.repo, "github.com/o/alpha");
			}),
		),
	);
});

describe("the boundary of a submodule", () => {
	const submodule = (name: string, path: string) => checkout(name, 'kind = "submodule"', path);

	it.effect("outside the project root is a config error before any call", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const root = join(dir, "project");
				yield* Effect.promise(() => mkdir(root));
				initRepo(root);
				const set = yield* project(root, submodule("outside", "../outside-sub"));
				const rec = recordingMounts();
				const error = yield* failureOf(over(rec, mountCheckouts(set, { names: [] })));
				assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
				assert.include(error.message, "outside the project root");
				assert.deepStrictEqual(rec.calls, []);
				const updated = yield* failureOf(over(rec, updateCheckouts(set, { names: [] })));
				assert.strictEqual((updated as BundleSetConfigError)._tag, "BundleSetConfigError");
				// The list reports it as the checkout's own row instead.
				const [row] = yield* over(rec, inspectCheckouts(set, { fetch: false, names: [] }));
				assert.strictEqual(row?.state, "invalid");
				assert.deepStrictEqual(row?.reason, Option.some("config"));
				assert.deepStrictEqual(rec.calls, []);
			}),
		),
	);

	it.effect("through a consumer link that leaves the project root is a config error before any call", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const root = join(dir, "project");
				yield* Effect.promise(() => mkdir(root));
				yield* writeTree(dir, { "outside/x": "x" });
				yield* Effect.promise(() => symlink(join(dir, "outside"), join(root, "link")));
				initRepo(root);
				const set = yield* project(root, submodule("vialink", "link/sub"));
				const rec = recordingMounts();
				const error = yield* failureOf(over(rec, mountCheckouts(set, { names: [] })));
				assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
				assert.include(error.message, "outside the project root");
				assert.deepStrictEqual(rec.calls, []);
			}),
		),
	);

	it.effect("through a consumer link that stays inside the project is placed at its real path", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "real/keep": "k" });
				yield* Effect.promise(() => symlink(join(dir, "real"), join(dir, "link")));
				initRepo(dir);
				const set = yield* project(dir, submodule("subm", "link/sub"));
				const rec = recordingMounts();
				yield* over(rec, mountCheckouts(set, { names: [] }));
				assert.strictEqual(rec.calls[0]?.spec.path, join(dir, "real", "sub"));
				assert.strictEqual(rec.calls[0]?.spec.superproject, dir);
				assert.strictEqual(rec.calls[0]?.spec.kind, "submodule");
			}),
		),
	);

	it.effect(
		"in a project that is no git work tree cannot be managed; a clone works with the project as superproject",
		() =>
			withDir("okfit-run-", (dir) =>
				Effect.gen(function* () {
					const set = yield* project(dir, submodule("subm", "s"));
					const rec = recordingMounts();
					const error = yield* failureOf(over(rec, mountCheckouts(set, { names: [] })));
					assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
					assert.include(error.message, "not inside a git work tree");
					assert.deepStrictEqual(rec.calls, []);
					const cloneSet = yield* project(dir, checkout("charlie", 'kind = "clone"'));
					yield* over(rec, mountCheckouts(cloneSet, { names: [] }));
					assert.strictEqual(rec.calls[0]?.spec.superproject, dir);
				}),
			),
	);

	it.effect("inside another declared checkout is a config error", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				const set = yield* project(dir, checkout("outer", 'kind = "clone"') + submodule("inner", "outer/inner"), {
					"outer/readme.md": "r",
				});
				const rec = recordingMounts();
				const error = yield* failureOf(over(rec, mountCheckouts(set, { names: ["inner"] })));
				assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
				assert.include(error.message, 'inside checkout "outer"');
				assert.deepStrictEqual(rec.calls, []);
			}),
		),
	);

	it.effect("a project inside a larger work tree uses that work tree as the superproject", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				const sub = join(dir, "packages", "app");
				yield* writeTree(dir, { "packages/app/okfit.toml": submodule("subm", "vendor/s") });
				yield* Effect.promise(() => writeFile(join(dir, "packages", "app", "okfit.local.toml"), ""));
				const set = yield* setAt(sub);
				const rec = recordingMounts();
				yield* over(rec, mountCheckouts(set, { names: [] }));
				assert.strictEqual(rec.calls[0]?.spec.superproject, dir);
				assert.strictEqual(rec.calls[0]?.spec.path, join(sub, "vendor", "s"));
			}),
		),
	);
});

describe("the boundary of a clone", () => {
	it.effect("may sit outside the project (the consumer's own links are followed)", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const root = join(dir, "project");
				yield* Effect.promise(() => mkdir(root));
				const set = yield* project(root, checkout("priv", 'kind = "clone"', "../private-okf"));
				const rec = recordingMounts();
				yield* over(rec, mountCheckouts(set, { names: [] }));
				assert.strictEqual(rec.calls[0]?.spec.path, join(dir, "private-okf"));
				assert.strictEqual(rec.calls[0]?.spec.superproject, root);
				const [report] = yield* over(rec, inspectCheckouts(set, { fetch: false, names: [] }));
				assert.strictEqual(report?.path, join(dir, "private-okf"), "outside the project: absolute");
			}),
		),
	);

	it.effect(
		"may not be the project root or contain it: slice 1 refuses the set, and a hand-built entry is refused here too",
		() =>
			withDir("okfit-run-", (dir) =>
				Effect.gen(function* () {
					const root = join(dir, "project");
					yield* Effect.promise(() => mkdir(root));
					const refused = yield* failureOf(project(root, checkout("self", 'kind = "clone"', ".")));
					assert.strictEqual((refused as BundleSetConfigError)._tag, "BundleSetConfigError");
					const ok = yield* project(root, checkout("charlie", 'kind = "clone"', "charlie"));
					const first = ok.checkouts[0];
					if (first === undefined) return assert.fail("no checkout");
					for (const real of [root, dir]) {
						const rec = recordingMounts();
						const error = yield* failureOf(
							over(rec, mountCheckouts({ ...ok, checkouts: [{ ...first, real }] }, { names: [] })),
						);
						assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
						assert.deepStrictEqual(rec.calls, []);
					}
				}),
			),
	);
});

describe("a checkout may not sit inside another declared checkout", () => {
	const refusedBoth = (error: BundleSetConfigError, inner: string, outer: string) => {
		assert.strictEqual(error._tag, "BundleSetConfigError");
		assert.include(error.message, inner);
		assert.include(error.message, outer);
	};

	it.effect("a clone inside an unmanaged path checkout is refused naming both", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(
					dir,
					checkout("plain", 'kind = "path"') + checkout("inner", 'kind = "clone"', "plain/inner"),
					{ "plain/readme.md": "r" },
				);
				const rec = recordingMounts();
				const error = yield* failureOf(over(rec, mountCheckouts(set, { names: ["inner"] })));
				refusedBoth(error as BundleSetConfigError, "inner", "plain");
				assert.deepStrictEqual(rec.calls, []);
			}),
		),
	);

	it.effect("a clone inside a managed clone, the inner declared first, is refused naming both", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(
					dir,
					checkout("inner", 'kind = "clone"', "outer/inner") + checkout("outer", 'kind = "clone"'),
					{ "outer/readme.md": "r" },
				);
				const rec = recordingMounts();
				const error = yield* failureOf(over(rec, mountCheckouts(set, { names: [] })));
				refusedBoth(error as BundleSetConfigError, "inner", "outer");
				assert.deepStrictEqual(rec.calls, []);
				// The outer one alone is refused too: a managed checkout may not contain another declared checkout.
				const outerAlone = yield* failureOf(over(rec, mountCheckouts(set, { names: ["outer"] })));
				refusedBoth(outerAlone as BundleSetConfigError, "inner", "outer");
				assert.deepStrictEqual(rec.calls, []);
			}),
		),
	);
});

describe("a managed checkout may not contain another declared checkout either", () => {
	const both = (error: BundleSetConfigError, a: string, b: string) => {
		assert.strictEqual(error._tag, "BundleSetConfigError");
		assert.include(error.message, a);
		assert.include(error.message, b);
	};
	const nested = (extra = "") =>
		checkout("parentx", 'kind = "clone"', "vendor") + checkout("childx", `kind = "clone"${extra}`, "vendor/x");

	it.effect("the parent named alone, the child named alone and both are refused naming both checkouts", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(dir, nested(), { "vendor/readme.md": "r" });
				const rec = recordingMounts();
				for (const names of [["parentx"], ["childx"], ["parentx", "childx"], []]) {
					const error = yield* failureOf(over(rec, mountCheckouts(set, { names })));
					both(error as BundleSetConfigError, "parentx", "childx");
				}
				assert.deepStrictEqual(rec.calls, []);
			}),
		),
	);

	it.effect("two checkouts at one real path are refused too", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(
					dir,
					checkout("onex", 'kind = "clone"', "same") + checkout("twox", 'kind = "clone"', "same"),
				);
				const rec = recordingMounts();
				const error = yield* failureOf(over(rec, mountCheckouts(set, { names: ["onex"] })));
				both(error as BundleSetConfigError, "onex", "twox");
				assert.deepStrictEqual(rec.calls, []);
			}),
		),
	);

	it.effect(
		"an unmanaged checkout holding a managed one is refused; an unmanaged one holding an unmanaged one is fine",
		() =>
			withDir("okfit-run-", (dir) =>
				Effect.gen(function* () {
					const refused = yield* project(
						dir,
						checkout("plainx", 'kind = "path"', "vendor") + checkout("childx", 'kind = "clone"', "vendor/x"),
						{ "vendor/readme.md": "r" },
					);
					const rec = recordingMounts();
					const error = yield* failureOf(over(rec, mountCheckouts(refused, { names: ["childx"] })));
					both(error as BundleSetConfigError, "plainx", "childx");
					const fine = yield* project(
						dir,
						checkout("plainx", 'kind = "path"', "vendor") + checkout("plainy", 'kind = "path"', "vendor/x"),
					);
					const reports = yield* over(rec, mountCheckouts(fine, { names: [] }));
					assert.deepStrictEqual(
						reports.map((r) => r.reason),
						[Option.some("unmanaged"), Option.some("unmanaged")],
					);
				}),
			),
	);

	it.effect("an invalid holder is no holder: both rows are invalid and nothing reaches the plumbing", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "elsewhere/x.md": "x", "base/readme.md": "r" });
				yield* Effect.promise(() => symlink(join(dir, "elsewhere"), join(dir, "base", "out")));
				const set = yield* project(
					dir,
					checkout("basex", 'kind = "clone"', "base") +
						checkout("outerx", 'kind = "clone"', "base/out/outerx") +
						checkout("innerx", 'kind = "clone"', "base/out/outerx/innerx"),
				);
				assert.deepStrictEqual(
					set.checkouts.map((c) => c.state),
					["present", "invalid", "invalid"],
				);
				const rec = recordingMounts();
				const reports = yield* over(rec, mountCheckouts(set, { names: ["outerx", "innerx"] }));
				assert.deepStrictEqual(
					reports.map((r) => r.state),
					["invalid", "invalid"],
				);
				assert.deepStrictEqual(rec.calls, []);
			}),
		),
	);
});

describe("a managed checkout may not sit inside a bundle the consumer itself holds", () => {
	const refusedInside = (toml: string, files: Record<string, string>, bundle: string, name: string) =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(dir, toml, files);
				const rec = recordingMounts();
				const error = yield* failureOf(over(rec, mountCheckouts(set, { names: [name] })));
				assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
				assert.include(error.message, name);
				assert.include(error.message, `"${bundle}"`);
				assert.deepStrictEqual(rec.calls, []);
			}),
		);

	it.effect("a clone at okf/x inside the project's own [bundle] is refused", () =>
		refusedInside(
			[`[bundle]\npath = "okf"\n`, checkout("insidex", 'kind = "clone"', "okf/x")].join(""),
			{ "okf/index.md": "i" },
			"okf",
			"insidex",
		),
	);

	it.effect("the own bundle's directory not existing yet does not let a clone create it", () =>
		refusedInside(
			[`[bundle]\npath = "okf"\n`, checkout("insidex", 'kind = "clone"', "okf/x")].join(""),
			{},
			"okf",
			"insidex",
		),
	);

	it.effect("a clone inside a directly declared [bundles.<n>] is refused", () =>
		refusedInside(
			[
				'[bundle]\npath = "okf"\n[bundles.direct]\npath = "direct"\n',
				checkout("insidex", 'kind = "clone"', "direct/x"),
			].join(""),
			{ "okf/index.md": "i", "direct/okfit.toml": "" },
			"direct",
			"insidex",
		),
	);

	it.effect("a checkout at a bundle's own root is legal: it contributes that bundle", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(
					dir,
					['[bundle]\npath = "kb"\n', checkout("kbclone", 'kind = "clone"', "kb")].join(""),
				);
				const rec = recordingMounts();
				yield* over(rec, mountCheckouts(set, { names: [] }));
				assert.deepStrictEqual(
					rec.calls.map((c) => c.spec.name),
					["kbclone"],
				);
			}),
		),
	);
});

describe("containment rules that go through a link or a nested bundle directory", () => {
	it.effect("a clone declared through an alias that resolves inside another checkout is refused naming both", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "outer/readme.md": "r" });
				yield* Effect.promise(() => symlink(join(dir, "outer"), join(dir, "alias")));
				const set = yield* project(
					dir,
					checkout("outerx", 'kind = "clone"', "outer") + checkout("innerx", 'kind = "clone"', "alias/innerx"),
				);
				const rec = recordingMounts();
				const error = yield* failureOf(over(rec, mountCheckouts(set, { names: ["innerx"] })));
				assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
				assert.include(error.message, "innerx");
				assert.include(error.message, "outerx");
				assert.deepStrictEqual(rec.calls, []);
			}),
		),
	);

	it.effect("a clone inside the REAL root of a consumer-held bundle declared through a link is refused", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okf/index.md": "i", "real-bundle/okfit.toml": "" });
				yield* Effect.promise(() => symlink(join(dir, "real-bundle"), join(dir, "alias-bundle")));
				const set = yield* project(
					dir,
					[
						'[bundle]\npath = "okf"\n[bundles.direct]\npath = "alias-bundle"\n',
						checkout("insidex", 'kind = "clone"', "real-bundle/x"),
					].join(""),
				);
				const direct = set.bundles.find((bundle) => bundle.name === "direct");
				assert.notStrictEqual(direct?.realRoot, direct?.root, "the bundle's real root differs from its written root");
				const rec = recordingMounts();
				const error = yield* failureOf(over(rec, mountCheckouts(set, { names: ["insidex"] })));
				assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
				assert.include(error.message, '"direct"');
				assert.deepStrictEqual(rec.calls, []);
			}),
		),
	);

	it.effect("a bundle directory inside a checkout leaves the clone legal", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(
					dir,
					[
						'[bundle]\npath = "okf"\n[bundles.inner]\npath = "kb/inner"\n',
						checkout("kbclone", 'kind = "clone"', "kb"),
					].join(""),
					{ "okf/index.md": "i" },
				);
				const rec = recordingMounts();
				yield* over(rec, mountCheckouts(set, { names: [] }));
				assert.deepStrictEqual(
					rec.calls.map((c) => c.spec.name),
					["kbclone"],
				);
			}),
		),
	);
});

describe("a path under .git is refused, whatever its case", () => {
	const gitDirCases: ReadonlyArray<readonly [string, string]> = [
		["upper case", ".GIT/foo"],
		["mixed case", ".Git/foo"],
		["a nested segment", "vendor/.git/x"],
		["the last segment", "vendor/.git"],
		["a trailing space", ".git /foo"],
		["a trailing dot", ".git./foo"],
		["trailing dots and spaces in any case", ".GIT. ./foo"],
	];
	for (const kind of ["clone", "submodule"] as const) {
		for (const [label, written] of gitDirCases) {
			it.effect(`${kind}: ${label} (${written})`, () =>
				withDir("okfit-run-", (dir) =>
					Effect.gen(function* () {
						initRepo(dir);
						const set = yield* project(dir, checkout("gitty", `kind = "${kind}"`, written));
						const rec = recordingMounts();
						const error = yield* failureOf(over(rec, mountCheckouts(set, { names: [] })));
						assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
						assert.include(error.message, ".git");
						assert.deepStrictEqual(rec.calls, []);
					}),
				),
			);
		}
	}

	it.effect("a consumer link whose target is inside .git is refused by the real path", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				yield* makeDirs(dir, [".git/hooks-x"]);
				yield* Effect.promise(() => symlink(join(dir, ".git", "hooks-x"), join(dir, "link")));
				const set = yield* project(dir, checkout("viagit", 'kind = "clone"', "link/foo"));
				const rec = recordingMounts();
				const error = yield* failureOf(over(rec, mountCheckouts(set, { names: [] })));
				assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
				assert.include(error.message, ".git");
				assert.deepStrictEqual(rec.calls, []);
			}),
		),
	);
});

describe("what the local config may change on a submodule", () => {
	const SUB = checkout("docsub", 'kind = "submodule"');
	const localSets = (extra: string) => `[checkouts.docsub]\n${extra}\n`;
	const refused = [
		["kind", 'kind = "clone"'],
		["path", 'path = "elsewhere/docs2"'],
		["repo", 'repo = "o/other"'],
		["branch", 'branch = "dev"'],
	] as const;

	for (const [key, line] of refused) {
		// `kind = "clone"` leaves the checkout a clone (allowed, below); the other keys keep the submodule.
		if (key === "kind") continue;
		it.effect(`refuses ${key}, naming the key, the checkout and the local file`, () =>
			withDir("okfit-run-", (dir) =>
				Effect.gen(function* () {
					initRepo(dir);
					const set = yield* project(dir, SUB, {}, localSets(line));
					assert.strictEqual(set.checkouts[0]?.kind, "submodule");
					const rec = recordingMounts();
					const error = yield* failureOf(over(rec, mountCheckouts(set, { names: [] })));
					assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
					assert.include(error.message, `"${key}"`);
					assert.include(error.message, "docsub");
					assert.include(error.message, "okfit.local.toml");
					assert.notInclude(error.message, dir, "the local file is named project-relative");
					assert.deepStrictEqual(rec.calls, []);
				}),
			),
		);
	}

	it.effect("refuses a key by presence, even to the very value the project already has", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				const set = yield* project(dir, SUB, {}, localSets('path = "docsub"\nkind = "submodule"'));
				assert.deepStrictEqual(set.checkouts[0]?.localKeys?.slice().sort(), ["kind", "path"]);
				const rec = recordingMounts();
				const error = yield* failureOf(over(rec, mountCheckouts(set, { names: [] })));
				assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
				assert.match(error.message, /sets "(kind|path)"/);
				assert.deepStrictEqual(rec.calls, []);
			}),
		),
	);

	it.effect("refuses a local file that turns a clone or a path checkout into a submodule (kind)", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				for (const declared of ['kind = "clone"', 'kind = "path"', ""]) {
					const set = yield* project(
						dir,
						checkout("docsub", declared),
						{ "docsub/x": "x" },
						localSets('kind = "submodule"'),
					);
					assert.strictEqual(set.checkouts[0]?.kind, "submodule");
					assert.strictEqual(set.checkouts[0]?.declaredIn, "project");
					const rec = recordingMounts();
					const error = yield* failureOf(over(rec, mountCheckouts(set, { names: [] })));
					assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
					assert.include(error.message, '"kind"');
					assert.include(error.message, "docsub");
					assert.deepStrictEqual(rec.calls, []);
				}
			}),
		),
	);

	it.effect("a local file may set url on a clone, never on a submodule", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				const clone = yield* project(dir, checkout("docsub", 'kind = "clone"'), {}, localSets('url = "git@h:o/n.git"'));
				const rec = recordingMounts();
				yield* over(rec, mountCheckouts(clone, { names: [] }));
				assert.strictEqual(rec.calls[0]?.spec.url, "git@h:o/n.git");
				const sub = yield* project(dir, SUB, {}, localSets('url = "git@h:o/n.git"'));
				const rec2 = recordingMounts();
				const error = yield* failureOf(over(rec2, mountCheckouts(sub, { names: [] })));
				assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
				assert.include(error.message, '"url"');
				assert.deepStrictEqual(rec2.calls, []);
			}),
		),
	);

	it.effect("allows access, bundles, purpose, layout and start_here", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				const set = yield* project(
					dir,
					SUB,
					{},
					localSets('access = "read-write"\nbundles = ["kb"]\npurpose = "p"\nlayout = "l"\nstart_here = "s"'),
				);
				const rec = recordingMounts();
				yield* over(rec, mountCheckouts(set, { names: [] }));
				assert.strictEqual(rec.calls.length, 1);
				assert.strictEqual(rec.calls[0]?.spec.kind, "submodule");
			}),
		),
	);

	it.effect("allows a local file to take over a path or clone checkout as a clone, and to move a clone", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const takeover = yield* project(
					dir,
					checkout("docsub", 'kind = "path"'),
					{ "docsub/x": "x" },
					localSets('kind = "clone"'),
				);
				assert.strictEqual(takeover.checkouts[0]?.kind, "clone");
				const rec = recordingMounts();
				yield* over(rec, mountCheckouts(takeover, { names: [] }));
				assert.strictEqual(rec.calls.length, 1);
				const moved = yield* project(
					dir,
					checkout("docsub", 'kind = "clone"'),
					{},
					localSets('path = "elsewhere/docs2"'),
				);
				const rec2 = recordingMounts();
				yield* over(rec2, mountCheckouts(moved, { names: [] }));
				assert.strictEqual(rec2.calls[0]?.spec.path, join(dir, "elsewhere", "docs2"));
			}),
		),
	);
});

describe("a submodule declared in the local config", () => {
	it.effect("is a config error naming the checkout and saying to use kind = clone", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				const set = yield* project(
					dir,
					'[bundle]\npath = "okf"\n',
					{ "okf/index.md": "x" },
					checkout("mine", 'kind = "submodule"'),
				);
				assert.strictEqual(set.checkouts[0]?.declaredIn, "local");
				const rec = recordingMounts();
				const error = yield* failureOf(over(rec, mountCheckouts(set, { names: [] })));
				assert.strictEqual((error as BundleSetConfigError)._tag, "BundleSetConfigError");
				assert.include(error.message, 'checkout "mine"');
				assert.notInclude(error.message, dir, "no absolute local path in a config message");
				assert.include(error.message, 'kind = "clone"');
				assert.deepStrictEqual(rec.calls, []);
			}),
		),
	);

	it.effect("a local clone is fine", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(
					dir,
					'[bundle]\npath = "okf"\n',
					{ "okf/index.md": "x" },
					checkout("mine", 'kind = "clone"'),
				);
				const rec = recordingMounts();
				yield* over(rec, mountCheckouts(set, { names: [] }));
				assert.strictEqual(rec.calls.length, 1);
			}),
		),
	);
});

describe("list mode reports a config error as that checkout's row", () => {
	const mine = checkout("mine", 'kind = "submodule"');

	it.effect(
		"a submodule declared in the local file: invalid / config row with the message, no call; the list goes on",
		() =>
			withDir("okfit-run-", (dir) =>
				Effect.gen(function* () {
					initRepo(dir);
					const set = yield* project(dir, checkout("fine", 'kind = "clone"'), { "fine/x": "x" }, mine);
					const rec = recordingMounts();
					const rows = yield* over(rec, inspectCheckouts(set, { fetch: false, names: [] }));
					const row = rows.find((r) => r.name === "mine");
					assert.strictEqual(row?.state, "invalid");
					assert.deepStrictEqual(row?.reason, Option.some("config"));
					assert.deepStrictEqual(row?.action, Option.none());
					assert.include(
						Option.getOrElse(row?.detail ?? Option.none(), () => ""),
						'kind = "clone"',
					);
					assert.deepStrictEqual(
						rec.calls.map((c) => c.spec.name),
						["fine"],
						"the other checkout was still inspected, the misconfigured one never reached the plumbing",
					);
				}),
			),
	);

	it.effect("a submodule outside the project, and one in a project that is no work tree, are rows too", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const root = join(dir, "project");
				yield* Effect.promise(() => mkdir(root));
				const plain = yield* project(root, checkout("insub", 'kind = "submodule"'));
				const rec = recordingMounts();
				const [row] = yield* over(rec, inspectCheckouts(plain, { fetch: false, names: [] }));
				assert.deepStrictEqual(row?.reason, Option.some("config"));
				assert.include(
					Option.getOrElse(row?.detail ?? Option.none(), () => ""),
					"not inside a git work tree",
				);
				assert.notInclude(
					Option.getOrElse(row?.detail ?? Option.none(), () => ""),
					root,
					"no absolute path in detail",
				);
				initRepo(root);
				const outside = yield* project(root, checkout("outsub", 'kind = "submodule"', "../outside-sub"));
				const [row2] = yield* over(rec, inspectCheckouts(outside, { fetch: false, names: [] }));
				assert.strictEqual(row2?.state, "invalid");
				assert.include(
					Option.getOrElse(row2?.detail ?? Option.none(), () => ""),
					"outside the project root",
				);
				assert.notInclude(
					Option.getOrElse(row2?.detail ?? Option.none(), () => ""),
					root,
					"no absolute path in detail",
				);
				assert.deepStrictEqual(rec.calls, []);
			}),
		),
	);

	it.effect("mount and update fail the run only for a checkout in the selection", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				const set = yield* project(dir, checkout("fine", 'kind = "clone"'), { "fine/x": "x" }, mine);
				const rec = recordingMounts();
				const reports = yield* over(rec, mountCheckouts(set, { names: ["fine"] }));
				assert.deepStrictEqual(
					reports.map((r) => r.name),
					["fine"],
				);
				for (const run of [mountCheckouts, updateCheckouts]) {
					const everything = yield* failureOf(over(rec, run(set, { names: [] })));
					assert.strictEqual((everything as BundleSetConfigError)._tag, "BundleSetConfigError");
					const named = yield* failureOf(over(rec, run(set, { names: ["mine"] })));
					assert.strictEqual((named as BundleSetConfigError)._tag, "BundleSetConfigError");
				}
				assert.deepStrictEqual(
					rec.calls.map((c) => [c.op, c.spec.name]),
					[["mount", "fine"]],
					"the failed runs made no call",
				);
			}),
		),
	);
});

describe("the exit code of an invalid row", () => {
	it.effect("is 64 when the caller named the checkout, 0 when the run was over everything", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "elsewhere/x.md": "x", "outer/readme.md": "r" });
				yield* Effect.promise(() => symlink(join(dir, "elsewhere"), join(dir, "outer", "out")));
				initRepo(dir);
				const set = yield* project(
					dir,
					checkout("outer", 'kind = "clone"') +
						checkout("inner", 'kind = "clone"', "outer/out/inner") +
						checkout("misc", 'kind = "submodule"', "../misc-out"),
				);
				const rec = recordingMounts();
				const build = (rows: ReadonlyArray<(typeof set.checkouts)[number]["name"]>) =>
					Effect.map(over(rec, inspectCheckouts(set, { fetch: false, names: rows })), (checkouts) =>
						bundlesEnvelope({
							okfitVersion: "0.0.0",
							command: "bundles",
							projectRoot: dir,
							checkouts,
							named: rows.length > 0,
						}),
					);
				assert.strictEqual((yield* build([])).exit_code, 0, "no names: invalid rows stay 0");
				assert.strictEqual((yield* build(["inner"])).exit_code, 64, "a named slice-1 invalid row");
				assert.strictEqual((yield* build(["misc"])).exit_code, 64, "a named config row");
				assert.strictEqual((yield* build(["outer"])).exit_code, 0, "a named row that is fine");
			}),
		),
	);
});

describe("a failure to ask git about the project root", () => {
	it.effect("is a typed ProjectGitError carrying git's message, not 'not a repository'", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(dir, checkout("fine", 'kind = "clone"'));
				const rec = recordingMounts();
				const broken = Git.layerTest({
					treeIdentity: () =>
						Effect.fail(
							new GitCommandError({
								kind: "failed",
								args: ["rev-parse"],
								cwd: dir,
								stderr: "fatal: detected dubious ownership\n",
								detail: "fatal: detected dubious ownership\n",
							}),
						),
				});
				const error = yield* failureOf(
					mountCheckouts(set, { names: [] }).pipe(
						Effect.provide(Layer.mergeAll(rec.layer, broken, NodeServices.layer)),
					),
				);
				assert.strictEqual((error as { _tag: string })._tag, "ProjectGitError");
				assert.include(error.message, "dubious ownership");
				// git's own text ends in a newline; the error's message does not
				assert.isFalse(error.message.endsWith("\n"), JSON.stringify(error.message));
				assert.isFalse(jsonError(error, "0.0.0").error.message.endsWith("\n"));
				assert.deepStrictEqual(rec.calls, []);
				// A git failure of the `bundles` commands: exit 1, like a failure on one checkout.
				assert.strictEqual((error as unknown as Record<PropertyKey, unknown>)[Runtime.errorExitCode], 1);
				assert.strictEqual(jsonError(error, "0.0.0").exit_code, 1);
			}),
		),
	);
});

describe("git's output in the messages of a checkout run", () => {
	it.effect(
		"a failure to ask git about the project root prints no checkout path, git directory, token or credential",
		() =>
			withDir("okfit-run-", (dir) =>
				Effect.gen(function* () {
					const set = yield* project(dir, checkout("fine", 'kind = "clone"'));
					const failing = leakyGitFailure();
					assertLeaky(failing);
					const broken = Git.layerTest({ treeIdentity: () => Effect.fail(failing) });
					const error = yield* failureOf(
						mountCheckouts(set, { names: [] }).pipe(
							Effect.provide(Layer.mergeAll(recordingMounts().layer, broken, NodeServices.layer)),
						),
					);
					assert.strictEqual((error as { _tag: string })._tag, "ProjectGitError");
					assert.include(error.message, "fatal: bad object in");
					assertScrubbed(error.message, "ProjectGitError");
					assertScrubbed(jsonError(error, "0.0.0").error.message, "its JSON envelope");
				}),
			),
	);

	it.effect("a failure to ask git whether a submodule is stranded prints none of them either", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				const path = join(dir, "vendor", "docs");
				// A repository sits at the path, so `advise` asks git whether the submodule is initialised.
				yield* writeTree(dir, { "okfit.toml": checkout("docs", 'kind = "submodule"', "vendor/docs") });
				yield* makeDirs(dir, ["vendor/docs/.git"]);
				const set = yield* setAt(dir);
				const leak = { ...LEAK, checkout: path, gitDir: join(dir, ".git", "modules", "docs") };
				const failing = leakyGitFailure(leak, dir);
				assertLeaky(failing, leak);
				const git = Git.layerTest({
					treeIdentity: () =>
						Effect.succeed(Option.some(TreeIdentity.make({ toplevel: dir, commonDir: join(dir, ".git") }))),
					submoduleState: () => Effect.fail(failing),
				});
				const reports = yield* adviseCheckouts(set).pipe(
					Effect.provide(Layer.mergeAll(recordingMounts().layer, git, NodeServices.layer)),
				);
				const message = Option.getOrElse(reports[0]?.error ?? Option.none(), () => "");
				assert.include(message, "fatal: bad object in");
				assertScrubbed(message, "the stranded check", leak);
			}),
		),
	);
});

describe("leftover module text and defects", () => {
	it.effect("leftover_module is the plumbing's display text as it is, in both of its forms", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				const set = yield* project(
					dir,
					checkout("alpha", 'kind = "submodule"') + checkout("bravo", 'kind = "submodule"'),
				);
				const forms: Record<string, string> = {
					alpha: ".git/modules/docs",
					bravo: "<common git dir>/worktrees/wt/modules/docs",
				};
				const rec = recordingMounts({
					inspect: (spec) => Effect.succeed({ _tag: "Missing", leftoverModule: forms[spec.name] }),
					mount: (spec) =>
						Effect.succeed(
							outcome("skipped", {
								reason: Option.some("leftover-module"),
								state: { _tag: "Missing", leftoverModule: forms[spec.name] },
							}),
						),
				});
				for (const reports of [
					yield* over(rec, inspectCheckouts(set, { fetch: false, names: [] })),
					yield* over(rec, mountCheckouts(set, { names: [] })),
				]) {
					assert.deepStrictEqual(
						reports.map((r) => Option.getOrUndefined(r.leftoverModule)),
						[forms.alpha, forms.bravo],
					);
				}
			}),
		),
	);

	it.effect(
		"the list asks the plumbing about a managed checkout that is not mounted, never an unmanaged or invalid one",
		() =>
			withDir("okfit-run-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { "elsewhere/x.md": "x", "outer/readme.md": "r" });
					yield* Effect.promise(() => symlink(join(dir, "elsewhere"), join(dir, "outer", "out")));
					const set = yield* project(
						dir,
						checkout("managed", 'kind = "clone"') +
							checkout("plain", 'kind = "path"') +
							checkout("outer", 'kind = "clone"') +
							checkout("hostile", 'kind = "clone"', "outer/out/hostile"),
					);
					assert.strictEqual(set.checkouts.find((c) => c.name === "managed")?.state, "not-mounted");
					const rec = recordingMounts();
					yield* over(rec, inspectCheckouts(set, { fetch: true, names: [] }));
					assert.deepStrictEqual(
						rec.calls.map((c) => [c.op, c.spec.name, c.fetch]),
						[
							["inspect", "managed", false],
							["inspect", "outer", true],
						],
						"a managed checkout that is not mounted is read, never fetched; one that is mounted is fetched under --fetch",
					);
				}),
			),
	);

	it.effect("a defect in the mapping of one checkout is that row's error; the run goes on and exit_code is 1", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(dir, checkout("alpha", 'kind = "clone"') + checkout("bravo", 'kind = "clone"'));
				const rec = recordingMounts({
					mount: (spec) =>
						// A state of an unexpected shape: nothing at all where the plumbing promised an outcome.
						Effect.succeed((spec.name === "alpha" ? undefined : outcome("cloned")) as never),
				});
				const reports = yield* over(rec, mountCheckouts(set, { names: [] }));
				assert.isTrue(Option.isSome(reports[0]?.error ?? Option.none()));
				assert.isTrue(Option.getOrElse(reports[0]?.error ?? Option.none(), () => "").startsWith("internal error: "));
				assert.deepStrictEqual(reports[1]?.action, Option.some("cloned"));
				const envelope = bundlesEnvelope({
					okfitVersion: "0.0.0",
					command: "bundles mount",
					projectRoot: dir,
					checkouts: reports,
				});
				assert.strictEqual(envelope.exit_code, 1);
			}),
		),
	);

	it.effect("a defect thrown by the plumbing itself is that row's error, prefixed; the run goes on", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(dir, checkout("alpha", 'kind = "clone"') + checkout("bravo", 'kind = "clone"'));
				const rec = recordingMounts({
					mount: (spec) => (spec.name === "alpha" ? Effect.die(new Error("boom")) : Effect.succeed(outcome("cloned"))),
				});
				const reports = yield* over(rec, mountCheckouts(set, { names: [] }));
				assert.deepStrictEqual(reports[0]?.error, Option.some("internal error: boom"));
				assert.deepStrictEqual(reports[1]?.action, Option.some("cloned"));
			}),
		),
	);
});

describe("reports", () => {
	it.effect("map the plumbing's state: present, unmanaged-directory, missing, and unavailable beside its action", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(
					dir,
					checkout("alpha", 'kind = "clone"') +
						checkout("bravo", 'kind = "clone"') +
						checkout("charlie", 'kind = "clone"'),
					{ "alpha/x": "x", "bravo/x": "x" },
				);
				const states: Record<string, "Directory" | "Repository"> = { alpha: "Repository", bravo: "Directory" };
				const rec = recordingMounts({
					inspect: (spec) =>
						Effect.succeed(
							states[spec.name] === "Repository"
								? repositoryState()
								: states[spec.name] === "Directory"
									? { _tag: "Directory" as const }
									: { _tag: "Missing" as const },
						),
					mount: (spec) =>
						Effect.succeed(
							spec.name === "charlie"
								? outcome("unavailable", { state: { _tag: "Missing" }, detail: Option.some("remote refused") })
								: spec.name === "alpha"
									? outcome("skipped", { reason: Option.some("dirty") })
									: outcome("unavailable", { state: repositoryState() }),
						),
				});
				const listed = yield* over(rec, inspectCheckouts(set, { fetch: false, names: [] }));
				assert.deepStrictEqual(
					listed.map((r) => [r.state, Option.isSome(r.git), Option.isNone(r.action)]),
					[
						["present", true, true],
						["unmanaged-directory", false, true],
						["missing", false, true],
					],
				);
				const mounted = yield* over(rec, mountCheckouts(set, { names: [] }));
				assert.deepStrictEqual(
					mounted.map((r) => [r.state, r.action, r.reason, Option.isSome(r.git)]),
					[
						["present", Option.some("skipped"), Option.some("dirty"), true],
						["unavailable", Option.some("unavailable"), Option.none(), true],
						["unavailable", Option.some("unavailable"), Option.none(), false],
					],
				);
				assert.deepStrictEqual(mounted[2]?.detail, Option.some("remote refused"));
				assert.deepStrictEqual(
					mounted.map((r) => Option.isSome(r.error)),
					[false, false, false],
				);
			}),
		),
	);

	it.effect("list bundles with their state from the set passed in", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(dir, checkout("kb", 'kind = "clone"\nbundles = ["docs", "more"]'), {
					"kb/docs/index.md": "# d\n",
					"kb/docs/okfit.toml": "",
				});
				const rec = recordingMounts({ mount: () => Effect.succeed(outcome("fast-forwarded")) });
				const [report] = yield* over(rec, mountCheckouts(set, { names: [] }));
				assert.deepStrictEqual(report?.bundles, [
					{ name: "docs", state: "present" },
					{ name: "more", state: "not-mounted" },
				]);
			}),
		),
	);
});

describe("failures", () => {
	it.effect("one checkout failing is its own error and the others still run; exit_code is 1", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(
					dir,
					["alpha", "bravo", "charlie"].map((n) => checkout(n, 'kind = "clone"')).join(""),
				);
				const rec = recordingMounts({
					mount: (spec) =>
						spec.name === "bravo"
							? Effect.fail(gitFailure(spec.path, "network exploded"))
							: Effect.succeed(outcome("cloned")),
				});
				const reports = yield* over(rec, mountCheckouts(set, { names: [] }));
				assert.deepStrictEqual(
					rec.calls.map((c) => c.spec.name),
					["alpha", "bravo", "charlie"],
					"c ran after b failed",
				);
				assert.deepStrictEqual(
					reports.map((r) => Option.getOrUndefined(r.error)),
					[undefined, "network exploded", undefined],
				);
				const envelope = bundlesEnvelope({
					okfitVersion: "0.0.0",
					command: "bundles mount",
					projectRoot: dir,
					checkouts: reports,
				});
				assert.strictEqual(envelope.exit_code, 1);
				const clean = bundlesEnvelope({
					okfitVersion: "0.0.0",
					command: "bundles mount",
					projectRoot: dir,
					checkouts: reports.filter((r) => Option.isNone(r.error)),
				});
				assert.strictEqual(clean.exit_code, 0);
			}),
		),
	);

	it.effect("run one after another, never together", () =>
		withDir("okfit-run-", (dir) =>
			Effect.gen(function* () {
				const set = yield* project(
					dir,
					["alpha", "bravo", "charlie"].map((n) => checkout(n, 'kind = "clone"')).join(""),
				);
				const rec = recordingMounts();
				yield* over(rec, updateCheckouts(set, { names: [] }));
				assert.deepStrictEqual(rec.events, [
					"start update alpha",
					"end update alpha",
					"start update bravo",
					"end update bravo",
					"start update charlie",
					"end update charlie",
				]);
			}),
		),
	);
});

describe("the bundles envelope", () => {
	it.effect(
		"renders one of each: managed present submodule, managed missing clone, unmanaged directory, invalid, skipped, failed",
		() =>
			withDir("okfit-run-", (dir) =>
				Effect.gen(function* () {
					initRepo(dir);
					yield* writeTree(dir, { seed: "s" });
					commit(dir, "init", "2026-01-01T00:00:00Z");
					git(dir, ["config", "user.name", "Ada"]);
					yield* writeTree(dir, {
						"outer/readme.md": "r",
						"elsewhere/x.md": "x",
						"plain/readme.md": "p",
						"docs/vendor/docs/okfit.toml": "",
						"docs/vendor/docs/index.md": "# d\n",
						"real-vendor/keep": "k",
					});
					yield* Effect.promise(() => symlink(join(dir, "elsewhere"), join(dir, "outer", "out")));
					yield* Effect.promise(() => symlink(join(dir, "real-vendor"), join(dir, "link")));
					const toml =
						checkout("sub", 'kind = "submodule"\nbundles = ["docs"]\npurpose = "reference docs"', "docs/vendor") +
						checkout("fresh", 'kind = "clone"\nurl = "https://user:s3cret-token@example.com/o/fresh.git"', "fresh") +
						checkout("plain", 'kind = "path"\naccess = "read"', "plain") +
						checkout("outer", 'kind = "clone"', "outer") +
						checkout("hostile", 'kind = "clone"', "outer/out/hostile") +
						checkout("moved", 'kind = "clone"', "link/moved") +
						checkout("lonely", 'kind = "submodule"', "docs/lonely") +
						checkout("dirty", 'kind = "clone"', "dirty") +
						checkout("broken", 'kind = "clone"', "broken");
					const set = yield* project(dir, toml, { "dirty/f": "f", "broken/f": "f" });
					const rec = recordingMounts({
						mount: (spec) => {
							if (spec.name === "broken") return Effect.fail(gitFailure(spec.path, "fatal: unable to access"));
							if (spec.name === "lonely")
								return Effect.succeed(
									outcome("skipped", {
										reason: Option.some("leftover-module"),
										state: { _tag: "Missing", leftoverModule: ".git/modules/lonely" },
									}),
								);
							if (spec.name === "dirty")
								return Effect.succeed(
									outcome("skipped", {
										reason: Option.some("dirty"),
										state: repositoryState({
											dirty: true,
											urlMismatch: Option.some(""),
											nestedSubmodules: ["x/y"],
											followProblem: "origin/main has not been fetched",
										}),
									}),
								);
							if (spec.name === "sub")
								return Effect.succeed(
									outcome("initialized", {
										state: repositoryState({ pin: Option.some({ commit: "b".repeat(40), moved: false }) }),
									}),
								);
							return Effect.succeed(outcome("cloned"));
						},
						inspect: () => Effect.succeed({ _tag: "Directory" }),
					});
					const reports = yield* over(rec, mountCheckouts(set, { names: [] }));
					const envelope = bundlesEnvelope({
						okfitVersion: "0.0.0",
						command: "bundles mount",
						projectRoot: "/project",
						checkouts: reports,
					});
					assert.notInclude(
						JSON.stringify(envelope),
						"s3cret-token",
						"a url is never printed, it may carry credentials",
					);
					Schema.decodeUnknownSync(BundlesEnvelope)(envelope);
					// The absolute project root is the only path in the document; checkout paths are project-relative.
					assert.strictEqual(
						JSON.stringify(envelope, null, 2),
						`{
  "schema": 1,
  "okfit_version": "0.0.0",
  "engine_version": "0.0.0",
  "distribution": null,
  "command": "bundles mount",
  "project_root": "/project",
  "checkouts": [
    {
      "name": "sub",
      "repo": "github.com/o/sub",
      "path": "docs/vendor",
      "kind": "submodule",
      "managed": true,
      "access": "read",
      "declared_in": "project",
      "state": "present",
      "action": "initialized",
      "git": {
        "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "branch": "main",
        "following": "main",
        "ahead": 0,
        "behind": 0,
        "dirty": false,
        "fetched": true,
        "pin": {
          "commit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "moved": false
        }
      },
      "bundles": [
        {
          "name": "docs",
          "state": "present"
        }
      ],
      "purpose": "reference docs"
    },
    {
      "name": "fresh",
      "repo": "github.com/o/fresh",
      "path": "fresh",
      "kind": "clone",
      "managed": true,
      "access": "read",
      "declared_in": "project",
      "state": "present",
      "action": "cloned",
      "git": {
        "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "branch": "main",
        "following": "main",
        "ahead": 0,
        "behind": 0,
        "dirty": false,
        "fetched": true
      },
      "bundles": [],
      "url_set": true
    },
    {
      "name": "plain",
      "repo": "github.com/o/plain",
      "path": "plain",
      "kind": "path",
      "managed": false,
      "access": "read",
      "declared_in": "project",
      "state": "unmanaged-directory",
      "reason": "unmanaged",
      "bundles": [],
      "no_bundles": "it holds no okfit config (looked for .okfit.toml, okfit.toml and .config/okfit.toml)"
    },
    {
      "name": "outer",
      "repo": "github.com/o/outer",
      "path": "outer",
      "kind": "clone",
      "managed": true,
      "access": "read",
      "declared_in": "project",
      "state": "present",
      "action": "cloned",
      "git": {
        "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "branch": "main",
        "following": "main",
        "ahead": 0,
        "behind": 0,
        "dirty": false,
        "fetched": true
      },
      "bundles": [],
      "no_bundles": "it holds no okfit config (looked for .okfit.toml, okfit.toml and .config/okfit.toml)"
    },
    {
      "name": "hostile",
      "repo": "github.com/o/hostile",
      "path": "outer/out/hostile",
      "kind": "clone",
      "managed": true,
      "access": "read",
      "declared_in": "project",
      "state": "invalid",
      "reason": "invalid",
      "bundles": []
    },
    {
      "name": "moved",
      "repo": "github.com/o/moved",
      "path": "link/moved",
      "kind": "clone",
      "managed": true,
      "access": "read",
      "declared_in": "project",
      "state": "present",
      "action": "cloned",
      "git": {
        "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "branch": "main",
        "following": "main",
        "ahead": 0,
        "behind": 0,
        "dirty": false,
        "fetched": true
      },
      "bundles": [],
      "resolved_path": "real-vendor/moved"
    },
    {
      "name": "lonely",
      "repo": "github.com/o/lonely",
      "path": "docs/lonely",
      "kind": "submodule",
      "managed": true,
      "access": "read",
      "declared_in": "project",
      "state": "missing",
      "action": "skipped",
      "reason": "leftover-module",
      "bundles": [],
      "leftover_module": ".git/modules/lonely"
    },
    {
      "name": "dirty",
      "repo": "github.com/o/dirty",
      "path": "dirty",
      "kind": "clone",
      "managed": true,
      "access": "read",
      "declared_in": "project",
      "state": "present",
      "action": "skipped",
      "reason": "dirty",
      "git": {
        "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "branch": "main",
        "following": "main",
        "ahead": 0,
        "behind": 0,
        "dirty": true,
        "fetched": true,
        "no_origin": true,
        "nested_submodules": [
          "x/y"
        ],
        "follow_problem": "origin/main has not been fetched"
      },
      "bundles": [],
      "no_bundles": "it holds no okfit config (looked for .okfit.toml, okfit.toml and .config/okfit.toml)"
    },
    {
      "name": "broken",
      "repo": "github.com/o/broken",
      "path": "broken",
      "kind": "clone",
      "managed": true,
      "access": "read",
      "declared_in": "project",
      "state": "present",
      "error": "fatal: unable to access",
      "bundles": [],
      "no_bundles": "it holds no okfit config (looked for .okfit.toml, okfit.toml and .config/okfit.toml)"
    }
  ],
  "config_error": "1 checkout(s) cannot be mounted as declared: hostile; fix the config (see the invalid rows above)",
  "exit_code": 64
}`,
					);
				}),
			),
	);
});

describe("the envelope's account of how current the counts are", () => {
	const report = (git: ReturnType<typeof repositoryState>) => ({
		name: "a",
		repo: "o/a",
		path: "a",
		kind: "clone" as const,
		managed: true,
		access: "read" as const,
		declaredIn: "project" as const,
		state: "present" as const,
		git: Option.some(git as Extract<MountState, { _tag: "Repository" }>),
		bundles: [],
		action: Option.none(),
		reason: Option.none(),
		detail: Option.none(),
		error: Option.none(),
		purpose: Option.none(),
		urlSet: false,
		resolvedPath: Option.none(),
		leftoverModule: Option.none(),
	});
	const build = (git: ReturnType<typeof repositoryState>, setError?: string) =>
		bundlesEnvelope({
			okfitVersion: "0.0.0",
			command: "bundles mount",
			projectRoot: "/p",
			checkouts: [report(git)],
			...(setError === undefined ? {} : { setError }),
		});

	it.effect("carries fetched_now, fetch_problem and pin.staged only when set, and round-trips the schema", () =>
		Effect.sync(() => {
			const plain = build(repositoryState());
			assert.deepStrictEqual(plain.checkouts[0]?.git?.fetched_now, undefined);
			assert.isFalse("fetched_now" in (plain.checkouts[0]?.git ?? {}));
			assert.isFalse("fetch_problem" in (plain.checkouts[0]?.git ?? {}));
			assert.isFalse("set_error" in plain);
			const set = build(
				repositoryState({
					fetchedNow: true,
					fetchProblem: "fatal: gone",
					pin: Option.some({ commit: "c1", moved: false, staged: true }),
				}),
			);
			assert.strictEqual(set.checkouts[0]?.git?.fetched_now, true);
			assert.strictEqual(set.checkouts[0]?.git?.fetch_problem, "fatal: gone");
			assert.deepStrictEqual(set.checkouts[0]?.git?.pin, { commit: "c1", moved: false, staged: true });
			const unstaged = build(repositoryState({ pin: Option.some({ commit: "c1", moved: false }) }));
			assert.deepStrictEqual(unstaged.checkouts[0]?.git?.pin, { commit: "c1", moved: false });
			for (const envelope of [plain, set, unstaged]) {
				assert.deepStrictEqual(
					Schema.decodeUnknownSync(BundlesEnvelope)(Schema.encodeSync(BundlesEnvelope)(envelope)),
					envelope,
				);
			}
		}),
	);

	it.effect("set_error is carried and forces exit_code 64, over an otherwise clean run", () =>
		Effect.sync(() => {
			const clean = build(repositoryState());
			assert.strictEqual(clean.exit_code, 0);
			const failed = build(repositoryState(), 'bundle name "plan" is declared more than once');
			assert.strictEqual(failed.set_error, 'bundle name "plan" is declared more than once');
			assert.strictEqual(failed.exit_code, 64);
			assert.deepStrictEqual(
				Schema.decodeUnknownSync(BundlesEnvelope)(Schema.encodeSync(BundlesEnvelope)(failed)),
				failed,
			);
		}),
	);
});
