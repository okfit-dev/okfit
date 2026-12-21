import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git, LsFilesEntry } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { SpanCapture } from "@effected/plugin/testing";
import { Bundle, Diagnostic } from "@okfit/core";
import { Deferred, Effect, Exit, Fiber, Option } from "effect";
import { makeForFolders } from "../../src/engine/Engine.js";
import { runSet } from "../../src/validate/runSet.js";
import { V02_PROJECT } from "../fixtures/bundles.js";
import { BROKEN, PROJECT, PROJECT_TREE } from "../fixtures/folders.js";
import {
	BB_REFERENCING,
	LOCAL_REFERENCE_TREE,
	NESTED_TREE,
	OWN,
	REFUSED_TREE,
	SET_TREE,
	STALE_CONTEXT_TREE,
	TWO_REFERENCING_TREE,
	note,
} from "../fixtures/folderValidate.js";
import { sessionConfig } from "../utils/bundle.js";
import { NOW, NO_GIT_CHECKS, eventOf, inputsAt, pinned } from "../utils/engine.js";
import { macrotask } from "../utils/factGraph.js";
import { added, armableGate, changed, failedOf, folderAt } from "../utils/folders.js";
import {
	addAndValidateAll,
	committing,
	gatedOpen,
	heldNodes,
	lintCodesOf,
	platformOver,
	realGitPlatform,
	recordingPlatform,
	revisionOfSource,
	runNamed,
	setOf,
	unopenable,
	validating,
	withoutBundles,
} from "../utils/folderValidate.js";
import { commit, git, initRepo, lsFilesPathspecs, withDir } from "../utils/git.js";
import { writeTree } from "../utils/set.js";

const build = () => makeForFolders({ disabledChecks: NO_GIT_CHECKS });

/** The run of every entry of the folder's set, as the engine last published it. */
const setRunOf = (engine: Effect.Success<ReturnType<typeof build>>, dir: string) =>
	Effect.gen(function* () {
		return Option.getOrThrow(yield* engine.setRun(dir, (yield* setOf(engine, dir)).bundles));
	});

/**
 * A `Git` double that records how often it is asked whether the local config file is tracked, and says it is when
 * `tracked`. `asked` is the pathspec of each `lsFiles` call, oldest first.
 */
const askingGit = (tracked: boolean, remote?: string) => {
	const recorder = GitFixture.recorder();
	const layer = recorder.layerTest({
		remoteUrl: () => Effect.succeed(remote === undefined ? Option.none() : Option.some(remote)),
		lsFiles: () =>
			Effect.succeed(
				tracked ? [LsFilesEntry.make({ mode: "100644", oid: "0".repeat(40), stage: 0, path: "okfit.local.toml" })] : [],
			),
	});
	return {
		layer,
		get asked(): ReadonlyArray<ReadonlyArray<unknown>> {
			return lsFilesPathspecs(recorder);
		},
	};
};

/** The tree of three bundles of the shared checkout: `kit`, `patterns` and `extra`. */
const THREE_TREE = {
	...PROJECT_TREE,
	"bundles/shared/extra/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
	"bundles/shared/extra/index.md": "# Extra\n",
};

describe("the engine validates a folder's bundles", () => {
	it.effect("setRun equals runSet for the same set and clock", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				const engine = yield* build();
				const { outcome } = yield* addAndValidateAll(engine, dir);
				const set = yield* setOf(engine, dir);
				const mine = Option.getOrThrow(yield* engine.setRun(dir, set.bundles));
				const direct = yield* runSet({ set, bundles: set.bundles, now: NOW, disabledChecks: NO_GIT_CHECKS });
				assert.deepStrictEqual(withoutBundles(mine), withoutBundles(direct));
				// Non-vacuity: three bundles ran, the own one reports its broken link, and `aa` reports the reference that is
				// not there beside the one that is.
				assert.deepStrictEqual(
					[...outcome.bundles.values()].map((one) => one._tag),
					["Validated", "Validated", "Validated"],
				);
				assert.deepStrictEqual(lintCodesOf(mine, "okf"), ["broken-links"]);
				assert.deepStrictEqual(lintCodesOf(mine, "aa"), ["reference-missing"]);
				assert.isTrue(mine.runs.every((entry) => Option.isSome(entry.result)));
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("the folder engine ends each Validate.run with the diagnostics its bundle reports, checks included", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				const { exit, spans } = yield* SpanCapture.run(
					Effect.gen(function* () {
						const engine = yield* build();
						yield* addAndValidateAll(engine, dir);
						const set = yield* setOf(engine, dir);
						return Option.getOrThrow(yield* engine.setRun(dir, set.bundles));
					}),
				);
				if (!Exit.isSuccess(exit)) return assert.fail("the folder run failed");
				const runs = spans.filter((span) => span.name === "Validate.run" && span.outcome !== "unended");
				assert.strictEqual(runs.length, 3);
				const reported = exit.value.runs.flatMap((entry) =>
					Option.isSome(entry.result)
						? [
								entry.result.value.report.conformance.length +
									entry.result.value.report.lint.length +
									entry.result.value.profileDiagnostics.length,
							]
						: [],
				);
				// Non-vacuity: the findings the checks add (a broken link, a missing reference) are in the totals.
				assert.deepStrictEqual(lintCodesOf(exit.value, "okf"), ["broken-links"]);
				assert.deepStrictEqual(lintCodesOf(exit.value, "aa"), ["reference-missing"]);
				assert.isTrue(reported.some((count) => count > 0));
				const recorded = runs.map((span) => span.attributes.get("okfit.diagnostics.count") as number);
				assert.deepStrictEqual(
					[...recorded].sort((left, right) => left - right),
					[...reported].sort((left, right) => left - right),
				);
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("a reference resolves across bundles on the full tier and is reused on the edit tier", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, LOCAL_REFERENCE_TREE);
				const engine = yield* build();
				const aa = join(dir, "aa");
				yield* committing(engine, [added(folderAt(dir))]);
				yield* validating(engine, [aa], "full");
				// The reference landed in a concept of the loaded `pv`, which only the local config declares.
				assert.deepStrictEqual(lintCodesOf(yield* setRunOf(engine, dir), "aa"), ["reference-local-only"]);

				// A concept `pv` did not have when the context was built, and a buffer of `aa` that refers to it.
				yield* writeTree(dir, { "pv/decisions/y.md": note() });
				const text = note("resource: pvt:decisions/y.md\n");
				const edit = yield* engine.dispatch(
					eventOf([{ _tag: "DocumentChanged", path: join(aa, "idea.md"), text }], { tier: "edit" }),
				);
				assert.deepStrictEqual([...edit.bundles.keys()], [aa]);
				// The old context does not know `y`, so it is a file there and not a concept: nothing to advise.
				assert.deepStrictEqual(lintCodesOf(yield* setRunOf(engine, dir), "aa"), []);
				// The context is still there for the edit: a name it never declared is still reported.
				yield* engine.dispatch(
					eventOf([{ _tag: "DocumentChanged", path: join(aa, "idea.md"), text: note("resource: nope:x.md\n") }], {
						tier: "edit",
					}),
				);
				assert.deepStrictEqual(lintCodesOf(yield* setRunOf(engine, dir), "aa"), ["reference-undeclared"]);
				yield* engine.dispatch(
					eventOf([{ _tag: "DocumentChanged", path: join(aa, "idea.md"), text }], { tier: "edit" }),
				);

				yield* validating(engine, [aa], "full");
				assert.deepStrictEqual(lintCodesOf(yield* setRunOf(engine, dir), "aa"), ["reference-local-only"]);
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("a bundle is read once in one event, whether the set's references or its own validation ask for it", () => {
		const calls: Array<string> = [];
		const reads = (root: string) => calls.filter((call) => call === `open ${join(root, "index.md")}`).length;
		return withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				const engine = yield* build();
				yield* committing(engine, [added(folderAt(dir))]);
				const roots = (yield* engine.bundles()).map((bundle) => bundle.root);
				assert.strictEqual(roots.length, 3);

				// The full tier loads what the references need once, into the documents, and each step validates the bundle
				// those documents assemble: a bundle that is both loaded and validated is read once (#655).
				calls.length = 0;
				const full = yield* validating(engine, roots, "full");
				assert.strictEqual(full.bundles.size, 3);
				for (const root of roots) assert.strictEqual(reads(root), 1, `full ${root}`);

				// Only `aa` is validated: it and the `bb` it references are read once, and `okf`, which it does not name, never.
				const [okf, aa, bb] = [join(dir, "okf"), join(dir, "cc/aa"), join(dir, "cc/bb")];
				calls.length = 0;
				assert.strictEqual((yield* validating(engine, [aa], "full")).bundles.size, 1);
				assert.deepStrictEqual([reads(okf), reads(aa), reads(bb)], [0, 1, 1]);

				// The edit tier reads only the bundles it validates, each in its own step (the contexts are kept).
				calls.length = 0;
				assert.strictEqual((yield* validating(engine, roots, "edit")).bundles.size, 3);
				for (const root of roots) assert.strictEqual(reads(root), 1, `edit ${root}`);

				// Control: the counter sees a second load of the same bundle.
				calls.length = 0;
				yield* Bundle.load({ root: roots[0] ?? "" });
				yield* Bundle.load({ root: roots[0] ?? "" });
				assert.strictEqual(reads(roots[0] ?? ""), 2);
			}),
		).pipe(Effect.provide(recordingPlatform(calls)));
	});

	it.effect("a refused checkout is a finding, not a failure", () =>
		withDir("okfit-fv-refused-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, REFUSED_TREE);
				const checkout = join(dir, "mounts", "knowledge");
				const infra = join(checkout, "infra");
				yield* Effect.sync(() => {
					initRepo(checkout);
					commit(checkout, "seed", "2020-01-02T00:00:00Z");
					git(checkout, ["config", "core.fsmonitor", "/bin/false"]);
				});
				const engine = yield* build();
				const { outcome } = yield* addAndValidateAll(engine, dir);

				const refused = outcome.bundles.get(infra);
				assert.strictEqual(refused?._tag, "Refused");
				const finding = refused?._tag === "Refused" ? refused.finding : undefined;
				assert.strictEqual(finding?.code, "bundle-config-invalid");
				assert.strictEqual(finding?.severity, "error");
				assert.include(finding?.message ?? "", "core.fsmonitor");
				// The other bundle validated, and the refused one has no result.
				assert.strictEqual(outcome.bundles.get(join(dir, "okf"))?._tag, "Validated");
				assert.isTrue(Option.isNone(yield* engine.result(infra)));

				const run = yield* setRunOf(engine, dir);
				assert.isTrue(Option.isSome(runNamed(run, "okf").result));
				assert.isTrue(Option.isNone(runNamed(run, "infra").result));
				assert.deepStrictEqual(runNamed(run, "infra").entry.issues, finding === undefined ? [] : [finding]);

				// Control: with the key gone the same bundle validates and its refusal goes.
				yield* Effect.sync(() => git(checkout, ["config", "--unset", "core.fsmonitor"]));
				const again = yield* validating(engine, [infra], "full");
				assert.strictEqual(again.bundles.get(infra)?._tag, "Validated");
				const recovered = runNamed(yield* setRunOf(engine, dir), "infra");
				assert.isTrue(Option.isSome(recovered.result));
				assert.deepStrictEqual(recovered.entry.issues, []);
			}),
		).pipe(Effect.provide(realGitPlatform)),
	);

	it.effect("after a config change every loaded bundle runs again and the others stay unloaded", () => {
		const blocked = new Set<string>();
		const patterns = (dir: string) => join(dir, "bundles/shared/patterns");
		return withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, THREE_TREE);
				const engine = yield* build();
				const kit = join(dir, "bundles/shared/kit");
				const extra = join(dir, "bundles/shared/extra");
				yield* committing(engine, [added(folderAt(dir))]);

				// `kit` runs, `patterns` fails its first step, `extra` is never asked for.
				blocked.add(join(patterns(dir), "index.md"));
				const first = yield* validating(engine, [kit, patterns(dir)], "full");
				assert.strictEqual(first.bundles.get(kit)?._tag, "Validated");
				assert.strictEqual(first.bundles.get(patterns(dir))?._tag, "Failed");
				blocked.clear();

				yield* writeTree(dir, { "okfit.toml": PROJECT.replace('"error"', '"warn"') });
				const outcome = yield* engine.dispatch(eventOf([changed(join(dir, "okfit.toml"))], { tier: "full" }));
				assert.strictEqual(outcome.folders.size, 1, "the config change reached the folder");
				assert.deepStrictEqual([...outcome.bundles.keys()].sort(), [kit, patterns(dir)].sort());
				assert.strictEqual(outcome.bundles.get(patterns(dir))?._tag, "Validated");
				const loaded = new Map((yield* engine.bundles()).map((bundle) => [bundle.root, bundle.loaded]));
				assert.deepStrictEqual([loaded.get(kit), loaded.get(patterns(dir)), loaded.get(extra)], [true, true, false]);
			}),
		).pipe(Effect.provide(unopenable(blocked)));
	});

	it.effect("a bundle that leaves the set is cleared", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				const engine = yield* build();
				yield* addAndValidateAll(engine, dir);
				const okf = join(dir, "okf");
				const concept = join(okf, "idea.md");
				// Control: the bundle has a result and a finding on its concept.
				assert.isTrue(Option.isSome(yield* engine.result(okf)));
				assert.strictEqual((yield* engine.diagnosticsFor(concept)).length, 1);

				// The project now declares another own bundle: `okf` is no longer in the set.
				yield* writeTree(dir, {
					"okfit.toml": SET_TREE["okfit.toml"]?.replace('path = "okf"', 'path = "other"') ?? "",
					"other/index.md": "# Other\n",
				});
				const outcome = yield* engine.dispatch(eventOf([changed(join(dir, "okfit.toml"))], { tier: "full" }));
				assert.isTrue(Option.isNone(yield* engine.result(okf)));
				assert.deepStrictEqual(yield* engine.diagnosticsFor(concept), []);
				assert.isFalse((yield* engine.bundles()).some((bundle) => bundle.root === okf));
				// The bundles still in the set that had run, ran again; the new one was never loaded.
				assert.deepStrictEqual([...outcome.bundles.keys()].sort(), [join(dir, "cc/aa"), join(dir, "cc/bb")].sort());
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("a refused bundle that leaves the set loses its refusal and its mark", () =>
		withDir("okfit-fv-refused-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, REFUSED_TREE);
				const checkout = join(dir, "mounts", "knowledge");
				const infra = join(checkout, "infra");
				yield* Effect.sync(() => {
					initRepo(checkout);
					commit(checkout, "seed", "2020-01-02T00:00:00Z");
					git(checkout, ["config", "core.fsmonitor", "/bin/false"]);
				});
				const engine = yield* build();
				const { outcome } = yield* addAndValidateAll(engine, dir);
				assert.strictEqual(outcome.bundles.get(infra)?._tag, "Refused");
				const project = join(dir, "okfit.toml");
				const refusal = `refusal:${infra}`;
				const before = yield* revisionOfSource(engine, refusal);
				assert.isDefined(before);

				// The checkout leaves the config, then comes back.
				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "okf"\nprofile = "none"\n' });
				yield* engine.dispatch(eventOf([changed(project)], { tier: "full" }));
				// The root left every set, so the refusal is released, not only cleared.
				yield* Effect.promise(macrotask);
				assert.isUndefined(yield* revisionOfSource(engine, refusal), "the refusal was released");
				yield* writeTree(dir, { "okfit.toml": REFUSED_TREE["okfit.toml"] ?? "" });
				const back = yield* engine.dispatch(eventOf([changed(project)], { tier: "full" }));

				// It is in the set again but was never asked for: no mark, no refusal, nothing validated for it.
				assert.isFalse(back.bundles.has(infra));
				const theirs = runNamed(yield* setRunOf(engine, dir), "infra");
				assert.isTrue(Option.isNone(theirs.result));
				assert.deepStrictEqual(theirs.entry.issues, []);
			}),
		).pipe(Effect.provide(realGitPlatform)),
	);

	it.effect(
		"a root that the last folder stops reaching loses its inputs, result, findings and refusal; a root a pin holds keeps them",
		() =>
			withDir("okfit-fv-refused-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, REFUSED_TREE);
					const checkout = join(dir, "mounts", "knowledge");
					const infra = join(checkout, "infra");
					const okf = join(dir, "okf");
					yield* Effect.sync(() => {
						initRepo(checkout);
						commit(checkout, "seed", "2020-01-02T00:00:00Z");
						git(checkout, ["config", "core.fsmonitor", "/bin/false"]);
					});
					const engine = yield* build();
					// The own bundle is pinned; the checkout's `infra` is the folder's alone, and its step is refused.
					yield* engine.dispatch(
						eventOf([pinned(inputsAt(okf, { projectRoot: dir, config: sessionConfig() }))], { validate: "none" }),
					);
					const { outcome } = yield* addAndValidateAll(engine, dir);
					assert.strictEqual(outcome.bundles.get(infra)?._tag, "Refused");
					assert.strictEqual(outcome.bundles.get(okf)?._tag, "Validated");
					const before = yield* heldNodes(engine);
					for (const node of [
						`inputs:${infra}`,
						`result:${infra}`,
						`refusal:${infra}`,
						`setFindings:${dir}`,
						`folder:${dir}`,
					]) {
						assert.include(before, node);
					}
					assert.include(before, `byFile[${okf}]`);
					// Non-vacuity: the folder read config files, so there is something of its own to release.
					assert.isTrue(before.some((node) => node.startsWith("config:")));

					yield* committing(engine, [{ _tag: "FolderRemoved", folder: dir }]);
					yield* Effect.promise(macrotask);
					const after = yield* heldNodes(engine);
					// Nothing the engine holds names the root the folder reached alone, the folder, or a config file it read.
					assert.deepStrictEqual(
						after.filter((node) => node.includes(infra) || /^(folder|setFindings|config:|rejection)/.test(node)),
						[],
					);
					// The pinned root keeps its inputs, its result and what derives from it.
					for (const node of [`inputs:${okf}`, `result:${okf}`, `rendered[${okf}]`, `byFile[${okf}]`]) {
						assert.include(after, node);
					}
					assert.isTrue(Option.isSome(yield* engine.result(okf)));
					assert.isTrue(Option.isNone(yield* engine.result(infra)));
					assert.deepStrictEqual(
						(yield* engine.bundles()).map((bundle) => bundle.root),
						[okf],
					);
				}),
			).pipe(Effect.provide(realGitPlatform)),
	);

	it.effect("an open buffer under a root survives the root's release, and is read when a folder reaches it again", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...PROJECT_TREE, "bundles/shared/kit/idea.md": note() });
				const engine = yield* build();
				const kit = join(dir, "bundles/shared/kit");
				const idea = join(kit, "idea.md");
				const codes = () => Effect.map(engine.diagnosticsFor(idea), (list) => list.map((d) => d.code));
				yield* committing(engine, [added(folderAt(dir))]);
				// The buffer has a broken link the file on disk does not.
				yield* engine.dispatch(
					eventOf([{ _tag: "DocumentOpened", path: idea, text: note("", "See [gone](missing.md)."), version: 1 }], {
						tier: "full",
						validate: [kit],
					}),
				);
				assert.deepStrictEqual(yield* codes(), ["broken-links"]);
				const revision = (yield* engine.sources()).find((source) => source.kind === "documents")?.revision;

				// The last folder leaves: the root is released, and the buffer is not part of it.
				yield* committing(engine, [{ _tag: "FolderRemoved", folder: dir }]);
				yield* Effect.promise(macrotask);
				assert.isFalse((yield* heldNodes(engine)).some((node) => node.includes(kit)));
				assert.deepStrictEqual(yield* codes(), []);
				assert.strictEqual((yield* engine.sources()).find((source) => source.kind === "documents")?.revision, revision);

				// A folder reaches the root again: the open buffer is what its step reads, not the file on disk.
				yield* committing(engine, [added(folderAt(dir))]);
				yield* validating(engine, [kit], "full");
				assert.deepStrictEqual(yield* codes(), ["broken-links"]);
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("removing one of two folders that share a root and a config file keeps what the other still holds", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...PROJECT_TREE, "sub/.keep": "" });
				const engine = yield* build();
				const sub = join(dir, "sub");
				const kit = join(dir, "bundles/shared/kit");
				const project = join(dir, "okfit.toml");
				// `sub` finds the project file above it: both folders read it, and both reach the checkout's two bundles.
				yield* committing(engine, [added(folderAt(dir)), added(folderAt(sub))]);
				assert.isTrue((yield* engine.bundles()).every((bundle) => bundle.folders.length === 2));
				yield* validating(engine, [kit], "full");
				const nodes = [
					`inputs:${kit}`,
					`result:${kit}`,
					`rendered[${kit}]`,
					`byFile[${kit}]`,
					`config:${project}`,
					`rejection:${project}`,
					`folder:${dir}`,
				];
				const before = yield* heldNodes(engine);
				for (const node of nodes) assert.include(before, node, "before the removal");

				yield* committing(engine, [{ _tag: "FolderRemoved", folder: sub }]);
				yield* Effect.promise(macrotask);
				const after = yield* heldNodes(engine);
				for (const node of nodes) assert.include(after, node, "after the removal");
				// Non-vacuity: the removal did release the removed folder's own node.
				assert.include(before, `folder:${sub}`);
				assert.notInclude(after, `folder:${sub}`);
				assert.isTrue(Option.isSome(yield* engine.result(kit)));
				assert.deepStrictEqual(
					(yield* engine.bundles()).map((bundle) => [bundle.root, bundle.folders]),
					[
						[kit, [dir]],
						[join(dir, "bundles/shared/patterns"), [dir]],
					],
				);
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect(
		"an open buffer under a root a remaining folder still reaches is still read after another folder leaves",
		() =>
			withDir("okfit-fv-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { ...PROJECT_TREE, "sub/.keep": "", "bundles/shared/kit/idea.md": note() });
					const engine = yield* build();
					const sub = join(dir, "sub");
					const kit = join(dir, "bundles/shared/kit");
					const idea = join(kit, "idea.md");
					const codes = () => Effect.map(engine.diagnosticsFor(idea), (list) => list.map((d) => d.code));
					yield* committing(engine, [added(folderAt(dir)), added(folderAt(sub))]);
					// The buffer has a broken link the file on disk does not.
					yield* engine.dispatch(
						eventOf([{ _tag: "DocumentOpened", path: idea, text: note("", "See [gone](missing.md)."), version: 1 }], {
							tier: "full",
							validate: [kit],
						}),
					);
					assert.deepStrictEqual(yield* codes(), ["broken-links"]);

					yield* committing(engine, [{ _tag: "FolderRemoved", folder: sub }]);
					yield* Effect.promise(macrotask);
					// The root is still reached by `dir`: its result is kept, and the buffer is still what the findings come from.
					assert.isTrue(Option.isSome(yield* engine.result(kit)));
					assert.deepStrictEqual(yield* codes(), ["broken-links"]);
					// And a step that reads it again reads the buffer, not the file on disk.
					yield* validating(engine, [kit], "full");
					assert.deepStrictEqual(yield* codes(), ["broken-links"]);
				}),
			).pipe(Effect.provide(platformOver())),
	);

	it.effect("diagnosticsFor merges a config file's rejection", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...PROJECT_TREE,
					"bundles/shared/kit/idea.md": note("", "See [gone](missing.md)."),
				});
				const engine = yield* build();
				const kit = join(dir, "bundles/shared/kit");
				yield* committing(engine, [added(folderAt(dir))]);
				yield* validating(engine, [kit], "full");

				const concept = yield* engine.diagnosticsFor(join(kit, "idea.md"));
				assert.deepStrictEqual(
					concept.map((diagnostic) => [diagnostic.code, diagnostic.file]),
					[["broken-links", "idea.md"]],
				);
				// Control: nothing is rejected yet, so the bundle's own config file has nothing to say.
				assert.deepStrictEqual(yield* engine.diagnosticsFor(join(kit, "okfit.toml")), []);

				yield* writeTree(dir, { "bundles/shared/kit/okfit.toml": "this = is = not toml\n" });
				const outcome = yield* committing(engine, [changed(join(kit, "okfit.toml"))]);
				assert.deepStrictEqual(outcome.rejected, [join(kit, "okfit.toml")]);
				const rejected = yield* engine.diagnosticsFor(join(kit, "okfit.toml"));
				assert.deepStrictEqual(
					rejected.map((diagnostic) => [diagnostic.code, diagnostic.file]),
					[["bundle-config-invalid", join(kit, "okfit.toml")]],
				);
				// The concept keeps its own diagnostics, and a file nobody owns has none.
				assert.deepStrictEqual(yield* engine.diagnosticsFor(join(kit, "idea.md")), concept);
				assert.deepStrictEqual(yield* engine.diagnosticsFor(join(dir, "elsewhere.md")), []);
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("the set step skips the tracked-local check on the edit tier and when untracked is off", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const scenario = (untracked: boolean, tier: "edit" | "full") => {
					const probe = askingGit(true);
					return Effect.gen(function* () {
						const engine = yield* makeForFolders(untracked ? {} : { disabledChecks: NO_GIT_CHECKS });
						yield* committing(engine, [added(folderAt(dir))]);
						const roots = (yield* engine.bundles()).map((bundle) => bundle.root);
						yield* validating(engine, roots, tier);
						const run = yield* setRunOf(engine, dir);
						return {
							asked: probe.asked.length,
							findings: run.issues.filter((issue) => issue.code === "config-local-tracked").length,
						};
					}).pipe(Effect.provide(platformOver(probe.layer)));
				};
				// Control: on the full tier with the git lint on, git is asked once and the finding is the set's.
				assert.deepStrictEqual(yield* scenario(true, "full"), { asked: 1, findings: 1 });
				assert.deepStrictEqual(yield* scenario(true, "edit"), { asked: 0, findings: 0 });
				assert.deepStrictEqual(yield* scenario(false, "full"), { asked: 0, findings: 0 });
			}),
		),
	);

	it.effect("the set step runs once per folder in every event that validates a bundle of it or resolved it", () => {
		const probe = askingGit(true);
		return withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* makeForFolders({});
				const kit = join(dir, "bundles/shared/kit");
				const asked = () => probe.asked.length;

				// An event that resolves the folder and validates nothing runs the set step.
				yield* engine.dispatch(eventOf([added(folderAt(dir))], { tier: "full", validate: "none" }));
				assert.strictEqual(asked(), 1);
				const roots = (yield* engine.bundles()).map((bundle) => bundle.root);
				assert.strictEqual(roots.length, 2);

				// Two bundles of one folder validated: still one set step.
				yield* validating(engine, roots, "full");
				assert.strictEqual(asked(), 2);

				// Nothing changed and nothing validated: none. A config file read again as it was resolves nothing: none.
				yield* engine.dispatch(eventOf([], { tier: "full", validate: "none" }));
				yield* engine.dispatch(eventOf([changed(join(dir, "okfit.toml"))], { tier: "full", validate: "none" }));
				assert.strictEqual(asked(), 2);

				// The edit tier runs the set step without the tracked check.
				yield* validating(engine, roots, "edit");
				assert.strictEqual(asked(), 2);

				// A document of one bundle changed on the full tier validates that bundle: one more.
				const text = note();
				yield* engine.dispatch(
					eventOf([{ _tag: "DocumentOpened", path: join(kit, "idea.md"), text }], { tier: "full" }),
				);
				assert.strictEqual(asked(), 3);
				assert.isTrue(probe.asked.every((pathspec) => pathspec.join() === "okfit.local.toml"));
			}),
		).pipe(Effect.provide(platformOver(probe.layer)));
	});

	it.effect("a folder that is removed takes its set findings and its bundles with it", () => {
		const probe = askingGit(true);
		return withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* makeForFolders({});
				const { roots } = yield* addAndValidateAll(engine, dir);
				const findings = `setFindings:${dir}`;
				assert.deepStrictEqual(
					(yield* setRunOf(engine, dir)).issues.map((issue) => issue.code),
					["config-local-tracked"],
				);
				const before = yield* revisionOfSource(engine, findings);
				assert.isDefined(before);

				yield* committing(engine, [{ _tag: "FolderRemoved", folder: dir }]);
				assert.isTrue(Option.isNone(yield* engine.setRun(dir, [])));
				yield* Effect.promise(macrotask);
				assert.isUndefined(yield* revisionOfSource(engine, findings), "the findings were released with the folder");
				assert.deepStrictEqual(yield* engine.bundles(), []);
				for (const root of roots) assert.isTrue(Option.isNone(yield* engine.result(root)));
			}),
		).pipe(Effect.provide(platformOver(probe.layer)));
	});

	it.effect("target adds migration findings to setRun", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, V02_PROJECT);
				const engine = yield* build();
				const { roots } = yield* addAndValidateAll(engine, dir);
				const without = yield* setRunOf(engine, dir);
				const bundle = (run: typeof without) => Option.getOrThrow(run.runs[0]?.result ?? Option.none());
				assert.deepStrictEqual(bundle(without).migration, []);

				yield* validating(engine, roots, "full", { target: "0.3" });
				const mine = yield* setRunOf(engine, dir);
				assert.isAbove(bundle(mine).migration.length, 0);
				const set = yield* setOf(engine, dir);
				const direct = yield* runSet({
					set,
					bundles: set.bundles,
					now: NOW,
					disabledChecks: NO_GIT_CHECKS,
					target: "0.3",
				});
				assert.deepStrictEqual(withoutBundles(mine), withoutBundles(direct));
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("a bundle that stops loading keeps its result and recovers", () => {
		const blocked = new Set<string>();
		return withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				const kit = join(dir, "bundles/shared/kit");
				yield* committing(engine, [added(folderAt(dir))]);
				yield* validating(engine, [kit], "full");
				const kept = Option.getOrThrow(yield* engine.result(kit));

				blocked.add(join(kit, "index.md"));
				const failed = yield* validating(engine, [kit], "full");
				assert.strictEqual(failed.bundles.get(kit)?._tag, "Failed");
				// The last result stands, in the engine and in the set's run.
				assert.strictEqual(Option.getOrThrow(yield* engine.result(kit)), kept);
				assert.isTrue(Option.isSome(runNamed(yield* setRunOf(engine, dir), "kit").result));

				blocked.clear();
				const recovered = yield* validating(engine, [kit], "full");
				assert.strictEqual(recovered.bundles.get(kit)?._tag, "Validated");
				assert.notStrictEqual(Option.getOrThrow(yield* engine.result(kit)), kept);
			}),
		).pipe(Effect.provide(unopenable(blocked)));
	});

	it.effect("diagnosticsFor gives the nearest enclosing bundle's diagnostics under nested roots", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, NESTED_TREE);
				const sub = join(dir, "sub");
				const engine = yield* build();
				yield* committing(engine, [added(folderAt(dir)), added(folderAt(sub))]);
				const roots = (yield* engine.bundles()).map((bundle) => bundle.root);
				assert.deepStrictEqual([...roots].sort(), [dir, sub].sort());
				yield* validating(engine, roots, "full");
				// Control: the outer bundle reads the inner file too, under its own relative path.
				assert.isTrue((yield* engine.bundleDiagnostics(dir)).has("sub/idea.md"));

				const label = (list: ReadonlyArray<{ readonly code: string; readonly file: string }>) =>
					list.map((diagnostic) => [diagnostic.code, diagnostic.file]);
				assert.deepStrictEqual(label(yield* engine.diagnosticsFor(join(sub, "idea.md"))), [
					["broken-links", "idea.md"],
				]);
				assert.deepStrictEqual(label(yield* engine.diagnosticsFor(join(dir, "top.md"))), [["broken-links", "top.md"]]);
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("a root that leaves the set and comes back builds a fresh reference context, not the forgotten one", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, LOCAL_REFERENCE_TREE);
				const engine = yield* build();
				const aa = join(dir, "aa");
				const project = join(dir, "okfit.toml");
				const buffer = {
					_tag: "DocumentOpened",
					path: join(aa, "idea.md"),
					text: note("resource: nope:x.md\n"),
				} as const;
				yield* committing(engine, [added(folderAt(dir))]);
				yield* validating(engine, [aa], "full");
				// Control: the edit tier reuses the context the full tier built, so the undeclared name is reported.
				yield* engine.dispatch(eventOf([buffer], { tier: "edit" }));
				assert.deepStrictEqual(lintCodesOf(yield* setRunOf(engine, dir), "aa"), ["reference-undeclared"]);

				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "okf"\nprofile = "none"\n' });
				yield* committing(engine, [changed(project)]);
				assert.isTrue(Option.isNone(yield* engine.result(aa)));
				// While `aa` is out of the set, `pv` gains a concept `y`, which the forgotten context does not know.
				yield* writeTree(dir, { "pv/decisions/y.md": note() });
				yield* writeTree(dir, { "okfit.toml": LOCAL_REFERENCE_TREE["okfit.toml"] ?? "" });
				yield* committing(engine, [changed(project)]);

				// Back in the set, `aa` has no context, so its first edit-tier event builds a fresh one: `y` is a concept of
				// `pv` there. The forgotten context would have read it as a file and advised nothing.
				const text = note("resource: pvt:decisions/y.md\n");
				yield* engine.dispatch(
					eventOf([{ _tag: "DocumentChanged", path: join(aa, "idea.md"), text }], { tier: "edit" }),
				);
				assert.deepStrictEqual(lintCodesOf(yield* setRunOf(engine, dir), "aa"), ["reference-local-only"]);
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("setRun is None for a folder that is unknown or failed", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...PROJECT_TREE, "okfit.toml": BROKEN });
				const engine = yield* build();
				yield* committing(engine, [added(folderAt(dir))]);
				failedOf(yield* engine.folder(dir));
				assert.isTrue(Option.isNone(yield* engine.setRun(dir, [])));
				assert.isTrue(Option.isNone(yield* engine.setRun(join(dir, "elsewhere"), [])));

				// Control: once the folder resolves it answers.
				yield* writeTree(dir, PROJECT_TREE);
				yield* committing(engine, [changed(join(dir, "okfit.toml"))]);
				assert.isTrue(Option.isSome(yield* engine.setRun(dir, [])));
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("a root held by two folders has one result, carried with each folder's own entry issues", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...SET_TREE, "sub/keep.txt": "" });
				const sub = join(dir, "sub");
				const engine = yield* build();
				const explicit = Option.some(join(dir, "okfit.toml"));
				yield* committing(engine, [added(folderAt(sub, { explicitConfigPath: explicit }))]);
				const { roots } = yield* addAndValidateAll(engine, dir);
				assert.strictEqual(roots.length, 3);
				assert.isTrue((yield* engine.bundles()).every((bundle) => bundle.folders.length === 2));

				const marker = Diagnostic.make({
					file: "",
					code: "bundle-config-invalid",
					severity: "warning",
					message: "marker",
				});
				const first = yield* setRunOf(engine, dir);
				const second = Option.getOrThrow(
					yield* engine.setRun(
						sub,
						(yield* setOf(engine, sub)).bundles.map((entry) =>
							entry.name === "okf" ? { ...entry, issues: [marker] } : entry,
						),
					),
				);
				const one = Option.getOrThrow(runNamed(first, "okf").result);
				const other = Option.getOrThrow(runNamed(second, "okf").result);
				assert.strictEqual(other.bundle, one.bundle);
				assert.deepStrictEqual(other.report.lint, [...one.report.lint, marker]);
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("a root a pin owns keeps the pin's result in the folder's run", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				const broken = note("", "See [gone](missing.md).");
				yield* writeTree(dir, {
					...PROJECT_TREE,
					"bundles/shared/kit/idea.md": broken,
					"bundles/shared/patterns/idea.md": broken,
				});
				const engine = yield* build();
				const kit = join(dir, "bundles/shared/kit");
				const patterns = join(dir, "bundles/shared/patterns");
				yield* committing(engine, [added(folderAt(dir))]);
				const config = sessionConfig({ broken_links: "off" });
				yield* engine.dispatch(
					eventOf([pinned(inputsAt(kit, { projectRoot: dir, config }))], { validate: [kit, patterns], tier: "full" }),
				);

				const run = yield* setRunOf(engine, dir);
				const pin = Option.getOrThrow(yield* engine.result(kit));
				const mine = Option.getOrThrow(runNamed(run, "kit").result);
				assert.strictEqual(mine.bundle, pin.bundle);
				assert.deepStrictEqual(mine.report.lint, pin.report.lint);
				assert.notInclude(lintCodesOf(run, "kit"), "broken-links");
				// Control: the folder's own config reports the same broken link in the bundle it owns.
				assert.include(lintCodesOf(run, "patterns"), "broken-links");
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("validating only a pinned bundle that declares a reference loads no folder set", () => {
		const calls: Array<string> = [];
		const reads = (root: string) => calls.filter((call) => call === `open ${join(root, "index.md")}`).length;
		return withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				const engine = yield* build();
				const aa = join(dir, "cc/aa");
				const bb = join(dir, "cc/bb");
				yield* committing(engine, [added(folderAt(dir))]);

				// Control: not pinned, `aa` declares a reference, so `bb` is loaded: it is read though not validated.
				calls.length = 0;
				yield* validating(engine, [aa], "full");
				assert.strictEqual(reads(bb), 1);

				yield* engine.dispatch(eventOf([pinned(inputsAt(aa, { projectRoot: dir }))], { validate: "none" }));
				calls.length = 0;
				const outcome = yield* validating(engine, [aa], "full");
				assert.strictEqual(outcome.bundles.get(aa)?._tag, "Validated");
				assert.deepStrictEqual([reads(aa), reads(bb), reads(join(dir, "okf"))], [1, 0, 0]);
			}),
		).pipe(Effect.provide(recordingPlatform(calls)));
	});

	it.effect("a pinned bundle whose first step failed runs again after a folder change", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				const root = join(dir, "pinned");
				const first = yield* engine.dispatch(
					eventOf([pinned(inputsAt(root, { projectRoot: dir }))], { validate: [root], tier: "full" }),
				);
				assert.strictEqual(first.bundles.get(root)?._tag, "Failed");
				assert.isTrue(Option.isNone(yield* engine.result(root)));

				yield* writeTree(dir, { "pinned/index.md": "# Pinned\n" });
				const outcome = yield* engine.dispatch(eventOf([added(folderAt(dir))], { tier: "full" }));
				assert.strictEqual(outcome.bundles.get(root)?._tag, "Validated");
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("an edit-tier event after a config change reports per the new declarations", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, LOCAL_REFERENCE_TREE);
				const engine = yield* build();
				const aa = join(dir, "aa");
				yield* committing(engine, [added(folderAt(dir))]);
				yield* validating(engine, [aa], "full");
				assert.deepStrictEqual(lintCodesOf(yield* setRunOf(engine, dir), "aa"), ["reference-local-only"]);

				// `aa` stops declaring the reference; an edit-tier event reuses its context under the new declarations.
				yield* writeTree(dir, { "aa/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n' });
				const outcome = yield* engine.dispatch(eventOf([changed(join(aa, "okfit.toml"))], { tier: "edit" }));
				assert.strictEqual(outcome.bundles.get(aa)?._tag, "Validated");
				assert.deepStrictEqual(lintCodesOf(yield* setRunOf(engine, dir), "aa"), []);
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("an edit-tier event after a config gains a reference sees the bundle it names", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				const docs = '\n[references.docs]\nrepo = "o/n"\npath = "okf"\n';
				yield* writeTree(dir, { ...LOCAL_REFERENCE_TREE, "aa/okfit.toml": OWN(docs) });
				const engine = yield* build();
				const aa = join(dir, "aa");
				yield* committing(engine, [added(folderAt(dir))]);
				yield* validating(engine, [aa], "full");
				assert.deepStrictEqual(lintCodesOf(yield* setRunOf(engine, dir), "aa"), ["reference-undeclared"]);

				// `aa` now names `pv`, which the kept context was built without: it must be loaded, not read as a plain file.
				yield* writeTree(dir, { "aa/okfit.toml": OWN(`${docs}\n[references.pvt]\nrepo = "o/n"\npath = "pv"\n`) });
				yield* engine.dispatch(eventOf([changed(join(aa, "okfit.toml"))], { tier: "edit" }));
				assert.deepStrictEqual(lintCodesOf(yield* setRunOf(engine, dir), "aa"), ["reference-local-only"]);
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("the first edit-tier event of a bundle that declares a reference lints it", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				const engine = yield* build();
				const aa = join(dir, "cc/aa");
				yield* committing(engine, [added(folderAt(dir))]);
				const outcome = yield* validating(engine, [aa], "edit");
				assert.strictEqual(outcome.bundles.get(aa)?._tag, "Validated");
				// The reference that resolves says nothing; the one whose target is not there is `reference-missing`.
				const run = yield* setRunOf(engine, dir);
				assert.deepStrictEqual(lintCodesOf(run, "aa"), ["reference-missing"]);
				const messages = Option.getOrThrow(runNamed(run, "aa").result).report.lint.map((finding) => finding.message);
				assert.isTrue(messages.every((message) => message.includes("gone.md") && !message.includes("ideas/x.md")));
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("the first edit-tier event loads each needed bundle once and the next loads only what it validates", () => {
		const calls: Array<string> = [];
		const reads = (root: string) => calls.filter((call) => call === `open ${join(root, "index.md")}`).length;
		return withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				const engine = yield* build();
				const [okf, aa, bb] = [join(dir, "okf"), join(dir, "cc/aa"), join(dir, "cc/bb")];
				yield* committing(engine, [added(folderAt(dir))]);

				// Only `aa` is validated: it and the `bb` it references are loaded once, and `okf` is not. `aa`'s step validates
				// the bundle that load read into its documents, so `aa` is read once too (#655).
				calls.length = 0;
				yield* validating(engine, [aa], "edit");
				assert.deepStrictEqual([reads(okf), reads(aa), reads(bb)], [0, 1, 1]);

				// The context is kept: the next edit-tier event loads only the bundle it validates.
				calls.length = 0;
				yield* validating(engine, [aa], "edit");
				assert.deepStrictEqual([reads(okf), reads(aa), reads(bb)], [0, 1, 0]);
				assert.deepStrictEqual(lintCodesOf(yield* setRunOf(engine, dir), "aa"), ["reference-missing"]);
			}),
		).pipe(Effect.provide(recordingPlatform(calls)));
	});

	it.effect("the first edit-tier event asks git nothing about the local file", () => {
		const probe = askingGit(true, "o/n");
		return withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, LOCAL_REFERENCE_TREE);
				const engine = yield* makeForFolders({});
				const aa = join(dir, "aa");
				yield* committing(engine, [added(folderAt(dir))]);
				yield* validating(engine, [aa], "edit");
				assert.strictEqual(probe.asked.length, 0);
				const run = yield* setRunOf(engine, dir);
				assert.deepStrictEqual(lintCodesOf(run, "aa"), ["reference-local-only"]);
				assert.deepStrictEqual(run.issues, []);
				// Control: the full tier asks, once, and the finding is the set's.
				yield* validating(engine, [aa], "full");
				assert.strictEqual(probe.asked.length, 1);
				assert.deepStrictEqual(
					(yield* setRunOf(engine, dir)).issues.map((issue) => issue.code),
					["config-local-tracked"],
				);
			}),
		).pipe(Effect.provide(platformOver(probe.layer)));
	});

	it.effect("on the edit tier a bundle with a context keeps it and a sibling without one gets a fresh one", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, TWO_REFERENCING_TREE);
				const engine = yield* build();
				const [aa, cc] = [join(dir, "aa"), join(dir, "cc")];
				yield* committing(engine, [added(folderAt(dir))]);
				yield* validating(engine, [aa], "full");
				assert.deepStrictEqual(lintCodesOf(yield* setRunOf(engine, dir), "aa"), ["reference-missing"]);

				// `pv` gains the concept both bundles refer to. `aa`'s context was built without it; `cc` has none yet. A full
				// event that validates nothing moves the disk revision, as a save elsewhere does: the disk checks read the disk
				// again on the next event, where a keystroke alone would be answered with what the last `full` event read.
				yield* writeTree(dir, { "pv/decisions/y.md": note() });
				yield* validating(engine, [], "full");
				yield* validating(engine, [aa, cc], "edit");
				const run = yield* setRunOf(engine, dir);
				// The kept context sees `y` as a file, so there is nothing to advise; the fresh one sees a concept of `pv`.
				assert.deepStrictEqual(lintCodesOf(run, "aa"), []);
				assert.deepStrictEqual(lintCodesOf(run, "cc"), ["reference-local-only"]);
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("an edit-tier load that fails leaves a bundle that has a context running", () => {
		const blocked = new Set<string>();
		return withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, TWO_REFERENCING_TREE);
				const engine = yield* build();
				const [aa, cc] = [join(dir, "aa"), join(dir, "cc")];
				yield* committing(engine, [added(folderAt(dir))]);
				yield* validating(engine, [aa], "full");

				// `cc` has no context, so the event needs a load, which fails; `aa` has one and goes on without it.
				blocked.add(join(dir, "pv/index.md"));
				const outcome = yield* validating(engine, [aa, cc], "edit");
				assert.deepStrictEqual([outcome.bundles.get(aa)?._tag, outcome.bundles.get(cc)?._tag], ["Validated", "Failed"]);
			}),
		).pipe(Effect.provide(unopenable(blocked)));
	});

	it.effect("an edit-tier load that fails fails the bundle that needed it", () => {
		const blocked = new Set<string>();
		return withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, LOCAL_REFERENCE_TREE);
				const engine = yield* build();
				const aa = join(dir, "aa");
				yield* committing(engine, [added(folderAt(dir))]);
				blocked.add(join(dir, "pv/index.md"));
				assert.strictEqual((yield* validating(engine, [aa], "edit")).bundles.get(aa)?._tag, "Failed");
				// Control: once the sibling opens, the same event validates.
				blocked.clear();
				assert.strictEqual((yield* validating(engine, [aa], "edit")).bundles.get(aa)?._tag, "Validated");
				assert.deepStrictEqual(lintCodesOf(yield* setRunOf(engine, dir), "aa"), ["reference-local-only"]);
			}),
		).pipe(Effect.provide(unopenable(blocked)));
	});
});

describe("a read of the set's last run waits for the step in flight", () => {
	it.live("setRun answers what the event published, never a mix of it and the run before", () => {
		const { gate, arm } = armableGate();
		return withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				const engine = yield* build();
				const { roots } = yield* addAndValidateAll(engine, dir);
				const bb = join(dir, "cc/bb");
				assert.isTrue(roots.includes(bb));
				assert.notInclude(lintCodesOf(yield* setRunOf(engine, dir), "bb"), "broken-links");

				// An open buffer of `bb` with a broken link; the event's step is held while it loads `bb`.
				arm(join(bb, "index.md"));
				const text = note("", "See [gone](missing.md).");
				const event = yield* Effect.forkChild(
					engine.dispatch(
						eventOf([{ _tag: "DocumentOpened", path: join(bb, "new.md"), text, version: 1 }], {
							tier: "full",
							validate: [bb],
						}),
					),
				);
				yield* Deferred.await(gate.arrived);

				const read = yield* Effect.forkChild(setRunOf(engine, dir));
				for (let turn = 0; turn < 50; turn++) yield* Effect.yieldNow;
				// The step has not published yet, and the read does not answer from before it.
				assert.isUndefined(read.pollUnsafe());

				yield* Deferred.succeed(gate.release, undefined);
				yield* Fiber.join(event);
				const during = yield* Fiber.join(read);
				assert.include(lintCodesOf(during, "bb"), "broken-links");
				assert.deepStrictEqual(withoutBundles(during), withoutBundles(yield* setRunOf(engine, dir)));
			}),
		).pipe(Effect.provide(gatedOpen(gate)));
	});
});

describe("a context kept on the edit tier", () => {
	it.effect("is stored only for a bundle that declares a reference", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, STALE_CONTEXT_TREE);
				const engine = yield* build();
				const aa = join(dir, "aa");
				const bb = join(dir, "bb");
				yield* committing(engine, [added(folderAt(dir))]);
				// The first event, on the edit tier: `aa` declares a reference and has no context, so the set loads once for it;
				// `bb` declares nothing and takes no context from that load.
				yield* validating(engine, [aa, bb], "edit");

				// A concept `pv` did not have then, and `bb` now declares the reference that names it.
				yield* writeTree(dir, { "pv/decisions/y.md": note(), "bb/okfit.toml": BB_REFERENCING });
				yield* engine.dispatch(eventOf([changed(join(bb, "okfit.toml"))], { tier: "edit", validate: [bb] }));
				// `bb` has no context of its own to reuse, so its first event with a reference loads the set again and sees `y`.
				const codes = lintCodesOf(yield* setRunOf(engine, dir), "bb");
				assert.include(codes, "reference-local-only");
			}),
		).pipe(Effect.provide(platformOver())),
	);
});

describe("planMigration of a folder bundle", () => {
	// The bundle declares no `okf_version`, so it reads as older than the target.
	const OLDER_TREE = {
		"okfit.toml": '[bundle]\npath = "okf"\nprofile = "none"\n',
		"okf/index.md": "# Index\n\n- [A](a.md)\n",
		"okf/a.md": note(),
	};

	it.effect("follows the engine's migrationTarget, and is None without one", () =>
		withDir("okfit-fv-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, OLDER_TREE);
				const okf = join(dir, "okf");
				const targeted = yield* makeForFolders({ disabledChecks: NO_GIT_CHECKS, migrationTarget: "0.3" });
				yield* addAndValidateAll(targeted, dir);
				const plan = Option.getOrThrow(yield* targeted.planMigration(okf, { now: NOW }));
				assert.deepStrictEqual(
					plan.edits.map((edit) => edit.path),
					["index.md"],
				);
				// Control: the same folder under an engine with no target plans nothing.
				const untargeted = yield* build();
				yield* addAndValidateAll(untargeted, dir);
				assert.isTrue(Option.isNone(yield* untargeted.planMigration(okf, { now: NOW })));
				// A root no folder reaches and no pin names has no inputs, so nothing to plan either.
				assert.isTrue(Option.isNone(yield* targeted.planMigration(join(dir, "elsewhere"), { now: NOW })));
			}),
		).pipe(Effect.provide(platformOver())),
	);
});

describe("the real git platform", () => {
	it.effect("reads none of the user's git configuration", () =>
		withDir("okfit-fv-iso-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				const global = join(dir, "global.gitconfig");
				yield* writeTree(dir, { "global.gitconfig": "[okfit]\n\tprobe = leaked\n" });
				const git = yield* Git;
				const read = () => git.configGet(dir, "okfit.probe");
				// Control: a global config that git is pointed at is read by a plain `git config`.
				yield* Effect.acquireUseRelease(
					Effect.sync(() => {
						const previous = process.env.GIT_CONFIG_GLOBAL;
						process.env.GIT_CONFIG_GLOBAL = global;
						return previous;
					}),
					() =>
						Effect.gen(function* () {
							assert.deepStrictEqual(
								execFileSync("git", ["config", "okfit.probe"], { cwd: dir }).toString().trim(),
								"leaked",
							);
							// The layer's own run options override the process environment the command inherits.
							assert.isTrue(Option.isNone(yield* read()));
						}),
					(previous) =>
						Effect.sync(() => {
							if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL;
							else process.env.GIT_CONFIG_GLOBAL = previous;
						}),
				);
			}),
		).pipe(Effect.provide(realGitPlatform)),
	);
});
