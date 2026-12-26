import { chmod, symlink } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import type { GitRecorder } from "@effected/git/testing";
import { GitFixture } from "@effected/git/testing";
import type { Diagnostic } from "@okfit/core";
import { Bundle, OkfitConfig } from "@okfit/core";
import { GitHistory } from "@okfit/profiles";
import { DateTime, Effect, FileSystem, Layer, Option, Path, PlatformError } from "effect";
import { resolveBundleSet, rootWithin, selectBundles } from "../../src/config/set.js";
import { forDiagnostics } from "../../src/render/exit.js";
import { collect } from "../../src/render/sort.js";
import type { ReferenceContext } from "../../src/validate/references.js";
import { referenceValues, resolveReference } from "../../src/validate/references.js";

import type { RunResult } from "../../src/validate/run.js";
import { run } from "../../src/validate/run.js";
import { runSet } from "../../src/validate/runSet.js";

import { git, withDir } from "../utils/git.js";
import { lintReferences, lintResources, lintUntrackedResources } from "../utils/lints.js";
import { TestPlatform } from "../utils/platform.js";
import { contextOf, recordingPlatform, rootOf } from "../utils/references.js";
import { gitAnswering, resolvedAt, setAt, touching, writeTree } from "../utils/set.js";

const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));
const now = DateTime.makeUnsafe("2026-09-05T00:00:00Z");
const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, { extensions: {} });

const note = (extra = "", body = "Body.\n"): string =>
	`---\ntype: Note\ntitle: Idea\ndescription: An idea.\nstatus: stable\n${extra}---\n\n# Idea\n\n${body}`;

/** The reference tree: a kit bundle, the consumer's repository, a checkout, and a file next to the kit bundle. */
const TREE = {
	"kitb/index.md": "# Index\n",
	"kitb/decisions/x.md": note(),
	"kitb/glossary/term.md": note(),
	"kitb/notes.txt": "plain\n",
	"outside/secrets.md": "secret\n",
	"repo/packages/core/src/index.ts": "export {};\n",
	"co/packages/api/src/auth.ts": "export {};\n",
} as const;

const codesOf = (found: ReadonlyArray<Diagnostic>): Array<string> => found.map((d) => d.code);

/** Writes `TREE` and the referencing bundle `bb` with the given concept text, and loads both. */
const mount = (dir: string, concept: string) =>
	Effect.gen(function* () {
		yield* writeTree(dir, { ...TREE, "bb/index.md": "# Index\n", "bb/idea.md": concept });
		const kit = yield* Bundle.load({ root: join(dir, "kitb") });
		const bb = yield* Bundle.load({ root: join(dir, "bb") });
		const context = contextOf(
			[
				rootOf("kit", join(dir, "kitb")),
				rootOf("okfit", join(dir, "repo")),
				rootOf("company", join(dir, "co")),
				rootOf("gone", undefined),
			],
			{ loaded: [{ name: "kit", bundle: kit }] },
		);
		return { kit, bb, context };
	});

describe("resolveReference", () => {
	it.effect("resolves kit:decisions/x.md to a concept in a loaded bundle", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { context } = yield* mount(dir, note());
				const found = yield* resolveReference(context, "kit:decisions/x.md");
				assert.deepStrictEqual(found, {
					_tag: "concept",
					bundle: "kit",
					id: "decisions/x",
					absolute: join(dir, "kitb", "decisions", "x.md"),
				});
				// a leading slash, a fragment and a query do not change the target
				for (const written of ["kit:/decisions/x.md", "kit:decisions/x.md#why", "kit:decisions/x.md?v=1"]) {
					assert.strictEqual((yield* resolveReference(context, written))._tag, "concept", written);
				}
				// the .md extension is part of the written path, so a bare id is a different (absent) file
				assert.strictEqual((yield* resolveReference(context, "kit:decisions/x"))._tag, "missing");
				// a file in a loaded bundle that is not a concept is a file
				assert.strictEqual((yield* resolveReference(context, "kit:notes.txt"))._tag, "file");
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("resolves okfit:packages/core/src/index.ts to a file under the consumer's repository", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { context } = yield* mount(dir, note());
				const found = yield* resolveReference(context, "okfit:packages/core/src/index.ts");
				assert.strictEqual(found._tag, "file");
				assert.strictEqual((found as { absolute: string }).absolute, join(dir, "repo/packages/core/src/index.ts"));
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("resolves into a declared source checkout", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { context } = yield* mount(dir, note());
				const found = yield* resolveReference(context, "company:packages/api/src/auth.ts");
				assert.strictEqual(found._tag, "file");
				assert.strictEqual((found as { root: { name: string } }).root.name, "company");
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("an empty path names the root itself: a file when present, never a concept, not-mounted when absent", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { context } = yield* mount(dir, note());
				for (const written of ["kit:", "kit:/", "okfit:", "kit:./", "kit:decisions/.."]) {
					const found = yield* resolveReference(context, written);
					assert.strictEqual(found._tag, "file", written);
				}
				assert.strictEqual((yield* resolveReference(context, "gone:"))._tag, "not-mounted");
				assert.strictEqual((yield* resolveReference(context, "gone:/"))._tag, "not-mounted");
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("an absent root is not-mounted and a present root without the file is missing", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { context } = yield* mount(dir, note());
				assert.strictEqual((yield* resolveReference(context, "gone:a/b.ts"))._tag, "not-mounted");
				const missing = yield* resolveReference(context, "kit:decisions/nope.md");
				assert.strictEqual(missing._tag, "missing");
				assert.strictEqual((missing as { path: string }).path, "decisions/nope.md");
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("kit:../outside/secrets.md is missing and the escaped target is never touched", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const calls: Array<string> = [];
				const { context } = yield* mount(dir, note()).pipe(Effect.provide(platform));
				const escaped = join(dir, "outside");
				for (const written of [
					"kit:../outside/secrets.md",
					"kit:/../outside/secrets.md",
					"kit:decisions/../../outside/secrets.md",
				]) {
					const found = yield* resolveReference(context, written).pipe(Effect.provide(recordingPlatform(calls)));
					assert.strictEqual(found._tag, "missing", written);
				}
				// the control: a real in-root reference through the same recorder does record calls
				yield* resolveReference(context, "kit:decisions/x.md").pipe(Effect.provide(recordingPlatform(calls)));
				assert.isAbove(calls.length, 0);
				assert.deepStrictEqual(
					calls.filter((call) => call.includes(escaped) || call.includes("secrets.md")),
					[],
				);
			}),
		),
	);

	it.effect("a symlink out of the root is missing and its target is never read", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { context } = yield* mount(dir, note()).pipe(Effect.provide(platform));
				yield* Effect.promise(() => symlink(join(dir, "outside", "secrets.md"), join(dir, "kitb", "link.md")));
				yield* Effect.promise(() => symlink(join(dir, "outside"), join(dir, "kitb", "linkdir")));
				const calls: Array<string> = [];
				for (const written of ["kit:link.md", "kit:linkdir/secrets.md"]) {
					const found = yield* resolveReference(context, written).pipe(Effect.provide(recordingPlatform(calls)));
					assert.strictEqual(found._tag, "missing", written);
				}
				assert.isAbove(calls.length, 0);
				// resolving the link itself is permitted; nothing may reach what it points at
				const target = join(dir, "outside");
				assert.deepStrictEqual(
					calls
						.filter(
							(call) =>
								call.startsWith("stat ") ||
								call.startsWith("exists ") ||
								call.startsWith("lstat ") ||
								call.startsWith("read") ||
								call.startsWith("open "),
						)
						.filter((call) => call.includes(target)),
					[],
				);
			}),
		),
	);

	it.effect("an undeclared name is reported only when the bundle declares references", () =>
		Effect.gen(function* () {
			const declares = contextOf([rootOf("kit", undefined)]);
			const none = contextOf([]);
			assert.deepStrictEqual(yield* resolveReference(declares, "other:a/b.md"), { _tag: "undeclared", name: "other" });
			assert.deepStrictEqual(yield* resolveReference(none, "other:a/b.md"), { _tag: "none" });
			// a declared name is not undeclared
			assert.strictEqual((yield* resolveReference(declares, "kit:a.md"))._tag, "not-mounted");
		}).pipe(Effect.provide(platform)),
	);

	it.effect("C:\\notes\\x.md, https://x, mailto:a@b.c and plain paths are not references", () =>
		Effect.gen(function* () {
			const declares = contextOf([rootOf("kit", undefined)]);
			for (const value of [
				"C:\\notes\\x.md",
				"https://x",
				"mailto:a@b.c",
				"http://x/y",
				"../a.md",
				"a/b.md",
				"Kit:x",
				"x:y",
				"two words: here",
				"file:///x",
				"",
			]) {
				assert.deepStrictEqual(yield* resolveReference(declares, value), { _tag: "none" }, value);
			}
		}).pipe(Effect.provide(platform)),
	);
	it.effect("a NUL in the path is missing and nothing is touched", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { context } = yield* mount(dir, note()).pipe(Effect.provide(platform));
				const calls: Array<string> = [];
				for (const written of [
					"kit:decisions/a\u0000b.md",
					"kit:\u0000",
					"kit:decisions/x.md\u0000../../outside/secrets.md",
				]) {
					const found = yield* resolveReference(context, written).pipe(Effect.provide(recordingPlatform(calls)));
					assert.strictEqual(found._tag, "missing", JSON.stringify(written));
				}
				assert.isAbove(calls.length, 0);
				assert.deepStrictEqual(
					calls.filter((call) => call.includes("\u0000")),
					[],
				);
			}),
		),
	);

	it.effect("a dangling symlink inside the root is missing, not a failure", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { context } = yield* mount(dir, note()).pipe(Effect.provide(platform));
				yield* Effect.promise(() => symlink(join(dir, "nowhere.md"), join(dir, "kitb", "dangle.md")));
				for (const written of ["kit:dangle.md", "kit:dangle.md/deeper.md", "kit:notes.txt/deeper.md"]) {
					assert.strictEqual((yield* resolveReference(context, written))._tag, "missing", written);
				}
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("a root that no longer exists is not-mounted, never a failure", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const context = contextOf([rootOf("kit", join(dir, "vanished"))]);
				assert.strictEqual((yield* resolveReference(context, "kit:a.md"))._tag, "not-mounted");
				assert.strictEqual((yield* resolveReference(context, "kit:"))._tag, "not-mounted");
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("a root reached through a symlinked checkout path still resolves, as a file and as a concept", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"real/kitb/index.md": "# Index\n",
					"real/kitb/decisions/x.md": note(),
					"real/kitb/t.txt": "t\n",
				});
				yield* Effect.promise(() => symlink(join(dir, "real"), join(dir, "linked")));
				// the bundle is loaded by its real path and referenced through the link, then the other way round
				for (const [loadedAt, referencedAt] of [
					[join(dir, "real", "kitb"), join(dir, "linked", "kitb")],
					[join(dir, "linked", "kitb"), join(dir, "real", "kitb")],
					[join(dir, "linked", "kitb"), join(dir, "linked", "kitb")],
				] as const) {
					const kit = yield* Bundle.load({ root: loadedAt });
					const context = contextOf([rootOf("kit", referencedAt)], { loaded: [{ name: "kit", bundle: kit }] });
					const concept = yield* resolveReference(context, "kit:decisions/x.md");
					assert.strictEqual(concept._tag, "concept", `${loadedAt} via ${referencedAt}`);
					assert.strictEqual((concept as { id: string }).id, "decisions/x");
					assert.strictEqual((yield* resolveReference(context, "kit:t.txt"))._tag, "file");
				}
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"an unreadable directory inside the root reads as missing, not as a failure",
		() =>
			withDir("okfit-ref-", (dir) =>
				Effect.gen(function* () {
					const { context } = yield* mount(dir, note()).pipe(Effect.provide(platform));
					yield* writeTree(dir, { "kitb/locked/in.md": "x\n" });
					yield* Effect.promise(() => chmod(join(dir, "kitb", "locked"), 0));
					const found = yield* resolveReference(context, "kit:locked/in.md").pipe(
						Effect.ensuring(Effect.promise(() => chmod(join(dir, "kitb", "locked"), 0o755))),
					);
					assert.strictEqual(found._tag, "missing");
				}).pipe(Effect.provide(platform)),
			),
	);

	it.effect("a failure after containment is proven (the existence check on the confined path) still propagates", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { context } = yield* mount(dir, note()).pipe(Effect.provide(platform));
				const faulty = Layer.merge(
					TestPlatform,
					Layer.effect(
						FileSystem.FileSystem,
						Effect.gen(function* () {
							const base = yield* FileSystem.FileSystem;
							return {
								...base,
								exists: (p: string) =>
									p.endsWith("x.md")
										? Effect.fail(
												PlatformError.systemError({
													_tag: "PermissionDenied",
													module: "FileSystem",
													method: "exists",
													pathOrDescriptor: p,
												}),
											)
										: base.exists(p),
							} as FileSystem.FileSystem;
						}),
					).pipe(Layer.provide(TestPlatform)),
				);
				const failure = yield* Effect.flip(resolveReference(context, "kit:decisions/x.md")).pipe(
					Effect.provide(faulty),
				);
				assert.strictEqual(failure.reason._tag, "PermissionDenied");
				// the control: a path the fault does not name resolves normally under the same layer
				const fine = yield* resolveReference(context, "kit:notes.txt").pipe(Effect.provide(faulty));
				assert.strictEqual(fine._tag, "file");
			}),
		),
	);

	it.effect("a symlink loop met inside a mounted root is missing, and the run succeeds", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { context } = yield* mount(dir, note()).pipe(Effect.provide(platform));
				yield* Effect.promise(async () => {
					await symlink(join(dir, "kitb", "loop-b"), join(dir, "kitb", "loop-a"));
					await symlink(join(dir, "kitb", "loop-a"), join(dir, "kitb", "loop-b"));
				});
				for (const written of ["kit:loop-a", "kit:loop-a/x.md", "kit:loop-b/deeper/x.md"]) {
					assert.strictEqual((yield* resolveReference(context, written))._tag, "missing", written);
				}
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"a link inside a mounted root to an unreadable outside directory is missing and only its real path is resolved",
		() =>
			withDir("okfit-ref-", (dir) =>
				Effect.gen(function* () {
					const { context } = yield* mount(dir, note()).pipe(Effect.provide(platform));
					yield* writeTree(dir, { "outside/locked/file": "x\n" });
					yield* Effect.promise(async () => {
						await symlink(join(dir, "outside", "locked"), join(dir, "kitb", "evil"));
						await chmod(join(dir, "outside", "locked"), 0);
					});
					const calls: Array<string> = [];
					const found = yield* resolveReference(context, "kit:evil/file").pipe(
						Effect.provide(recordingPlatform(calls)),
						Effect.ensuring(Effect.promise(() => chmod(join(dir, "outside", "locked"), 0o755))),
					);
					assert.strictEqual(found._tag, "missing");
					assert.isAbove(calls.length, 0);
					const touching = calls.filter(
						(call) => call.includes(join(dir, "kitb", "evil")) || call.includes(join(dir, "outside")),
					);
					assert.deepStrictEqual(
						touching.filter((call) => !call.startsWith("realPath ")),
						[],
					);
				}).pipe(Effect.provide(platform)),
			),
	);
});

describe("referenceValues", () => {
	it.effect("over the concepts it is given: the ones the whole enumeration has for them, and no other is read", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { bb } = yield* mount(dir, note('resource: "kit:decisions/x.md"\n', "[t](kit:glossary/term.md)\n"));
				yield* writeTree(dir, { "bb/other.md": note('resource: "kit:notes.txt"\n') });
				const bundle = yield* Bundle.load({ root: bb.root });
				const [idea, other] = ["idea.md", "other.md"].map((file) =>
					[...bundle.concepts.values()].find((concept) => concept.path === file),
				);
				assert.isDefined(idea);
				assert.isDefined(other);
				const whole = referenceValues(bundle, config);
				assert.deepStrictEqual(
					whole.map(({ value }) => value),
					["kit:decisions/x.md", "kit:glossary/term.md", "kit:notes.txt"],
				);
				const one = referenceValues(bundle, config, idea === undefined ? [] : [idea]);
				assert.deepStrictEqual(
					one,
					whole.filter(({ file }) => file === "idea.md"),
				);
			}).pipe(Effect.provide(platform)),
		),
	);
});

describe("lintReferences", () => {
	it.effect(
		"a typo in a root's path, in a repository that is present, is reference-missing at warn naming the path and repository",
		() =>
			withDir("okfit-ref-", (dir) =>
				Effect.gen(function* () {
					const { bb, context } = yield* mount(dir, note("resource: kit:a.md\n"));
					const typo = { ...context, references: new Map([["kit", rootOf("kit", undefined, "o/sb", "kitt", true)]]) };
					const found = yield* lintReferences(bb, config, typo);
					assert.deepStrictEqual(codesOf(found), ["reference-missing"]);
					assert.strictEqual(found[0]?.severity, "warning");
					assert.include(found[0]?.message ?? "", "kitt");
					assert.include(found[0]?.message ?? "", "o/sb");
					assert.include(found[0]?.message ?? "", "was not found");
					// the same root with the repository absent stays "not present here"
					const absent = {
						...context,
						references: new Map([["kit", rootOf("kit", undefined, "o/sb", "kitt", false)]]),
					};
					assert.deepStrictEqual(codesOf(yield* lintReferences(bb, config, absent)), ["reference-not-mounted"]);
				}).pipe(Effect.provide(platform)),
			),
	);

	it.effect("an absent root is reference-not-mounted at info and the exit code does not change", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { bb, context } = yield* mount(dir, note("resource: gone:a/b.ts\n"));
				const found = yield* lintReferences(bb, config, context);
				assert.deepStrictEqual(codesOf(found), ["reference-not-mounted"]);
				assert.strictEqual(found[0]?.severity, "info");
				assert.isDefined(found[0]?.range);
				assert.strictEqual(forDiagnostics(collect([], found, [])), 0);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("a present root with no such file is reference-missing at warn, ranged at the value", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { bb, context } = yield* mount(dir, note("resource: okfit:packages/nope.ts\n"));
				const found = yield* lintReferences(bb, config, context);
				assert.deepStrictEqual(codesOf(found), ["reference-missing"]);
				assert.strictEqual(found[0]?.severity, "warning");
				const text = bb.concepts.get("idea" as never)?.document.source ?? "";
				const at = found[0]?.range?.offset ?? -1;
				assert.strictEqual(text.slice(at, at + "okfit:packages/nope.ts".length), "okfit:packages/nope.ts");
				assert.strictEqual(forDiagnostics(collect([], found, [])), 0);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("reads sources[].resource and a path field the profile declares", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { bb, context } = yield* mount(
					dir,
					note(
						"sources:\n  - resource: okfit:packages/nope.ts\n  - resource: okfit:packages/core/src/index.ts\nx-path: kit:nope.md\n",
					),
				);
				const withField = OkfitConfig.merge(config, {
					extensions: {},
					types: { Note: { fields: { "x-path": { kind: "path" } } } },
				} as never);
				const found = yield* lintReferences(bb, withField, context);
				assert.deepStrictEqual(codesOf(found), ["reference-missing", "reference-missing"]);
				assert.deepStrictEqual(
					found.map((d) => d.message.match(/"([^"]+)"/)?.[1]),
					["okfit:packages/nope.ts", "kit:nope.md"],
				);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("an undeclared name warns only when the bundle declares references", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { bb, context } = yield* mount(dir, note("resource: other:a/b.ts\n"));
				const found = yield* lintReferences(bb, config, context);
				assert.deepStrictEqual(codesOf(found), ["reference-undeclared"]);
				assert.strictEqual(found[0]?.severity, "warning");
				assert.deepStrictEqual(yield* lintReferences(bb, config, contextOf([])), []);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("C:\\notes\\x.md, https://x and mailto:a@b.c produce nothing new", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const body = "[a](https://x) [b](mailto:a@b.c) [c](C:\\notes\\x.md) [d](../up.md) [e](plain.md)\n";
				const { bb, context } = yield* mount(
					dir,
					note("resource: C:\\notes\\x.md\nsources:\n  - resource: https://x\n  - resource: mailto:a@b.c\n", body),
				);
				assert.deepStrictEqual(yield* lintReferences(bb, config, context), []);
				// the control: the same shape with a declared-name value does report
				const control = yield* mount(dir, note("resource: other:a.md\n", body));
				assert.deepStrictEqual(codesOf(yield* lintReferences(control.bb, config, control.context)), [
					"reference-undeclared",
				]);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("a body link kit:glossary/term.md is resolved like a field, ranged at its destination", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const body =
					"See [the term](kit:glossary/term.md), [gone](kit:glossary/nope.md) and [far](gone:a.md).\n\n[ref]: kit:glossary/nope2.md\n";
				const { bb, context } = yield* mount(dir, note("", body));
				const found = yield* lintReferences(bb, config, context);
				assert.deepStrictEqual(codesOf(found), ["reference-missing", "reference-not-mounted", "reference-missing"]);
				const text = bb.concepts.get("idea" as never)?.document.source ?? "";
				const at = (d: Diagnostic | undefined) =>
					text.slice(
						d?.range?.offset ?? 0,
						(d?.range?.offset ?? 0) + (d?.message.match(/"([^"]+)"/)?.[1]?.length ?? 0),
					);
				assert.strictEqual(at(found[0]), "kit:glossary/nope.md");
				assert.strictEqual(at(found[2]), "kit:glossary/nope2.md");
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("a committed bundle referencing a local-only bundle is reference-local-only", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { bb, kit, context } = yield* mount(dir, note("resource: kit:decisions/x.md\n"));
				const localOnly = contextOf(Array.from(context.references.values()), {
					loaded: [{ name: "kit", bundle: kit }],
					localOnly: ["kit"],
					declaredIn: "project",
				});
				const found = yield* lintReferences(bb, config, localOnly);
				assert.deepStrictEqual(codesOf(found), ["reference-local-only"]);
				assert.strictEqual(found[0]?.severity, "info");
				// a bundle that is itself local may name it, and a committed target is not advised about
				assert.deepStrictEqual(yield* lintReferences(bb, config, { ...localOnly, declaredIn: "local" }), []);
				assert.deepStrictEqual(yield* lintReferences(bb, config, { ...localOnly, localOnly: new Set() }), []);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("each code is gated on its own severity", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { bb, context } = yield* mount(
					dir,
					note("resource: other:a.ts\nsources:\n  - resource: gone:a.ts\n  - resource: okfit:nope.ts\n"),
				);
				const off = (code: string) => OkfitConfig.merge(config, { extensions: {}, lint: { [code]: "off" } } as never);
				assert.deepStrictEqual(codesOf(yield* lintReferences(bb, config, context)).sort(), [
					"reference-missing",
					"reference-not-mounted",
					"reference-undeclared",
				]);
				assert.deepStrictEqual(codesOf(yield* lintReferences(bb, off("reference_missing"), context)).sort(), [
					"reference-not-mounted",
					"reference-undeclared",
				]);
				assert.deepStrictEqual(codesOf(yield* lintReferences(bb, off("reference_not_mounted"), context)).sort(), [
					"reference-missing",
					"reference-undeclared",
				]);
				assert.deepStrictEqual(codesOf(yield* lintReferences(bb, off("reference_undeclared"), context)).sort(), [
					"reference-missing",
					"reference-not-mounted",
				]);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("lintResources keeps skipping a named reference, so it never produces source-resource-missing", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { bb } = yield* mount(dir, note("resource: company:nope.ts\nsources:\n  - resource: kit:nope.md\n"));
				assert.deepStrictEqual(yield* lintResources(bb, config, join(dir, "bb")), []);
			}).pipe(Effect.provide(platform)),
		),
	);
});

describe("the untracked lint and named references", () => {
	// Ruling P2: a named reference is a descriptor the `untracked` check skips. A file behind a reference lives in another
	// repository (the reference root's), and the bundle's check asks only the bundle's own.
	it.effect("an untracked or ignored file behind a reference is not judged by the bundle's check", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"co/tracked.ts": "x\n",
					"co/new.ts": "x\n",
					"co/secret.ts": "x\n",
					"co/.gitignore": "secret.ts\n",
					"co/okf/index.md": "# Index\n",
					"co/okf/own.md": note("sources:\n  - resource: ../new.ts\n  - resource: ../secret.ts\n"),
					"bb/index.md": "# Index\n",
					"bb/idea.md": note(
						"sources:\n  - resource: company:tracked.ts\n  - resource: company:new.ts\n  - resource: company:secret.ts\n  - resource: company:absent.ts\n  - resource: 'company:'\n",
					),
				});
				git(join(dir, "co"), ["init", "-q"]);
				git(join(dir, "co"), ["add", "tracked.ts", ".gitignore"]);
				git(join(dir, "co"), ["commit", "-qm", "init"]);
				// control: the same files cited by their paths, from a bundle inside that repository, are judged
				const own = yield* Bundle.load({ root: join(dir, "co", "okf") });
				assert.deepStrictEqual(codesOf(yield* lintUntrackedResources(own, config, join(dir, "co"))), [
					"resource-untracked",
					"resource-ignored",
				]);
				// cited by a name, they are another repository's to judge: the bundle's check says nothing
				const bb = yield* Bundle.load({ root: join(dir, "bb") });
				assert.deepStrictEqual(yield* lintUntrackedResources(bb, config, join(dir, "bb")), []);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("an escaping reference reaches neither the filesystem nor git (a named reference is skipped whole)", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				const { bb } = yield* mount(
					dir,
					note(
						"sources:\n  - resource: kit:../outside/secrets.md\n  - resource: kit:decisions/../../outside/secrets.md\n",
					),
				).pipe(Effect.provide(platform));
				const fsCalls: Array<string> = [];
				const recorder = GitFixture.recorder();
				const git = recorder.layerTest({
					repoRoot: (cwd) => Effect.succeed(cwd),
					submoduleStatus: () => Effect.succeed([]),
					lsFiles: () => Effect.succeed([]),
					checkIgnore: () => Effect.succeed([]),
				});
				const found = yield* lintUntrackedResources(bb, config, join(dir, "bb")).pipe(
					Effect.provide(Layer.merge(recordingPlatform(fsCalls), git)),
				);
				assert.deepStrictEqual(found, []);
				assert.deepStrictEqual(recorder.calls, []);
				assert.deepStrictEqual(
					fsCalls.filter((call) => call.includes("outside") || call.includes("secrets.md")),
					[],
				);
			}),
		),
	);
});

describe("run and runSet with references", () => {
	const SKIP = { tier: "edit" } as const;
	const OWN = (extra: string): string => `[bundle]\npath = "."\nprofile = "none"\n${extra}`;

	it.effect("run behaves as before without references", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\n',
					"okf/index.md": "# Index\n",
					"okf/idea.md": note("resource: other:a.ts\n"),
				});
				const resolved = yield* resolvedAt(dir);
				const base = {
					root: resolved.bundleRoot,
					projectRoot: resolved.projectRoot,
					config: resolved.config,
					profile: resolved.profile,
					configPath: resolved.configPath,
					now,
					...SKIP,
				};
				const plain = yield* run(base);
				assert.notInclude(codesOf(plain.report.lint), "reference-undeclared");
				// the control: declaring a reference turns the same value into a finding
				const declared = yield* run({ ...base, references: contextOf([rootOf("kit", undefined)]) });
				assert.include(codesOf(declared.report.lint), "reference-undeclared");
			}).pipe(Effect.provide(platform)),
		),
	);

	describe("a named render source (#716)", () => {
		const PROJECT = '[bundle]\npath = "okf"\nprofile = "software-project"\n';
		/** A software-project bundle whose one Publication renders `source`, under a config with `extra` appended. */
		const publishing = (dir: string, source: string, extra = "", files: Readonly<Record<string, string>> = {}) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `${PROJECT}${extra}`,
					"okf/index.md": "# Index\n",
					"okf/surfaces/s.md": "---\ntype: Surface\ntitle: S\n---\n\n# S\n",
					"okf/publications/p.md": `---\ntype: Publication\ntitle: P\nresource: page.md\nx-okfit-surface: ../surfaces/s.md\nx-okfit-renders:\n  - path: ${source}\n---\n\nNotes.\n`,
					"okf/modules/m.md": "---\ntype: Module\ntitle: M\nresource: other:a.ts\n---\n\n# M\n",
					"kitb/x.md": note(),
					...files,
				});
				const resolved = yield* resolvedAt(dir);
				return {
					root: resolved.bundleRoot,
					projectRoot: resolved.projectRoot,
					config: resolved.config,
					profile: resolved.profile,
					configPath: resolved.configPath,
					now,
					...SKIP,
				};
			});
		/** Both lists of a run: a profile's finding is in `profileDiagnostics` and not in the report's `lint`. */
		const findingsOf = ({ report, profileDiagnostics }: RunResult) => [...report.lint, ...profileDiagnostics];
		const about = (result: RunResult) =>
			findingsOf(result)
				.filter((d) => d.code.startsWith("reference-") || d.code.startsWith("software-project/publication-"))
				.map((d) => [d.file, d.code, d.severity]);
		const ofPublication = (result: RunResult) => about(result).filter(([file]) => file === "publications/p.md");
		const UNDECLARED = [["publications/p.md", "reference-undeclared", "warning"]];

		it.effect("is reported once, by the references check, never as an orphan", () =>
			withDir("okfit-ref-", (dir) =>
				Effect.gen(function* () {
					const base = yield* publishing(dir, "kit:x.md");
					const none = yield* run(base);
					// `resource: other:a.ts` of the Module stays silent: only a render source is reported with no name declared
					assert.deepStrictEqual(about(none), UNDECLARED);
					const found = none.report.lint.find((d) => d.code === "reference-undeclared");
					assert.include(found?.message ?? "", '"kit:x.md" names "kit", which is not declared under [references]');
					assert.isDefined(found?.range);
					// an empty context says the same as none
					assert.deepStrictEqual(about(yield* run({ ...base, references: contextOf([]) })), UNDECLARED);

					const at = (local: string | undefined) => ({
						...base,
						references: contextOf([rootOf("kit", local), rootOf("other", undefined)]),
					});
					assert.deepStrictEqual(ofPublication(yield* run(at(join(dir, "kitb")))), []);
					assert.deepStrictEqual(ofPublication(yield* run(at(undefined))), [
						["publications/p.md", "reference-not-mounted", "info"],
					]);
					assert.deepStrictEqual(ofPublication(yield* run(at(join(dir, "okf")))), [
						["publications/p.md", "reference-missing", "warning"],
					]);
					const others = { ...base, references: contextOf([rootOf("other", undefined)]) };
					assert.deepStrictEqual(ofPublication(yield* run(others)), UNDECLARED);
				}).pipe(Effect.provide(platform)),
			),
		);

		it.effect("is reported by a set run of a bundle that declares no references", () =>
			withDir("okfit-ref-", (dir) =>
				Effect.gen(function* () {
					yield* publishing(dir, "kit:x.md");
					const set = yield* setAt(dir);
					const out = yield* runSet({ set, bundles: set.bundles, now, ...SKIP });
					assert.deepStrictEqual(about(Option.getOrThrow(out.runs[0]?.result ?? Option.none())), UNDECLARED);
				}).pipe(Effect.provide(platform)),
			),
		);

		it.effect("a run with no context reports only a name its config does not declare", () =>
			withDir("okfit-ref-", (dir) =>
				Effect.gen(function* () {
					const declaring = (name: string) => `[references.${name}]\nrepo = "o/n"\n`;
					const declared = yield* publishing(dir, "kit:x.md", declaring("kit"));
					assert.deepStrictEqual(about(yield* run(declared)), []);
					const other = yield* publishing(dir, "kit:x.md", declaring("other"));
					assert.deepStrictEqual(about(yield* run(other)), UNDECLARED);
				}).pipe(Effect.provide(platform)),
			),
		);

		it.effect("is not reported when reference_undeclared is off", () =>
			withDir("okfit-ref-", (dir) =>
				Effect.gen(function* () {
					const base = yield* publishing(dir, "kit:x.md", '[lint]\nreference_undeclared = "off"\n');
					assert.deepStrictEqual(about(yield* run(base)), []);
				}).pipe(Effect.provide(platform)),
			),
		);

		it.effect("takes the severity an override gives the Publication's file, in a set run", () =>
			withDir("okfit-ref-", (dir) =>
				Effect.gen(function* () {
					const override = (files: string) =>
						`[overrides.pages]\nfiles = ["${files}"]\nkinds = ["concept"]\n\n[overrides.pages.lint]\nreference_undeclared = "error"\n`;
					const severities = Effect.gen(function* () {
						const set = yield* setAt(dir);
						const out = yield* runSet({ set, bundles: set.bundles, now, ...SKIP });
						return about(Option.getOrThrow(out.runs[0]?.result ?? Option.none()));
					});
					yield* publishing(dir, "kit:x.md", override("okf/publications/**"));
					assert.deepStrictEqual(yield* severities, [["publications/p.md", "reference-undeclared", "error"]]);
					yield* publishing(dir, "kit:x.md", override("okf/surfaces/**"));
					assert.deepStrictEqual(yield* severities, UNDECLARED);
				}).pipe(Effect.provide(platform)),
			),
		);

		it.effect("is not reported when it is a concept of the bundle whose name has that shape", () =>
			withDir("okfit-ref-", (dir) =>
				Effect.gen(function* () {
					const base = yield* publishing(dir, "kit:x.md", "", { "okf/publications/kit:x.md": note() });
					const codes = codesOf(findingsOf(yield* run(base)));
					assert.deepStrictEqual(
						codes.filter((code) => code.startsWith("reference-")),
						[],
					);
					// the control: the source resolved in the bundle, so it is judged for drift as any other
					assert.include(codes, "software-project/publication-drift");
				}).pipe(Effect.provide(platform)),
			),
		);

		it.effect("is left alone in a bundle whose config declares no Publication type", () =>
			withDir("okfit-ref-", (dir) =>
				Effect.gen(function* () {
					yield* publishing(dir, "kit:x.md");
					yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "okf"\nprofile = "none"\n' });
					const set = yield* setAt(dir);
					const out = yield* runSet({ set, bundles: set.bundles, now, ...SKIP });
					assert.deepStrictEqual(about(Option.getOrThrow(out.runs[0]?.result ?? Option.none())), []);
				}).pipe(Effect.provide(platform)),
			),
		);
	});

	it.effect("a standalone run and a set run differ only in not-mounted notes", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml":
						'[bundle]\npath = "okf"\n[bundles.mm]\npath = "mm"\n[checkouts.cc]\nrepo = "o/n"\npath = "cc"\n',
					"okf/index.md": "# Index\n",
					"cc/src/a.ts": "export {};\n",
					"mm/okfit.toml": OWN('[references.co]\nrepo = "o/n"\n'),
					"mm/index.md": "# Index\n",
					"mm/idea.md": note("resource: co:src/a.ts\nsources:\n  - resource: co:src/missing.ts\n"),
				});
				const set = yield* setAt(dir);
				const bundles = yield* selectBundles(set, Option.none());
				const inSet = yield* runSet({ set, bundles, now, ...SKIP });
				const setLint = Option.getOrThrow(inSet.runs.find((r) => r.entry.name === "mm")?.result ?? Option.none()).report
					.lint;

				const alone = yield* setAt(join(dir, "mm"));
				const entry = alone.bundles[0];
				assert.isDefined(entry);
				const resolved = yield* resolvedAt(join(dir, "mm"));
				const standalone = yield* run({
					root: resolved.bundleRoot,
					projectRoot: resolved.projectRoot,
					config: resolved.config,
					profile: resolved.profile,
					configPath: resolved.configPath,
					now,
					...SKIP,
					references: {
						references: entry?.references ?? new Map(),
						loaded: new Map(),
						localOnly: new Set(),
						declaredIn: entry?.declaredIn ?? "project",
					},
				});
				const notMounted = standalone.report.lint.filter((d) => d.code === "reference-not-mounted");
				assert.strictEqual(notMounted.length, 2);
				assert.strictEqual(
					notMounted.every((d) => d.severity === "info"),
					true,
				);
				// the set run found the checkout, so it checked the second value instead of noting it
				assert.deepStrictEqual(codesOf(setLint.filter((d) => d.code.startsWith("reference-"))), ["reference-missing"]);
				assert.deepStrictEqual(
					standalone.report.lint.filter((d) => d.code !== "reference-not-mounted"),
					setLint.filter((d) => !d.code.startsWith("reference-")),
				);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect(
		"runSet resolves a reference into another loaded bundle as a concept and advises about a local-only target",
		() =>
			withDir("okfit-ref-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": '[bundle]\npath = "okf"\n[bundles.aa]\npath = "aa"\n',
						"okfit.local.toml": '[bundles.pv]\npath = "pv"\n',
						"okf/index.md": "# Index\n",
						"aa/okfit.toml": OWN('[references.pvt]\nrepo = "o/n"\npath = "pv"\n'),
						"aa/index.md": "# Index\n",
						"aa/idea.md": note("resource: pvt:decisions/x.md\n"),
						"pv/okfit.toml": OWN(""),
						"pv/index.md": "# Index\n",
						"pv/decisions/x.md": note(),
						"okf/.gitkeep": "",
					});
					const set = yield* setAt(dir, Git.layerTest({ remoteUrl: () => Effect.succeed(Option.some("o/n")) }));
					const bundles = yield* selectBundles(set, Option.none());
					const out = yield* runSet({ set, bundles, now, ...SKIP });
					const lint = Option.getOrThrow(out.runs.find((r) => r.entry.name === "aa")?.result ?? Option.none()).report
						.lint;
					assert.deepStrictEqual(codesOf(lint.filter((d) => d.code.startsWith("reference-"))), [
						"reference-local-only",
					]);
				}).pipe(Effect.provide(platform)),
			),
	);
});

describe("a reference root that escapes its checkout", () => {
	const OWN = (extra: string): string => `[bundle]\npath = "."\nprofile = "none"\n${extra}`;

	it.effect("is not mounted, and nothing under the outside target is touched or passed to git", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.mm]\npath = "mm"\n[checkouts.sb]\nrepo = "o/sb"\npath = "sb"\n',
					"mm/okfit.toml": OWN(
						'[references.out]\nrepo = "o/sb"\npath = "out"\n[references.ok]\nrepo = "o/sb"\npath = "ok"\n',
					),
					"mm/index.md": "# Index\n",
					"mm/idea.md": note(
						"resource: out:secret.md\nsources:\n  - resource: out:secret.md\n  - resource: ok:a.md\n",
						"See [it](out:secret.md).\n",
					),
					"sb/index.md": "x",
					"sb/ok/a.md": "x",
					"outside/secret.md": "x\n",
				});
				yield* Effect.promise(() => symlink(join(dir, "outside"), join(dir, "sb", "out")));
				const fsCalls: Array<string> = [];
				// The origin lookups of resolving the set are not the git tier of the untracked check this asserts on, so the
				// recorder watches the other members only.
				const recorder = GitFixture.recorder({
					members: ["repoRoot", "submoduleStatus", "lsFiles", "checkIgnore"],
				});
				const git = recorder.layerTest({
					remoteUrl: () => Effect.succeed(Option.none()),
					repoRoot: (cwd) => Effect.succeed(cwd),
					submoduleStatus: () => Effect.succeed([]),
					lsFiles: () => Effect.succeed([]),
					checkIgnore: () => Effect.succeed([]),
				});
				const resolved = yield* resolvedAt(dir);
				const layer = Layer.merge(recordingPlatform(fsCalls), git);
				const set = yield* resolveBundleSet(resolved).pipe(Effect.provide(layer));
				const entry = set.bundles.find((b) => b.name === "mm");
				assert.isDefined(entry);
				assert.isTrue(Option.isNone(entry?.references.get("out")?.local ?? Option.some("wrong")));
				assert.isTrue(Option.isSome(entry?.references.get("ok")?.local ?? Option.none()));
				const bundle = yield* Bundle.load({ root: join(dir, "mm") }).pipe(Effect.provide(platform));
				const context: ReferenceContext = {
					references: entry?.references ?? new Map(),
					loaded: new Map(),
					localOnly: new Set(),
					declaredIn: "project",
				};
				fsCalls.length = 0;
				yield* resolveReference(context, "out:secret.md").pipe(Effect.provide(layer));
				const lint = yield* lintReferences(bundle, config, context).pipe(Effect.provide(layer));
				const untracked = yield* lintUntrackedResources(bundle, config, join(dir, "mm")).pipe(Effect.provide(layer));
				assert.deepStrictEqual(codesOf(lint), [
					"reference-not-mounted",
					"reference-not-mounted",
					"reference-not-mounted",
				]);
				// a named reference is a descriptor the untracked check skips (ruling P2), so it asks git nothing
				assert.deepStrictEqual(untracked, []);
				assert.deepStrictEqual(recorder.calls, []);
				// the control: the recorder saw the run, including the one permitted resolution of the in-checkout root
				assert.isAbove(fsCalls.length, 0);
				const outside = join(dir, "outside");
				assert.deepStrictEqual(
					fsCalls.filter((call) => call.includes(outside)),
					[],
				);
				// and no path through the link was statted, read or listed, only ever its real path resolved
				assert.deepStrictEqual(
					fsCalls.filter((call) => call.includes(join(dir, "sb", "out")) && !call.startsWith("realPath ")),
					[],
				);
				assert.deepStrictEqual(
					recorder.calls.filter((call) => {
						const text = JSON.stringify(call.args);
						return text.includes("sb/out") || text.includes(outside);
					}),
					[],
				);
			}),
		),
	);
});

describe("runSet loads the bundles a reference points into", () => {
	const OWN = (extra: string): string => `[bundle]\npath = "."\nprofile = "none"\n${extra}`;
	const SKIP = { tier: "edit" } as const;

	it.effect("a selected bundle's reference into an unselected bundle is a concept, and local-only is raised", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\n[bundles.aa]\npath = "aa"\n',
					"okfit.local.toml": '[bundles.pv]\npath = "pv"\n',
					"okf/index.md": "# Index\n",
					"aa/okfit.toml": OWN('[references.pvt]\nrepo = "o/n"\npath = "pv"\n'),
					"aa/index.md": "# Index\n",
					"aa/idea.md": note("resource: pvt:decisions/x.md\n"),
					"pv/okfit.toml": OWN(""),
					"pv/index.md": "# Index\n",
					"pv/decisions/x.md": note(),
				});
				const set = yield* setAt(dir, gitAnswering("https://github.com/o/n.git"));
				const only = yield* selectBundles(set, Option.some("aa"));
				assert.deepStrictEqual(
					only.map((b) => b.name),
					["aa"],
				);
				const out = yield* runSet({ set, bundles: only, now, ...SKIP });
				// only the selected bundle is validated
				assert.deepStrictEqual(
					out.runs.map((r) => r.entry.name),
					["aa"],
				);
				const lint = Option.getOrThrow(out.runs[0]?.result ?? Option.none()).report.lint;
				assert.deepStrictEqual(codesOf(lint.filter((d) => d.code.startsWith("reference-"))), ["reference-local-only"]);
				// the selection does not change the answer
				const all = yield* runSet({ set, bundles: set.bundles, now, ...SKIP });
				const aaAll = Option.getOrThrow(all.runs.find((r) => r.entry.name === "aa")?.result ?? Option.none()).report
					.lint;
				assert.deepStrictEqual(aaAll, lint);
			}).pipe(Effect.provide(platform)),
		),
	);
});

describe("a hostile reference root cannot abort the set", () => {
	const OWN = (extra: string): string => `[bundle]\npath = "."\nprofile = "none"\n${extra}`;
	const refs = (names: ReadonlyArray<string>): string =>
		names.map((n) => `[references.${n}]\nrepo = "o/sb"\npath = "${n}"\n`).join("");
	const gitDouble = (recorder: GitRecorder) =>
		recorder.layerTest({
			remoteUrl: () => Effect.succeed(Option.none()),
			repoRoot: (cwd) => Effect.succeed(cwd),
		});

	const mountedSet = (dir: string, names: ReadonlyArray<string>, calls: Array<string>, recorder: GitRecorder) =>
		Effect.gen(function* () {
			yield* writeTree(dir, {
				"okfit.toml": '[bundles.mm]\npath = "mm"\n[checkouts.sb]\nrepo = "o/sb"\npath = "sb"\n',
				"mm/okfit.toml": OWN(refs(names)),
				"mm/index.md": "# Index\n",
				"mm/idea.md": note(
					names
						.map((n) => `resource: ${n}:file\n`)
						.slice(0, 1)
						.join(""),
				),
				"sb/index.md": "x",
			});
			const resolved = yield* resolvedAt(dir);
			const layer = Layer.merge(recordingPlatform(calls), gitDouble(recorder));
			const set = yield* resolveBundleSet(resolved).pipe(Effect.provide(layer));
			return { set, layer, entry: set.bundles.find((b) => b.name === "mm") };
		});

	it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"a root that links to an unreadable outside directory is not mounted and the set still resolves",
		() =>
			withDir("okfit-ref-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { "outside/locked/file": "x\n", "sb/index.md": "x" });
					yield* Effect.promise(async () => {
						await symlink(join(dir, "outside", "locked"), join(dir, "sb", "evil"));
						await chmod(join(dir, "outside", "locked"), 0);
					});
					const calls: Array<string> = [];
					const recorder = GitFixture.recorder();
					const { entry, layer } = yield* mountedSet(dir, ["evil"], calls, recorder).pipe(
						Effect.ensuring(Effect.promise(() => chmod(join(dir, "outside", "locked"), 0o755))),
					);
					assert.isTrue(Option.isNone(entry?.references.get("evil")?.local ?? Option.some("wrong")));
					const context: ReferenceContext = {
						references: entry?.references ?? new Map(),
						loaded: new Map(),
						localOnly: new Set(),
						declaredIn: "project",
					};
					assert.strictEqual(
						(yield* resolveReference(context, "evil:file").pipe(Effect.provide(layer)))._tag,
						"not-mounted",
					);
					assert.isAbove(calls.length, 0);
					// the walk looks the refused link and its target up, and never reads, lists or opens anything there
					assert.deepStrictEqual(touching(calls, join(dir, "outside"), join(dir, "sb", "evil")), []);
					assert.deepStrictEqual(recorder.callsTo("repoRoot"), []);
				}),
			),
	);

	it.effect("a symlink loop as a root is not mounted and the set still resolves", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "sb/index.md": "x" });
				yield* Effect.promise(async () => {
					await symlink(join(dir, "sb", "loop-b"), join(dir, "sb", "loop"));
					await symlink(join(dir, "sb", "loop"), join(dir, "sb", "loop-b"));
				});
				const calls: Array<string> = [];
				const recorder = GitFixture.recorder();
				const { entry } = yield* mountedSet(dir, ["loop"], calls, recorder);
				assert.isTrue(Option.isNone(entry?.references.get("loop")?.local ?? Option.some("wrong")));
				assert.strictEqual(entry?.state, "present");
				assert.deepStrictEqual(recorder.callsTo("repoRoot"), []);
			}),
		),
	);

	it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"a failure to resolve the trusted base itself still propagates",
		() =>
			withDir("okfit-ref-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { "holder/sb/inside/x": "x\n" });
					const fs = yield* FileSystem.FileSystem;
					const path = yield* Path.Path;
					yield* Effect.promise(() => chmod(join(dir, "holder"), 0));
					const failure = yield* Effect.flip(rootWithin(fs, path, join(dir, "holder", "sb"), "inside")).pipe(
						Effect.ensuring(Effect.promise(() => chmod(join(dir, "holder"), 0o755))),
					);
					assert.strictEqual(failure.reason._tag, "PermissionDenied");
				}).pipe(Effect.provide(platform)),
			),
	);

	it.effect("rootWithin given a path that climbs out never touches the escaped target (bypassing the schema)", () =>
		withDir("okfit-ref-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "sb/index.md": "x", "outside/secret": "x\n" });
				const calls: Array<string> = [];
				const fs = yield* FileSystem.FileSystem.pipe(Effect.provide(recordingPlatform(calls)));
				const path = yield* Path.Path.pipe(Effect.provide(TestPlatform));
				for (const sub of ["../outside", "a/../../outside", "../sb/../outside/secret"]) {
					const local = yield* rootWithin(fs, path, join(dir, "sb"), sub).pipe(
						Effect.provide(recordingPlatform(calls)),
					);
					assert.isTrue(Option.isNone(local), sub);
				}
				// the control: an in-checkout directory goes through the same recorder and does record calls
				assert.deepStrictEqual(calls, []);
				const ok = yield* rootWithin(fs, path, dir, "sb").pipe(Effect.provide(recordingPlatform(calls)));
				assert.isTrue(Option.isSome(ok));
				assert.isAbove(calls.length, 0);
				assert.deepStrictEqual(
					calls.filter((call) => call.includes("outside")),
					[],
				);
			}),
		),
	);
});
