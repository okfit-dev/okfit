import { rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { Git } from "@effected/git";
import { SpanCapture, assertNotSame, assertSame } from "@effected/plugin/testing";
import type { AppDirs, Xdg } from "@effected/xdg";
import { OkfitConfig } from "@okfit/core";
import type { GitHistory } from "@okfit/profiles";
import type { FileSystem, Path } from "effect";
import { Deferred, Effect, Exit, Fiber, Graph, Option } from "effect";
import type { Digest } from "effect/crypto";
import { describeConfigStates } from "../../src/checks/status.js";
import { provideConfig } from "../../src/config/layer.js";
import { mergeWithProfile, resolveProjectConfig } from "../../src/config/resolve.js";
import type { BundleSet } from "../../src/config/set.js";
import { resolveBundleSet } from "../../src/config/set.js";
import type { EngineFolderServices } from "../../src/engine/Engine.js";
import { make as makeEngine } from "../../src/engine/Engine.js";
import { rejectionDiagnostics } from "../../src/engine/render.js";
import type { ProfileResolver } from "../../src/profiles/resolver.js";
import {
	BROKEN,
	BROKEN_RANGE,
	COLLIDING,
	COLLIDING_TREE,
	LOCAL,
	OWN,
	PROJECT,
	PROJECT_TREE,
	SHARED_PROJECT_TREE,
	SYNTAX_LINE_1,
	SYNTAX_LINE_3,
} from "../fixtures/folders.js";
import { NO_GIT_CHECKS, enginePlatform, eventOf, inputsAt, pinned } from "../utils/engine.js";
import { macrotask } from "../utils/factGraph.js";
import {
	added,
	armableGate,
	build,
	changed,
	failedOf,
	folderAt,
	foldersPlatform,
	gatedFolders,
	recordingFolders,
	removed,
	resolvedOf,
	send,
	sourceAt,
	unreadableFolders,
} from "../utils/folders.js";
import { heldNodes } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import { PlainPlatform } from "../utils/platform.js";
import { manifestText, moduleText, overwrite, uniqueKey } from "../utils/profileReload.js";
import { testProfiles } from "../utils/profiles.js";
import { touching, writeTree } from "../utils/set.js";

const names = (set: BundleSet) => set.bundles.map((entry) => entry.name).sort();

const gone = (dir: string, rel: string) => Effect.promise(() => rm(join(dir, rel)));

/** The project file broken in a place the TOML parser can point at. */
const TYPO = '[checkouts.shared\nrepo = "x"\n';

describe("the engine's folders", () => {
	it.effect("a folder resolves to the set resolveBundleSet gives", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				const outcome = yield* send(engine, [added(folderAt(dir))]);
				const state = resolvedOf(yield* engine.folder(dir));

				const input = folderAt(dir).resolve;
				const direct = yield* Effect.gen(function* () {
					const resolved = yield* resolveProjectConfig(input).pipe(
						provideConfig({ explicitConfigPath: Option.none(), discoveryCwd: dir }),
					);
					return { resolved, set: yield* resolveBundleSet(resolved) };
				}).pipe(Effect.provide(foldersPlatform));

				assert.deepStrictEqual(state.set, direct.set);
				assert.deepStrictEqual(state.resolved, direct.resolved);
				// Non-vacuity: the tree gives a set with two bundles, and the local override reached the config.
				assert.deepStrictEqual(names(state.set), ["kit", "patterns"]);
				assert.strictEqual(state.resolved.config.lint?.missing_index, "error");
				assert.isTrue(Option.isSome(state.resolved.localConfig));
				assert.strictEqual(outcome.folders.get(dir), Option.getOrThrow(yield* engine.folder(dir)));
				assert.include(outcome.accepted, join(dir, "okfit.toml"));
				assert.isTrue(Option.isNone(yield* engine.folder(join(dir, "elsewhere"))));
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("resolving loads no bundle", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				const { exit, spans } = yield* SpanCapture.run(send(engine, [added(folderAt(dir))]));
				assert.isTrue(Exit.isSuccess(exit));
				// Positive control: the dispatch span is there to be read.
				assert.isTrue(spans.some((span) => span.name === "Engine.dispatch"));
				assert.isFalse(spans.some((span) => span.name === "Engine.bundleStep"));
				const listed = yield* engine.bundles();
				assert.deepStrictEqual(listed.map((bundle) => bundle.root).sort(), [
					join(dir, "bundles/shared/kit"),
					join(dir, "bundles/shared/patterns"),
				]);
				assert.isTrue(listed.every((bundle) => !bundle.loaded && bundle.folders.length === 1));
				assert.isTrue(Option.isNone(yield* engine.result(join(dir, "bundles/shared/kit"))));
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	// The same rule as the bundle step's: an engine built inside a span does not parent a folder event's decodes to it.
	it.effect("a config decode sits under the dispatch when the engine was built inside a span", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const { spans } = yield* SpanCapture.run(
					Effect.gen(function* () {
						const engine = yield* build().pipe(Effect.withSpan("Outer.build"));
						yield* send(engine, [added(folderAt(dir))]).pipe(Effect.withSpan("Outer.call"));
					}),
				);
				const decodes = spans.filter((span) => span.name === "Engine.decodeConfig");
				// Positive control: the folder's config files were decoded, so there is a parent to read.
				assert.isAbove(decodes.length, 0);
				// A decode on the folder's resolution sits below `BundleSet.resolve`, itself under the dispatch.
				for (const decode of decodes) {
					assert.include(SpanCapture.ancestorNames(spans, decode), "Engine.dispatch");
				}
				const dispatches = spans.filter((span) => span.name === "Engine.dispatch");
				assert.strictEqual(dispatches.length, 1);
				assert.deepStrictEqual(dispatches[0]?.parent, Option.some("Outer.call"));
				for (const span of spans.filter((candidate) => candidate.name.startsWith("Engine."))) {
					assert.notInclude(SpanCapture.ancestorNames(spans, span), "Outer.build", span.name);
				}
				// The set resolver's span is not `Engine.*` either, and takes its parent from the same capture. (The folder's
				// resolution reads its config files through the staged reads, so `ProjectConfig.resolve` is not part of it.)
				const resolves = spans.filter((span) => span.name === "BundleSet.resolve");
				// Positive control: the set was resolved under the dispatch, so there is a parent chain to read.
				assert.isAbove(resolves.length, 0);
				for (const span of resolves) {
					assert.include(SpanCapture.ancestorNames(spans, span), "Engine.dispatch", span.name);
					assert.notInclude(SpanCapture.ancestorNames(spans, span), "Outer.build", span.name);
				}
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a typo in the project config keeps the last good set", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const before = resolvedOf(yield* engine.folder(dir));
				const file = join(dir, "okfit.toml");

				yield* writeTree(dir, { "okfit.toml": TYPO });
				const outcome = yield* send(engine, [changed(file)]);
				const after = resolvedOf(yield* engine.folder(dir));
				assert.deepStrictEqual(after.set, before.set);
				assert.deepStrictEqual(after.resolved.config, before.resolved.config);
				assert.deepStrictEqual(outcome.rejected, [file]);
				assert.deepStrictEqual(outcome.accepted, []);

				const source = yield* sourceAt(engine, file);
				assert.strictEqual(source?.revision, 1);
				const rejection = Option.getOrThrow(source?.rejection ?? Option.none());
				assert.include(rejection.message, "malformed config");
				assert.isTrue(Option.isSome(rejection.location));
				// A last good value is in force, so the rejection is served as the one diagnostic on the file.
				const served = yield* engine.diagnosticsFor(file);
				assert.deepStrictEqual(served, rejectionDiagnostics(Option.some(rejection)));
				assert.strictEqual(served[0]?.code, "config-invalid");
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("with no last good value a broken project config fails the folder with today's error", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...PROJECT_TREE, "okfit.toml": TYPO });
				const engine = yield* build();
				const outcome = yield* send(engine, [added(folderAt(dir))]);
				const failed = failedOf(yield* engine.folder(dir));
				assert.strictEqual(failed.error._tag, "ConfigMalformedError");
				assert.strictEqual(outcome.folders.get(dir)?._tag, "Failed");

				const direct = yield* Effect.flip(
					resolveProjectConfig(folderAt(dir).resolve).pipe(
						provideConfig({ explicitConfigPath: Option.none(), discoveryCwd: dir }),
					),
				).pipe(Effect.provide(foldersPlatform));
				assert.strictEqual(failed.error.message, direct.message);

				// The file is rejected at revision 0, and with no last good value no diagnostic is served for it.
				const file = join(dir, "okfit.toml");
				const source = yield* sourceAt(engine, file);
				assert.strictEqual(source?.revision, 0);
				assert.isTrue(Option.isSome(source?.rejection ?? Option.none()));
				assert.deepStrictEqual(yield* engine.diagnosticsFor(file), []);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect(
		"a first resolution with a local file that does not decode fails the folder with the local file's error",
		() =>
			withDir("okfit-folders-", (dir) =>
				Effect.gen(function* () {
					const local = join(dir, "okfit.local.toml");
					yield* writeTree(dir, { ...PROJECT_TREE, "okfit.local.toml": BROKEN });
					const engine = yield* build();
					const outcome = yield* send(engine, [added(folderAt(dir))]);
					const failed = failedOf(yield* engine.folder(dir));
					assert.strictEqual(outcome.folders.get(dir)?._tag, "Failed");
					if (failed.error._tag !== "ConfigMalformedError")
						return assert.fail(`expected ConfigMalformedError, got ${failed.error._tag}`);
					assert.strictEqual(failed.error.path, local);
					const site = failed.site;
					assert.deepStrictEqual(site.path, Option.some(local));
					// The syntax error is on the file's first line, and the site says so.
					assert.deepStrictEqual({ ...Option.getOrThrow(site.range) }, BROKEN_RANGE);

					const direct = yield* Effect.flip(
						resolveProjectConfig(folderAt(dir).resolve).pipe(
							provideConfig({ explicitConfigPath: Option.none(), discoveryCwd: dir }),
						),
					).pipe(Effect.provide(foldersPlatform));
					assert.strictEqual(failed.error.message, direct.message);
					// The file is rejected on record, so its diagnostic is not lost with the folder.
					assert.isTrue(Option.isSome((yield* sourceAt(engine, local))?.rejection ?? Option.none()));
				}),
			).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect(
		"a failed folder reads a local file it never placed only once the project file is right, and fails with it",
		() =>
			withDir("okfit-folders-", (dir) =>
				Effect.gen(function* () {
					const project = join(dir, "okfit.toml");
					const local = join(dir, "okfit.local.toml");
					const bare = Object.fromEntries(Object.entries(PROJECT_TREE).filter(([file]) => file !== "okfit.local.toml"));
					yield* writeTree(dir, { ...bare, "okfit.toml": TYPO });
					const engine = yield* build();
					yield* send(engine, [added(folderAt(dir))]);
					const before = failedOf(yield* engine.folder(dir));
					assert.strictEqual(before.error._tag, "ConfigMalformedError");
					assert.deepStrictEqual(before.site.path, Option.some(project));
					assert.isUndefined(yield* sourceAt(engine, local));

					// The folder never got as far as the local file, so no folder has it placed: its event reads nothing and changes nothing.
					yield* writeTree(dir, { "okfit.local.toml": BROKEN });
					const idle = yield* send(engine, [changed(local)]);
					assert.strictEqual(idle.folders.size, 0);
					assert.deepStrictEqual(idle.rejected, []);
					assert.strictEqual(failedOf(yield* engine.folder(dir)), before);
					assert.isUndefined(yield* sourceAt(engine, local));

					// Once the project file is right the local file is read, and with no set to fall back to its error is the failure.
					yield* writeTree(dir, { "okfit.toml": PROJECT });
					const outcome = yield* send(engine, [changed(project)]);
					assert.strictEqual(outcome.folders.get(dir)?._tag, "Failed");
					assert.include(outcome.rejected, local);
					const after = failedOf(yield* engine.folder(dir));
					assert.notStrictEqual(after, before);
					if (after.error._tag !== "ConfigMalformedError")
						return assert.fail(`expected ConfigMalformedError, got ${after.error._tag}`);
					assert.strictEqual(after.error.path, local);
					const site = after.site;
					assert.deepStrictEqual(site.path, Option.some(local));
					assert.deepStrictEqual({ ...Option.getOrThrow(site.range) }, BROKEN_RANGE);
					assert.isTrue(Option.isSome((yield* sourceAt(engine, local))?.rejection ?? Option.none()));

					// Positive control: the local file put right resolves the folder.
					yield* writeTree(dir, { "okfit.local.toml": LOCAL });
					yield* send(engine, [changed(local)]);
					assert.strictEqual(resolvedOf(yield* engine.folder(dir)).resolved.config.lint?.missing_index, "error");
				}),
			).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a first resolution with a local file the set cannot take fails the folder with the set's error", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...COLLIDING_TREE,
					"okfit.toml": '[bundle]\npath = "okf"\nname = "dup"\n',
					"okfit.local.toml": '[bundles.dup]\npath = "other"\n',
				});
				const engine = yield* build();
				const outcome = yield* send(engine, [added(folderAt(dir))]);
				assert.strictEqual(outcome.folders.get(dir)?._tag, "Failed");
				const failed = failedOf(yield* engine.folder(dir));
				assert.strictEqual(failed.error._tag, "BundleSetConfigError");

				const direct = yield* Effect.flip(
					resolveProjectConfig(folderAt(dir).resolve).pipe(
						Effect.flatMap(resolveBundleSet),
						provideConfig({ explicitConfigPath: Option.none(), discoveryCwd: dir }),
					),
				).pipe(Effect.provide(foldersPlatform));
				assert.strictEqual(failed.error.message, direct.message);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a folder the set cannot take fails with a site on the project file and no range", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				const project = join(dir, "okfit.toml");
				yield* writeTree(dir, {
					...COLLIDING_TREE,
					"okfit.toml": '[bundle]\npath = "okf"\nname = "dup"\n',
					"okfit.local.toml": '[bundles.dup]\npath = "other"\n',
				});
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const failed = failedOf(yield* engine.folder(dir));
				assert.strictEqual(failed.error._tag, "BundleSetConfigError");
				const site = failed.site;
				assert.deepStrictEqual(site.path, Option.some(project));
				assert.isTrue(Option.isNone(site.range));
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect(
		"a folder first resolved over a project file already on record fails on a local file the set cannot take",
		() =>
			withDir("okfit-folders-", (dir) =>
				Effect.gen(function* () {
					const project = join(dir, "okfit.toml");
					const other = join(dir, "other-folder");
					yield* writeTree(dir, { ...COLLIDING_TREE, "okfit.toml": '[bundle]\npath = "okf"\nname = "dup"\n' });
					const engine = yield* build();
					// The project file is accepted by the first folder, so for the second it is not new: only the local file is.
					yield* send(engine, [added(folderAt(dir))]);
					yield* writeTree(dir, { "okfit.local.toml": '[bundles.dup]\npath = "other"\n' });
					const outcome = yield* send(engine, [added(folderAt(other, { explicitConfigPath: Option.some(project) }))]);
					assert.strictEqual(outcome.folders.get(other)?._tag, "Failed");
					assert.strictEqual(failedOf(yield* engine.folder(other)).error._tag, "BundleSetConfigError");
					// The first folder is untouched: nothing re-resolved it.
					resolvedOf(yield* engine.folder(dir));
				}),
			).pipe(Effect.provide(foldersPlatform)),
	);

	for (const [label, local] of [
		["does not decode", BROKEN],
		["makes a set that cannot exist", '[bundles.dup]\npath = "other"\n'],
	] as const) {
		it.effect(`a resolved folder that gains a local file that ${label} keeps its set, and the file is rejected`, () =>
			withDir("okfit-folders-", (dir) =>
				Effect.gen(function* () {
					const file = join(dir, "okfit.local.toml");
					yield* writeTree(dir, { ...COLLIDING_TREE, "okfit.toml": '[bundle]\npath = "okf"\nname = "dup"\n' });
					const engine = yield* build();
					yield* send(engine, [added(folderAt(dir))]);
					const before = resolvedOf(yield* engine.folder(dir));

					yield* writeTree(dir, { "okfit.local.toml": local });
					const outcome = yield* send(engine, [changed(file)]);
					assert.deepStrictEqual(outcome.rejected, [file]);
					// The very state object stays in force: the file that never had a good value counts as absent.
					assert.strictEqual(resolvedOf(yield* engine.folder(dir)), before);
					assert.isTrue(Option.isSome((yield* sourceAt(engine, file))?.rejection ?? Option.none()));
				}),
			).pipe(Effect.provide(foldersPlatform)),
		);
	}

	for (const [label, local] of [
		["does not decode", BROKEN],
		["makes a set that cannot exist", '[bundles.dup]\npath = "other"\n'],
	] as const) {
		it.effect(
			`a resolved folder shows the one diagnostic of a local file that ${label} and never loaded, until it is fixed`,
			() =>
				withDir("okfit-folders-", (dir) =>
					Effect.gen(function* () {
						const file = join(dir, "okfit.local.toml");
						yield* writeTree(dir, { ...COLLIDING_TREE, "okfit.toml": '[bundle]\npath = "okf"\nname = "dup"\n' });
						const engine = yield* build();
						yield* send(engine, [added(folderAt(dir))]);
						assert.deepStrictEqual(yield* engine.diagnosticsFor(file), []);

						// The file never had a good value, so the folder keeps its set and the file's rejection is what the user sees.
						yield* writeTree(dir, { "okfit.local.toml": local });
						yield* send(engine, [changed(file)]);
						resolvedOf(yield* engine.folder(dir));
						const rejection = Option.getOrThrow((yield* sourceAt(engine, file))?.rejection ?? Option.none());
						const served = yield* engine.diagnosticsFor(file);
						assert.deepStrictEqual(served, rejectionDiagnostics(Option.some(rejection)));
						assert.strictEqual(served.length, 1);
						assert.strictEqual(served[0]?.code, "config-invalid");
						assert.strictEqual(served[0]?.severity, "error");
						assert.strictEqual(served[0]?.file, file);

						// Fixed: accepted, and the diagnostic is gone.
						yield* writeTree(dir, { "okfit.local.toml": LOCAL });
						const fixed = yield* send(engine, [changed(file)]);
						assert.deepStrictEqual(fixed.accepted, [file]);
						assert.deepStrictEqual(yield* engine.diagnosticsFor(file), []);
					}),
				).pipe(Effect.provide(foldersPlatform)),
		);
	}

	it.effect("a resolved folder that gains a higher-ranked project file that does not decode shows its diagnostic", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const before = resolvedOf(yield* engine.folder(dir));
				// `.okfit.toml` ranks above the `okfit.toml` the folder resolved over.
				const higher = join(dir, ".okfit.toml");
				yield* writeTree(dir, { ".okfit.toml": TYPO });
				const outcome = yield* send(engine, [changed(higher)]);
				assert.deepStrictEqual(outcome.rejected, [higher]);
				assert.strictEqual(resolvedOf(yield* engine.folder(dir)), before);
				const served = yield* engine.diagnosticsFor(higher);
				assert.strictEqual(served.length, 1);
				assert.strictEqual(served[0]?.code, "config-invalid");
				assert.strictEqual(served[0]?.file, higher);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect(
		"a failed folder's file that never loaded renders nothing from the rejection (its failure is the finding)",
		() =>
			withDir("okfit-folders-", (dir) =>
				Effect.gen(function* () {
					const local = join(dir, "okfit.local.toml");
					yield* writeTree(dir, { ...PROJECT_TREE, "okfit.local.toml": BROKEN });
					const engine = yield* build();
					yield* send(engine, [added(folderAt(dir))]);
					assert.deepStrictEqual(failedOf(yield* engine.folder(dir)).site.path, Option.some(local));
					assert.isTrue(Option.isSome((yield* sourceAt(engine, local))?.rejection ?? Option.none()));
					assert.deepStrictEqual(yield* engine.diagnosticsFor(local), []);
				}),
			).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect(
		"a file that never loaded is shown only while every folder that holds it is resolved (a failed folder's own failure is the finding otherwise)",
		() =>
			withDir("okfit-folders-", (dir) =>
				Effect.gen(function* () {
					const b = join(dir, "b");
					const local = join(dir, "okfit.local.toml");
					yield* writeTree(dir, SHARED_PROJECT_TREE);
					const engine = yield* build();
					yield* send(engine, [added(folderAt(dir))]);
					yield* writeTree(dir, { "okfit.local.toml": BROKEN });
					yield* send(engine, [changed(local)]);
					resolvedOf(yield* engine.folder(dir));
					assert.strictEqual((yield* engine.diagnosticsFor(local)).length, 1);

					// A folder added now reads the same project file and local file with no set in force: it fails on the file.
					const addedB = yield* send(engine, [added(folderAt(b, { pathArg: Option.some(b) }))]);
					assert.strictEqual(addedB.folders.get(b)?._tag, "Failed");
					assert.deepStrictEqual(failedOf(yield* engine.folder(b)).site.path, Option.some(local));
					resolvedOf(yield* engine.folder(dir));
					// One holder is failed: its own `config-invalid` is the finding, so the rejection adds none.
					assert.deepStrictEqual(yield* engine.diagnosticsFor(local), []);

					// The failed folder goes: the one that holds the file alone is resolved, and the rejection shows again.
					yield* send(engine, [{ _tag: "FolderRemoved", folder: b }]);
					assert.strictEqual((yield* engine.diagnosticsFor(local)).length, 1);
				}),
			).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a TOML syntax error that moves is a new failure", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "okfit.toml");
				yield* writeTree(dir, { "okfit.toml": SYNTAX_LINE_1 });
				const engine = yield* build();
				const first = yield* send(engine, [added(folderAt(dir))]);
				const site1 = failedOf(yield* engine.folder(dir)).site;
				assert.deepStrictEqual(site1.path, Option.some(file));
				assert.strictEqual(Option.getOrThrow(site1.range).line, 0);
				assert.strictEqual(first.folders.get(dir)?._tag, "Failed");

				// The config was never good and is still broken, with the same message, but the error moved.
				yield* writeTree(dir, { "okfit.toml": SYNTAX_LINE_3 });
				const second = yield* send(engine, [changed(file)]);
				assert.strictEqual(second.folders.get(dir)?._tag, "Failed");
				const site2 = failedOf(yield* engine.folder(dir)).site;
				assert.deepStrictEqual(site2.path, Option.some(file));
				assert.strictEqual(Option.getOrThrow(site2.range).line, 2);
				assert.notStrictEqual(Option.getOrThrow(site2.range).offset, Option.getOrThrow(site1.range).offset);

				// Positive control: the same text again is the same failure, and publishes nothing.
				const same = yield* send(engine, [changed(file)]);
				assert.strictEqual(same.folders.size, 0);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a good project edit takes effect while the local override is rejected", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const project = join(dir, "okfit.toml");
				const local = join(dir, "okfit.local.toml");

				yield* writeTree(dir, { "okfit.local.toml": BROKEN });
				const first = yield* send(engine, [changed(local)]);
				assert.deepStrictEqual(first.rejected, [local]);

				yield* writeTree(dir, { "okfit.toml": PROJECT.replace('"error"', '"off"') });
				yield* send(engine, [changed(project)]);
				const state = resolvedOf(yield* engine.folder(dir));
				assert.strictEqual(state.resolved.config.lint?.broken_links, "off");
				// The local file's last good keys are still in force.
				assert.strictEqual(state.resolved.config.lint?.missing_index, "error");
				assert.strictEqual(Option.getOrThrow(state.resolved.localConfig).lint?.missing_index, "error");

				const rejected = (yield* engine.sources()).filter((source) => Option.isSome(source.rejection));
				assert.deepStrictEqual(
					rejected.map((source) => source.path),
					[local],
				);
				assert.strictEqual((yield* sourceAt(engine, project))?.revision, 2);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect(
		"describeConfigStates reports a rejected local override with its reason and the project file committed",
		() =>
			withDir("okfit-folders-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, PROJECT_TREE);
					const engine = yield* build();
					yield* send(engine, [added(folderAt(dir))]);
					const project = join(dir, "okfit.toml");
					const local = join(dir, "okfit.local.toml");
					const sources = resolvedOf(yield* engine.folder(dir)).set.sources;

					// A control: nothing is rejected yet, so every source is committed.
					const before = describeConfigStates(sources, yield* engine.sources());
					assert.isTrue(before.length > 0);
					assert.isTrue(before.every((state) => state.state === "committed" && state.reason === null));

					yield* writeTree(dir, { "okfit.local.toml": BROKEN });
					yield* send(engine, [changed(local)]);
					const states = describeConfigStates(sources, yield* engine.sources());
					const rejected = states.filter((state) => state.state === "rejected");
					assert.deepStrictEqual(
						rejected.map((state) => [state.path, state.tier]),
						[[local, "local"]],
					);
					assert.include(rejected[0]?.reason ?? "", "malformed config");
					assert.deepStrictEqual(
						states.find((state) => state.path === project),
						{ path: project, tier: "project", state: "committed", reason: null },
					);
				}),
			).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a good local edit takes effect while the project config is rejected", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const project = join(dir, "okfit.toml");
				const local = join(dir, "okfit.local.toml");

				yield* writeTree(dir, { "okfit.toml": TYPO });
				assert.deepStrictEqual((yield* send(engine, [changed(project)])).rejected, [project]);

				// The merged decode of the local file reads the broken project file, so it blames the project file: the
				// local file is not rejected, and its last good value stays in force.
				yield* writeTree(dir, { "okfit.local.toml": '[lint]\nmissing_index = "off"\n' });
				const outcome = yield* send(engine, [changed(local)]);
				assert.deepStrictEqual(outcome.rejected, []);
				const state = resolvedOf(yield* engine.folder(dir));
				assert.strictEqual(Option.getOrThrow(state.resolved.localConfig).lint?.missing_index, "error");
				const localSource = yield* sourceAt(engine, local);
				assert.isDefined(localSource);
				assert.strictEqual(localSource?.revision, 1);
				assert.isTrue(Option.isNone(localSource?.rejection ?? Option.none()));
				assert.isTrue(Option.isSome((yield* sourceAt(engine, project))?.rejection ?? Option.none()));

				// Once the project file is good again the local edit is read.
				yield* writeTree(dir, { "okfit.toml": PROJECT });
				yield* send(engine, [changed(project)]);
				const fixed = resolvedOf(yield* engine.folder(dir));
				assert.strictEqual(fixed.resolved.config.lint?.missing_index, "off");
				assert.strictEqual((yield* sourceAt(engine, local))?.revision, 2);
				assert.isTrue((yield* engine.sources()).every((source) => Option.isNone(source.rejection)));
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a config that describes two bundles with one name is rejected whole", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...PROJECT_TREE, ...COLLIDING_TREE });
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const before = resolvedOf(yield* engine.folder(dir));
				const file = join(dir, "okfit.toml");

				yield* writeTree(dir, { "okfit.toml": `${PROJECT}\n${COLLIDING}` });
				const outcome = yield* send(engine, [changed(file)]);
				assert.deepStrictEqual(outcome.rejected, [file]);
				const after = resolvedOf(yield* engine.folder(dir));
				assert.deepStrictEqual(after.set, before.set);
				const source = yield* sourceAt(engine, file);
				const rejection = Option.getOrThrow(source?.rejection ?? Option.none());
				assert.include(rejection.message, "dup");
				assert.isTrue(Option.isNone(rejection.location));
				assert.strictEqual(source?.revision, 1);
				const served = yield* engine.diagnosticsFor(file);
				assert.strictEqual(served.length, 1);
				assert.strictEqual(served[0]?.message, rejection.message);

				// The same text again is not decoded or rejected a second time.
				const again = yield* send(engine, [changed(file)]);
				assert.strictEqual(again.folders.size, 0);
				assert.deepStrictEqual(again.rejected, []);

				// With no last good value the folder fails with the resolver's own error.
				const fresh = yield* build();
				yield* send(fresh, [added(folderAt(dir))]);
				const failed = failedOf(yield* fresh.folder(dir));
				assert.strictEqual(failed.error._tag, "BundleSetConfigError");
				assert.deepStrictEqual(yield* fresh.diagnosticsFor(file), []);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a rejected file is tried again when the config around it changes", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				const project = join(dir, "okfit.toml");
				const local = join(dir, "okfit.local.toml");
				yield* writeTree(dir, { ...COLLIDING_TREE, "okfit.toml": '[bundle]\npath = "okf"\nname = "dup"\n' });
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				assert.deepStrictEqual(names(resolvedOf(yield* engine.folder(dir)).set), ["dup"]);

				// A local override that names a second `dup` makes a set that cannot exist, so it is rejected whole.
				yield* writeTree(dir, { "okfit.local.toml": '[bundles.dup]\npath = "other"\n' });
				assert.deepStrictEqual((yield* send(engine, [changed(local)])).rejected, [local]);
				assert.deepStrictEqual(names(resolvedOf(yield* engine.folder(dir)).set), ["dup"]);
				assert.isTrue(Option.isNone(resolvedOf(yield* engine.folder(dir)).resolved.localConfig));

				// Its text has not changed, but the project no longer names a `dup`: the same text is read again, and taken.
				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "okf"\nname = "solo"\n' });
				const outcome = yield* send(engine, [changed(project)]);
				assert.deepStrictEqual(names(resolvedOf(yield* engine.folder(dir)).set), ["dup", "solo"]);
				// The bundle the local file adds is read for the first time too.
				assert.sameMembers([...outcome.accepted], [project, local, join(dir, "other/okfit.toml")]);
				const source = yield* sourceAt(engine, local);
				assert.strictEqual(source?.revision, 1);
				assert.isTrue(Option.isNone(source?.rejection ?? Option.none()));
				assert.deepStrictEqual(yield* engine.diagnosticsFor(local), []);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a mounted bundle's rejected config keeps validating by its last good value", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				const kit = join(dir, "bundles/shared/kit/okfit.toml");
				yield* writeTree(dir, {
					...PROJECT_TREE,
					"bundles/shared/kit/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
				});
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const entryOf = (state: ReturnType<typeof resolvedOf>) =>
					state.set.bundles.find((entry) => entry.name === "kit");
				assert.strictEqual(entryOf(resolvedOf(yield* engine.folder(dir)))?.state, "present");
				assert.deepStrictEqual(yield* engine.diagnosticsFor(kit), []);

				yield* writeTree(dir, { "bundles/shared/kit/okfit.toml": BROKEN });
				const outcome = yield* send(engine, [changed(kit)]);
				assert.deepStrictEqual(outcome.rejected, [kit]);
				const kept = entryOf(resolvedOf(yield* engine.folder(dir)));
				assert.strictEqual(kept?.state, "present");
				assert.strictEqual(kept?.profileName, "none");
				const served = yield* engine.diagnosticsFor(kit);
				assert.strictEqual(served.length, 1);
				assert.strictEqual(served[0]?.code, "bundle-config-invalid");
				assert.strictEqual(served[0]?.file, kit);

				// On first sight the same file makes the entry invalid, and no rejection diagnostic is served.
				const first = yield* build();
				yield* send(first, [added(folderAt(dir))]);
				assert.strictEqual(entryOf(resolvedOf(yield* first.folder(dir)))?.state, "invalid");
				assert.deepStrictEqual(yield* first.diagnosticsFor(kit), []);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a config event reads no file a folder has not placed", () => {
		const calls: Array<string> = [];
		return withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...PROJECT_TREE, "outside/secret.toml": 'secret = "x"\n', "stranger/other.toml": OWN });
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const kit = join(dir, "bundles/shared/kit/okfit.toml");
				const secret = join(dir, "outside/secret.toml");
				const stranger = join(dir, "stranger/other.toml");

				// Positive control: a recorded project file is read by the event, so the recorder sees reads.
				calls.length = 0;
				yield* send(engine, [changed(join(dir, "okfit.toml"))]);
				assert.isAbove(touching(calls, join(dir, "okfit.toml")).length, 0);

				// A path no folder has on record is never read by the event itself: discovery decides whether it matters.
				calls.length = 0;
				yield* send(engine, [changed(stranger), removed(stranger)]);
				assert.deepStrictEqual(touching(calls, stranger), []);

				// A mounted bundle's file that now leads out of its checkout is placed by the resolver, which refuses it: no
				// read follows the link, from the event or from the resolution.
				yield* gone(dir, "bundles/shared/kit/okfit.toml");
				yield* Effect.promise(() => symlink(secret, kit));
				calls.length = 0;
				const outcome = yield* send(engine, [changed(kit)]);
				assert.strictEqual(outcome.folders.size, 1);
				assert.deepStrictEqual(touching(calls, secret, kit), []);
				const entry = resolvedOf(yield* engine.folder(dir)).set.bundles.find((bundle) => bundle.name === "kit");
				assert.strictEqual(entry?.state, "invalid");
			}),
		).pipe(Effect.provide(recordingFolders(calls)));
	});

	it.effect("removing the local override removes the override", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const local = join(dir, "okfit.local.toml");
				yield* writeTree(dir, { "okfit.local.toml": BROKEN });
				yield* send(engine, [changed(local)]);
				assert.isTrue(Option.isSome((yield* sourceAt(engine, local))?.rejection ?? Option.none()));

				yield* gone(dir, "okfit.local.toml");
				yield* send(engine, [removed(local)]);
				const state = resolvedOf(yield* engine.folder(dir));
				assert.isTrue(Option.isNone(state.resolved.localConfig));
				assert.notStrictEqual(state.resolved.config.lint?.missing_index, "error");
				assert.isUndefined(yield* sourceAt(engine, local));
				assert.deepStrictEqual(yield* engine.diagnosticsFor(local), []);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("removing a rejected project config falls back to defaults", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const project = join(dir, "okfit.toml");
				yield* writeTree(dir, { "okfit.toml": TYPO });
				yield* send(engine, [changed(project)]);
				assert.strictEqual(resolvedOf(yield* engine.folder(dir)).resolved.config.lint?.broken_links, "error");

				yield* gone(dir, "okfit.toml");
				yield* send(engine, [removed(project)]);
				const state = resolvedOf(yield* engine.folder(dir));
				assert.isTrue(Option.isNone(state.resolved.discovered));
				assert.strictEqual(state.resolved.config.lint?.broken_links, OkfitConfig.DEFAULTS.lint?.broken_links);
				// The checkout the old file declared is gone; what is left is the default bundle, which is not mounted.
				assert.deepStrictEqual(state.set.checkouts, []);
				assert.deepStrictEqual(
					state.set.bundles.map((entry) => [entry.name, entry.state]),
					[["okf", "not-mounted"]],
				);
				assert.isUndefined(yield* sourceAt(engine, project));
				assert.deepStrictEqual(yield* engine.diagnosticsFor(project), []);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a new nearer config file is seen", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				yield* writeTree(dir, { "okfit.toml": TYPO });
				yield* send(engine, [changed(join(dir, "okfit.toml"))]);

				const nearer = join(dir, ".okfit.toml");
				yield* writeTree(dir, { ".okfit.toml": '[lint]\nbroken_links = "off"\n' });
				const outcome = yield* send(engine, [changed(nearer)]);
				const state = resolvedOf(yield* engine.folder(dir));
				assert.strictEqual(state.resolved.config.lint?.broken_links, "off");
				assert.strictEqual(Option.getOrThrow(state.resolved.discovered).path, nearer);
				assert.include(outcome.accepted, nearer);
				// The file it replaced is no longer read by any folder, so it is no longer on record.
				assert.isUndefined(yield* sourceAt(engine, join(dir, "okfit.toml")));
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("the same text again resolves nothing", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const before = yield* engine.sources();
				const outcome = yield* send(engine, [changed(join(dir, "okfit.toml")), changed(join(dir, "okfit.local.toml"))]);
				assert.deepStrictEqual(outcome.decoded, []);
				assert.deepStrictEqual(outcome.accepted, []);
				assert.deepStrictEqual(outcome.rejected, []);
				assert.strictEqual(outcome.folders.size, 0);
				assert.deepStrictEqual(outcome.recomputed, []);
				assert.deepStrictEqual(yield* engine.sources(), before);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("sources lists every config file and the documents", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const all = yield* engine.sources();
				const configs = all.filter((source) => source.kind === "config");
				assert.deepStrictEqual(
					configs.map((source) => source.path).sort(),
					[
						join(dir, "okfit.local.toml"),
						join(dir, "okfit.toml"),
						join(dir, "bundles/shared/okfit.toml"),
						join(dir, "bundles/shared/kit/okfit.toml"),
						join(dir, "bundles/shared/patterns/okfit.toml"),
					].sort(),
				);
				assert.isTrue(configs.every((source) => source.revision === 1 && Option.isNone(source.rejection)));
				const documents = all.filter((source) => source.kind === "documents");
				assert.strictEqual(documents.length, 1);
				assert.strictEqual(documents[0]?.path, "");

				// The documents entry follows the documents source.
				const opened = yield* engine.dispatch(
					eventOf([{ _tag: "DocumentOpened", path: join(dir, "x.md"), text: "x" }], { validate: "none" }),
				);
				assert.isAbove(opened.sequence, 0);
				const moved = (yield* engine.sources()).find((source) => source.kind === "documents");
				assert.isAbove(moved?.revision ?? 0, documents[0]?.revision ?? 0);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a config file two folders share is one source", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...PROJECT_TREE, "sub/.keep": "" });
				const engine = yield* build();
				const sub = join(dir, "sub");
				yield* send(engine, [added(folderAt(dir)), added(folderAt(sub))]);
				const project = join(dir, "okfit.toml");
				assert.strictEqual((yield* engine.sources()).filter((source) => source.path === project).length, 1);
				assert.isTrue((yield* engine.bundles()).every((bundle) => bundle.folders.length === 2));

				yield* writeTree(dir, { "okfit.toml": TYPO });
				const outcome = yield* send(engine, [changed(project)]);
				assert.deepStrictEqual(outcome.rejected, [project]);
				// Both folders fall back to the last good values, which is the state they already had: neither is published.
				assert.strictEqual(outcome.folders.size, 0);
				assert.strictEqual((yield* engine.sources()).filter((source) => source.path === project).length, 1);
				resolvedOf(yield* engine.folder(dir));
				resolvedOf(yield* engine.folder(sub));
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("two folders that reach one root share it", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"kb/okfit.toml": OWN,
					"kb/index.md": "# Kb\n",
					"a/okfit.toml": '[bundles.kb]\npath = "../kb"\n',
					"b/okfit.toml": '[bundles.kb]\npath = "../kb"\naccess = "read"\n',
				});
				const engine = yield* build();
				const a = join(dir, "a");
				const b = join(dir, "b");
				yield* send(engine, [added(folderAt(a))]);
				const first = yield* engine.configRevision(join(dir, "kb"));
				assert.isAbove(first, 0);
				yield* send(engine, [added(folderAt(b))]);
				const listed = yield* engine.bundles();
				assert.strictEqual(listed.length, 1);
				assert.strictEqual(listed[0]?.root, join(dir, "kb"));
				assert.deepStrictEqual(listed[0]?.folders, [a, b]);
				assert.strictEqual(listed[0]?.access, "read");
				assert.isTrue(Option.isSome(listed[0]?.entry ?? Option.none()));
				// One set of inputs, written once: the second folder reaching the root does not write them again. The number is a
				// value of the graph's one counter (every node draws from it), so what is pinned is that it did not move.
				assert.strictEqual(yield* engine.configRevision(join(dir, "kb")), first);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a root's inputs come from the folder whose own bundle it is, else the first by order", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"kb/okfit.toml": '[bundle]\npath = "docs"\nprofile = "none"\n\n[lint]\nmissing_index = "error"\n',
					"kb/docs/okfit.toml": OWN,
					"kb/docs/index.md": "# Kb\n",
					"a/okfit.toml": '[bundles.in-a]\npath = "../kb/docs"\n',
					"b/okfit.toml": '[bundles.in-b]\npath = "../kb/docs"\n',
				});
				const kb = join(dir, "kb");
				const root = join(kb, "docs");
				const [a, b] = [join(dir, "a"), join(dir, "b")];
				const engine = yield* build();
				const name = Effect.map(engine.bundles(), (listed) => {
					assert.lengthOf(listed, 1);
					return Option.getOrThrow(listed[0]?.entry ?? Option.none()).name;
				});
				// The order is the caller's, not that of the events.
				yield* send(engine, [added({ ...folderAt(b), order: 1 })]);
				assert.strictEqual(yield* name, "in-b");
				yield* send(engine, [added({ ...folderAt(a), order: 0 })]);
				assert.strictEqual(yield* name, "in-a");
				const mounted = yield* engine.configRevision(root);

				yield* send(engine, [added({ ...folderAt(kb), order: 2 })]);
				assert.strictEqual(yield* name, "docs");
				const own = yield* engine.configRevision(root);
				assert.isAbove(own, mounted);

				// A folder that is not the one it takes them from changes nothing.
				yield* send(engine, [{ _tag: "FolderRemoved", folder: a }]);
				assert.strictEqual(yield* name, "docs");
				assert.strictEqual(yield* engine.configRevision(root), own);
				yield* send(engine, [{ _tag: "FolderRemoved", folder: kb }]);
				assert.strictEqual(yield* name, "in-b");
				assert.isAbove(yield* engine.configRevision(root), own);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	for (const [mount, own] of [
		[0, 1],
		[1, 0],
	] as const) {
		it.effect(
			`a root's inputs come from the folder that holds its profile's code, before the one whose own bundle it is (orders ${mount}, ${own})`,
			() =>
				withDir("okfit-folders-", (dir) =>
					Effect.gen(function* () {
						const key = uniqueKey();
						const consumer = (allow: boolean) =>
							`[profiles]\nallow_code = ${allow}\n\n[bundles.mounted]\npath = "kb/docs"\n`;
						yield* writeTree(dir, {
							"kb/okfit.toml":
								'[profiles]\nallow_code = true\n\n[bundle]\npath = "docs"\n\n[bundle.profile]\npath = "docs/prof"\n',
							"kb/docs/okfit.toml": '[bundle.profile]\npath = "prof"\n',
							"kb/docs/index.md": "# Kb\n",
							"kb/docs/prof/okfit-profile.toml": manifestText(),
							"kb/docs/prof/checks.js": moduleText(key),
							"kb/docs/prof/package.json": '{ "type": "module" }\n',
							"okfit.toml": consumer(false),
						});
						const [a, kb] = [dir, join(dir, "kb")];
						const engine = yield* build();
						const view = Effect.map(engine.bundles(), (listed) => {
							assert.lengthOf(listed, 1);
							const entry = Option.getOrThrow(listed[0]?.entry ?? Option.none());
							return [
								entry.name,
								entry.held?.reason,
								Option.getOrUndefined(Option.map(entry.profile, (loaded) => loaded.code)),
							];
						});
						yield* send(engine, [added({ ...folderAt(kb), order: own })]);
						assert.deepStrictEqual(yield* view, ["docs", undefined, "ran"], "control: the own folder runs it");
						yield* send(engine, [added({ ...folderAt(a), order: mount })]);
						assert.deepStrictEqual(yield* view, ["mounted", "config-false", "disallowed"]);

						// Once no folder holds it, the one whose own bundle it is decides again.
						const revision = yield* engine.configRevision(join(kb, "docs"));
						yield* overwrite(a, "okfit.toml", consumer(true));
						yield* send(engine, [changed(join(a, "okfit.toml"))]);
						assert.deepStrictEqual(yield* view, ["docs", undefined, "ran"]);
						assert.isAbove(yield* engine.configRevision(join(kb, "docs")), revision);
					}),
				).pipe(Effect.provide(foldersPlatform)),
		);
	}

	it.effect("removing a folder clears what only it reached", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"aa/okfit.toml": OWN,
					"aa/index.md": "# Aa\n",
					"kb/okfit.toml": OWN,
					"kb/index.md": "# Kb\n",
					"a/okfit.toml": '[bundles.aa]\npath = "../aa"\n[bundles.kb]\npath = "../kb"\n',
					"b/okfit.toml": '[bundles.kb]\npath = "../kb"\n',
				});
				const engine = yield* build();
				const a = join(dir, "a");
				const b = join(dir, "b");
				const aa = join(dir, "aa");
				const kb = join(dir, "kb");
				yield* send(engine, [added(folderAt(a)), added(folderAt(b))]);
				const validated = yield* send(engine, [], { validate: [aa, kb] });
				assert.deepStrictEqual([...validated.bundles.keys()].sort(), [aa, kb]);
				assert.isTrue(Option.isSome(yield* engine.result(aa)));

				yield* send(engine, [{ _tag: "FolderRemoved", folder: a }]);
				assert.isTrue(Option.isNone(yield* engine.folder(a)));
				assert.isTrue(Option.isNone(yield* engine.result(aa)));
				assert.strictEqual((yield* engine.bundleDiagnostics(aa)).size, 0);
				const listed = yield* engine.bundles();
				assert.deepStrictEqual(
					listed.map((bundle) => [bundle.root, bundle.folders]),
					[[kb, [b]]],
				);
				// The root b still reaches keeps its inputs and its result.
				assert.isTrue(Option.isSome(yield* engine.result(kb)));
				assert.isTrue(listed[0]?.loaded);
				// What only the removed folder read is no longer on record.
				assert.isUndefined(yield* sourceAt(engine, join(a, "okfit.toml")));
				assert.isDefined(yield* sourceAt(engine, join(b, "okfit.toml")));
				// A root with no inputs is not validated.
				assert.strictEqual((yield* send(engine, [], { validate: [aa] })).bundles.size, 0);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a folder change on an engine built by make dies", () =>
		Effect.gen(function* () {
			const engine = yield* makeEngine({ disabledChecks: NO_GIT_CHECKS });
			for (const change of [
				added(folderAt("/repo")),
				{ _tag: "FolderRemoved", folder: "/repo" } as const,
				changed("/repo/okfit.toml"),
				removed("/repo/okfit.toml"),
			]) {
				const exit = yield* Effect.exit(engine.dispatch(eventOf([change], { validate: "none" })));
				assert.isTrue(exit._tag === "Failure" && exit.cause.reasons.some((reason) => reason._tag === "Die"));
			}
			// Positive control: the same engine takes a change it does handle.
			const fine = yield* engine.dispatch(eventOf([pinned(inputsAt())], { validate: "none" }));
			assert.strictEqual(fine.folders.size, 0);
			assert.deepStrictEqual(
				(yield* engine.sources()).map((source) => source.kind),
				["documents"],
			);
		}).pipe(Effect.provide(enginePlatform({}))),
	);
});

describe("the engine's folder services", () => {
	it("EngineFolderServices is exactly the engine's services, the profile resolver and the two directories a folder's config discovery reads", () => {
		type Services = FileSystem.FileSystem | Path.Path | Git | GitHistory | Digest.Digest | ProfileResolver;
		// Compile-time only: this body asserts nothing at run time, so a green vitest run proves nothing here. `pnpm typecheck`
		// runs it (it covers `__test__`): the union written by hand in `Engine.ts` drifting from this one fails there.
		assertSame<EngineFolderServices, Services | AppDirs | Xdg>();
		// Control: the same check says no for a union that leaves a directory out.
		assertNotSame<EngineFolderServices, Services | AppDirs>();
		assertNotSame<EngineFolderServices, Services>();
	});
});

describe("the engine's folders beside pins and validation", () => {
	it.effect("a root that is pinned and reached by a folder stays owned by its pin", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				const kit = join(dir, "bundles/shared/kit");
				const mine = inputsAt(kit, { projectRoot: dir, config: OkfitConfig.DEFAULTS });
				yield* send(engine, [{ _tag: "BundlePinned", inputs: mine }], { validate: [kit] });
				assert.strictEqual(yield* engine.configRevision(kit), 1);

				yield* send(engine, [added(folderAt(dir))]);
				// Listed once, with the folder that reaches it and whether it has a result; the pin's inputs are untouched.
				const listed = (yield* engine.bundles()).filter((bundle) => bundle.root === kit);
				assert.strictEqual(listed.length, 1);
				assert.deepStrictEqual(listed[0]?.folders, [dir]);
				assert.isTrue(listed[0]?.loaded);
				assert.isTrue(Option.isSome(listed[0]?.entry ?? Option.none()));
				assert.strictEqual(yield* engine.configRevision(kit), 1);

				// The folder's removal does not clear what the pin owns.
				yield* send(engine, [{ _tag: "FolderRemoved", folder: dir }]);
				assert.isTrue(Option.isSome(yield* engine.result(kit)));
				assert.strictEqual(yield* engine.configRevision(kit), 1);
				assert.deepStrictEqual(
					(yield* engine.bundles()).map((bundle) => [bundle.root, bundle.folders]),
					[[kit, []]],
				);
				const [pinnedOnly] = yield* engine.bundles();
				assert.isDefined(pinnedOnly);
				assert.isTrue(Option.isNone(pinnedOnly?.entry ?? Option.none()));

				// When the pin ends while a folder reaches the root, the folder's inputs take over.
				yield* send(engine, [added(folderAt(dir))]);
				yield* send(engine, [{ _tag: "BundleUnpinned", root: kit }]);
				assert.isTrue(Option.isNone(yield* engine.result(kit)));
				const taken = yield* send(engine, [], { validate: [kit] });
				assert.strictEqual(taken.bundles.get(kit)?._tag, "Validated");
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a config change validates the bundles that have a result, and only when a folder was resolved", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				const kit = join(dir, "bundles/shared/kit");
				yield* send(engine, [added(folderAt(dir))]);
				yield* send(engine, [], { validate: [kit] });
				assert.isTrue(Option.isSome(yield* engine.result(kit)));

				yield* writeTree(dir, { "okfit.toml": PROJECT.replace('"error"', '"warn"') });
				const edited = yield* engine.dispatch(eventOf([changed(join(dir, "okfit.toml"))], { tier: "edit" }));
				// `patterns` has no result, so it is left alone.
				assert.deepStrictEqual([...edited.bundles.keys()], [kit]);
				assert.strictEqual(edited.bundles.get(kit)?._tag, "Validated");

				const same = yield* engine.dispatch(eventOf([changed(join(dir, "okfit.toml"))], { tier: "edit" }));
				assert.strictEqual(same.folders.size, 0);
				assert.strictEqual(same.bundles.size, 0);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("the default profile does not change the severity a mounted bundle's rejection is served at", () =>
		Effect.gen(function* () {
			// `rejectionDiagnostics` reads the severity from `OkfitConfig.DEFAULTS`; the set resolver reads it from
			// `mergeWithProfile({ extensions: {} })`. They agree for every config key the default profile could move.
			const resolver = yield* mergeWithProfile({ extensions: {} }).pipe(
				Effect.provide(testProfiles),
				Effect.provide(PlainPlatform),
			);
			for (const code of ["bundle-config-invalid", "config-misplaced-key"] as const) {
				assert.strictEqual(
					OkfitConfig.severityFor(resolver.config, code),
					OkfitConfig.severityFor(OkfitConfig.DEFAULTS, code),
				);
			}
			// Positive control: the profile does move a key, so the comparison could have failed.
			assert.notStrictEqual(resolver.config.lint?.status_missing, OkfitConfig.DEFAULTS.lint?.status_missing);
		}),
	);
});

const KIT = "bundles/shared/kit/okfit.toml";

describe("the engine's folders publish what they decided in one commit", () => {
	it.effect("a config event for an unchanged mounted bundle file changes nothing", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				const kitRoot = join(dir, "bundles/shared/kit");
				const kitFile = join(dir, KIT);
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				yield* send(engine, [], { validate: [kitRoot] });
				assert.isTrue(Option.isSome(yield* engine.result(kitRoot)));
				const before = Option.getOrThrow(yield* engine.folder(dir));
				const sources = yield* engine.sources();
				const revision = yield* engine.configRevision(kitRoot);

				// The file's text has not moved, so the resolution comes to what is in force: nothing is published and nothing
				// is validated.
				const same = yield* send(engine, [changed(kitFile)], { validate: "touched" });
				assert.strictEqual(same.folders.size, 0);
				assert.deepStrictEqual([...same.recomputed], []);
				assert.strictEqual(same.bundles.size, 0);
				assert.strictEqual(Option.getOrThrow(yield* engine.folder(dir)), before);
				assert.strictEqual(yield* engine.configRevision(kitRoot), revision);
				assert.deepStrictEqual(yield* engine.sources(), sources);

				// Positive control: a real change to that file replaces the state and validates the bundle.
				yield* writeTree(dir, { [KIT]: '[bundle]\npath = "."\nprofile = "none"\n\n[lint]\nbroken_links = "off"\n' });
				const real = yield* send(engine, [changed(kitFile)], { validate: "touched" });
				assert.strictEqual(real.folders.size, 1);
				assert.notStrictEqual(Option.getOrThrow(yield* engine.folder(dir)), before);
				assert.deepStrictEqual([...real.bundles.keys()], [kitRoot]);
				assert.isAbove(yield* engine.configRevision(kitRoot), revision);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("two resolutions of a bundle with the default profile are the same state", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				// The bundle's own config names no profile, so its entry holds the default profile and the folder's config holds
				// the one the resolver builds for it: the values structural equality has to see through.
				const own = join(dir, "okf/okfit.toml");
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.okf]\npath = "okf"\n',
					"okf/okfit.toml": '[bundle]\npath = "."\n',
					"okf/index.md": "# Okf\n",
				});
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const before = resolvedOf(yield* engine.folder(dir));
				assert.strictEqual(before.set.bundles[0]?.profileName, "software-project");
				assert.isTrue(Option.isSome(before.set.bundles[0]?.profile ?? Option.none()));

				const same = yield* send(engine, [changed(own)]);
				assert.strictEqual(same.folders.size, 0);
				assert.strictEqual(resolvedOf(yield* engine.folder(dir)), before);

				// Positive control: a change that only a nested value of the entry shows is a new state.
				yield* writeTree(dir, { "okf/okfit.toml": '[bundle]\npath = "."\n\n[lint]\nbroken_links = "off"\n' });
				const real = yield* send(engine, [changed(own)]);
				assert.strictEqual(real.folders.size, 1);
				assert.notStrictEqual(resolvedOf(yield* engine.folder(dir)), before);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.live("a query during a resolution answers from the last commit", () => {
		const { gate, arm } = armableGate();
		return withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				const kitFile = join(dir, KIT);
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const before = Option.getOrThrow(yield* engine.folder(dir));
				assert.strictEqual((yield* sourceAt(engine, kitFile))?.revision, 1);

				// The resolution reads the kit file, takes its new text, then waits at the next bundle file's read.
				yield* writeTree(dir, { [KIT]: '[bundle]\npath = "."\nprofile = "none"\n\n[lint]\nbroken_links = "off"\n' });
				arm(join(dir, "bundles/shared/patterns/okfit.toml"));
				const fiber = yield* Effect.forkChild(send(engine, [changed(kitFile)]));
				yield* Deferred.await(gate.arrived);

				const during = yield* engine.sources();
				assert.strictEqual(during.find((source) => source.path === kitFile)?.revision, 1);
				assert.isTrue(during.every((source) => Option.isNone(source.rejection)));
				assert.strictEqual(Option.getOrThrow(yield* engine.folder(dir)), before);

				yield* Deferred.succeed(gate.release, undefined);
				const outcome = yield* Fiber.join(fiber);
				assert.include(outcome.accepted, kitFile);
				assert.strictEqual((yield* sourceAt(engine, kitFile))?.revision, 2);
				assert.strictEqual(outcome.folders.size, 1);
			}),
		).pipe(Effect.provide(gatedFolders(gate)));
	});

	it.effect("the files a failed attempt read are not on record once the set in force is known", () => {
		const calls: Array<string> = [];
		return withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				const project = join(dir, "okfit.toml");
				const extra = join(dir, "bundles/extra/okfit.toml");
				yield* writeTree(dir, {
					...COLLIDING_TREE,
					"bundles/extra/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
					"okfit.toml": '[bundle]\npath = "okf"\nname = "dup"\n',
				});
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				assert.isUndefined(yield* sourceAt(engine, extra));

				// The project now names a checkout and a second `dup`: the first attempt reads the checkout's config, the set
				// cannot exist, and the retry on the last good project file does not reach the checkout.
				yield* writeTree(dir, {
					"okfit.toml": `${COLLIDING}\n[checkouts.extra]\nrepo = "o/extra"\npath = "bundles/extra"\n`,
				});
				calls.length = 0;
				const outcome = yield* send(engine, [changed(project)]);
				assert.deepStrictEqual(outcome.rejected, [project]);
				// Positive control: the failed attempt did read the file.
				assert.isAbove(touching(calls, extra).length, 0);
				assert.isUndefined(yield* sourceAt(engine, extra));
				assert.notInclude(outcome.accepted, extra);
				assert.deepStrictEqual(names(resolvedOf(yield* engine.folder(dir)).set), ["dup"]);
				assert.isTrue(
					(yield* engine.sources()).every((source) => source.kind === "documents" || !source.path.includes("extra")),
				);
			}),
		).pipe(Effect.provide(recordingFolders(calls)));
	});
});

describe("the engine's folders when a resolution fails or the files disagree", () => {
	it.effect(
		"a read failure leaves a resolved folder as it was, and fails a folder with nothing to fall back to",
		() => {
			const blocked = new Set<string>();
			return withDir("okfit-folders-", (dir) =>
				Effect.gen(function* () {
					const project = join(dir, "okfit.toml");
					const engine = yield* build();
					yield* writeTree(dir, PROJECT_TREE);
					yield* send(engine, [added(folderAt(dir))]);
					const before = Option.getOrThrow(yield* engine.folder(dir));

					yield* writeTree(dir, { "okfit.toml": PROJECT.replace('"error"', '"off"') });
					blocked.add(project);
					const outcome = yield* send(engine, [changed(project)]);
					assert.strictEqual(outcome.folders.size, 0);
					assert.deepStrictEqual(outcome.rejected, []);
					assert.strictEqual(Option.getOrThrow(yield* engine.folder(dir)), before);
					assert.strictEqual(resolvedOf(yield* engine.folder(dir)).resolved.config.lint?.broken_links, "error");

					// Positive control: with the file readable again the same event takes the edit.
					blocked.delete(project);
					const healed = yield* send(engine, [changed(project)]);
					assert.strictEqual(healed.folders.size, 1);
					assert.strictEqual(resolvedOf(yield* engine.folder(dir)).resolved.config.lint?.broken_links, "off");

					// With no resolution to keep, the same failure is the folder's state.
					blocked.add(project);
					const fresh = yield* build();
					const first = yield* send(fresh, [added(folderAt(dir))]);
					assert.strictEqual(first.folders.get(dir)?._tag, "Failed");
					const failed = failedOf(yield* fresh.folder(dir));
					// The kit's config discovery wraps the failed read.
					assert.strictEqual(failed.error._tag, "ConfigFileReadError");
					// The cause is the read's own `PlatformError`: the refusal is kept, not flattened to a message.
					const cause = Reflect.get(failed.error, "cause");
					assert.strictEqual(Reflect.get(Object(cause), "_tag"), "PlatformError");
					assert.strictEqual(Reflect.get(Object(Reflect.get(Object(cause), "reason")), "_tag"), "PermissionDenied");
				}),
			).pipe(Effect.provide(unreadableFolders(blocked)));
		},
	);

	it.effect("an explicit config path that goes missing keeps a resolved folder, and fails one at first sight", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "custom.toml");
				const folder = folderAt(dir, { explicitConfigPath: Option.some(file) });
				const engine = yield* build();

				// First sight, with no file: the folder fails with the discovery error.
				const first = yield* send(engine, [added(folder)]);
				assert.strictEqual(first.folders.get(dir)?._tag, "Failed");
				assert.strictEqual(failedOf(yield* engine.folder(dir)).error._tag, "ConfigPathNotFoundError");

				yield* writeTree(dir, { "custom.toml": '[lint]\nbroken_links = "off"\n' });
				yield* send(engine, [changed(file)]);
				const before = Option.getOrThrow(yield* engine.folder(dir));
				assert.strictEqual(resolvedOf(before).resolved.config.lint?.broken_links, "off");

				// Once resolved, the path going missing is not a rejection and not a new state.
				yield* gone(dir, "custom.toml");
				const outcome = yield* send(engine, [removed(file)]);
				assert.strictEqual(outcome.folders.size, 0);
				assert.deepStrictEqual(outcome.rejected, []);
				assert.strictEqual(Option.getOrThrow(yield* engine.folder(dir)), before);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a new local file that makes a changed project file collide rejects both and keeps the last good set", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				const project = join(dir, "okfit.toml");
				const local = join(dir, "okfit.local.toml");
				yield* writeTree(dir, { ...COLLIDING_TREE, "okfit.toml": '[bundle]\npath = "okf"\nname = "dup"\n' });
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);

				// Both texts are new, and the local file has no last good value to fall back to.
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\nname = "dup"\n\n[lint]\nbroken_links = "off"\n',
					"okfit.local.toml": '[bundles.dup]\npath = "other"\n',
				});
				const outcome = yield* send(engine, [changed(project), changed(local)]);
				assert.sameMembers([...outcome.rejected], [project, local]);
				const state = resolvedOf(yield* engine.folder(dir));
				assert.deepStrictEqual(names(state.set), ["dup"]);
				assert.notStrictEqual(state.resolved.config.lint?.broken_links, "off");
				assert.isTrue(Option.isNone(state.resolved.localConfig));
				const projectSource = yield* sourceAt(engine, project);
				assert.strictEqual(projectSource?.revision, 1);
				assert.isTrue(Option.isSome(projectSource?.rejection ?? Option.none()));
				const localSource = yield* sourceAt(engine, local);
				assert.strictEqual(localSource?.revision, 0);
				assert.isTrue(Option.isSome(localSource?.rejection ?? Option.none()));
				// Both rejections are diagnostics: the project file has a last good value, and the local file, which never had
				// one, is in a folder that is resolved.
				assert.strictEqual((yield* engine.diagnosticsFor(project)).length, 1);
				assert.strictEqual((yield* engine.diagnosticsFor(local)).length, 1);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a project file that is new beside a local file with a last good value rejects only the project file", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				const project = join(dir, "okfit.toml");
				const local = join(dir, "okfit.local.toml");
				yield* writeTree(dir, {
					...COLLIDING_TREE,
					"okfit.toml": '[bundle]\npath = "okf"\nname = "dup"\n',
					"okfit.local.toml": '[bundles.other]\npath = "other"\n',
				});
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				assert.deepStrictEqual(names(resolvedOf(yield* engine.folder(dir)).set), ["dup", "other"]);

				// An editor that saves by deleting and recreating the file: the project file has no record when it is read
				// again, and its new text names the bundle the unchanged local file already holds.
				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "okf"\nname = "other"\n' });
				const outcome = yield* send(engine, [removed(project), changed(project)]);
				assert.deepStrictEqual(outcome.rejected, [project]);
				const state = resolvedOf(yield* engine.folder(dir));
				assert.deepStrictEqual(names(state.set), ["dup", "other"]);
				assert.isTrue(Option.isSome(state.resolved.localConfig));
				const localSource = yield* sourceAt(engine, local);
				assert.strictEqual(localSource?.revision, 1);
				assert.isTrue(Option.isNone(localSource?.rejection ?? Option.none()));
				assert.isTrue(Option.isSome((yield* sourceAt(engine, project))?.rejection ?? Option.none()));
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a folder that stays failed does not make the bundles of the other folders validate again", () =>
		withDir("okfit-folders-", (dir) =>
			Effect.gen(function* () {
				const good = join(dir, "good");
				const bad = join(dir, "bad");
				yield* writeTree(dir, {
					...Object.fromEntries(Object.entries(PROJECT_TREE).map(([file, text]) => [`good/${file}`, text])),
					"bad/okfit.toml": BROKEN,
				});
				const engine = yield* build();
				yield* send(engine, [added(folderAt(good)), added(folderAt(bad))]);
				const failed = failedOf(yield* engine.folder(bad));
				const roots = (yield* engine.bundles()).map((bundle) => bundle.root);
				assert.strictEqual(roots.length, 2);
				yield* send(engine, [], { validate: roots, tier: "full" });

				// A config event for a path no folder holds resolves every folder again; the broken one fails the same way.
				const outcome = yield* send(engine, [changed(join(dir, "elsewhere/okfit.toml"))], { validate: "touched" });
				assert.strictEqual(outcome.folders.size, 0);
				assert.strictEqual(outcome.bundles.size, 0);
				assert.strictEqual(failedOf(yield* engine.folder(bad)), failed);

				// Positive control: a different failure is a new state, and the bundles that have run validate again.
				yield* writeTree(dir, { "bad/okfit.toml": '[lint]\nbroken_links = "loud"\n' });
				const moved = yield* send(engine, [changed(join(bad, "okfit.toml"))], { validate: "touched" });
				assert.strictEqual(moved.folders.size, 1);
				assert.notStrictEqual(failedOf(yield* engine.folder(bad)), failed);
				assert.strictEqual(moved.bundles.size, 2);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);
});

describe("the engine forgets what no folder reaches", () => {
	it.effect(
		"adding and removing a folder fifty times leaves the snapshot's node count where it was after the first removal",
		() =>
			withDir("okfit-forget-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, PROJECT_TREE);
					const engine = yield* build();
					const nodeCount = Effect.map(engine.snapshot(), (graph) => Graph.nodeCount(graph));
					const empty = yield* nodeCount;
					// The runner's tables keyed by a node's id hold nothing for a folder that is gone either.
					const held = Effect.map(engine.runnerStats(), (stats) => stats.held);
					const emptyHeld = yield* held;

					const cycle = Effect.gen(function* () {
						yield* send(engine, [added(folderAt(dir))]);
						const roots = (yield* engine.bundles()).map((bundle) => bundle.root);
						yield* send(engine, [], { validate: roots, tier: "full" });
						const whileHeld = yield* nodeCount;
						const tablesWhileHeld = yield* held;
						yield* send(engine, [{ _tag: "FolderRemoved", folder: dir }]);
						yield* Effect.promise(macrotask);
						return { whileHeld, tablesWhileHeld, afterRemoval: yield* nodeCount, tablesAfterRemoval: yield* held };
					});
					const first = yield* cycle;
					// Non-vacuity: the folder's bundles and config files really are in the graph while it is added, and the
					// runner's tables really hold entries for it.
					assert.isAbove(first.whileHeld, empty + 10);
					for (const [name, size] of Object.entries(first.tablesWhileHeld)) assert.isAbove(size, 0, name);
					for (let round = 1; round < 50; round++) {
						const next = yield* cycle;
						assert.strictEqual(next.afterRemoval, first.afterRemoval, `round ${round + 1}`);
						assert.deepStrictEqual(next.tablesAfterRemoval, first.tablesAfterRemoval, `round ${round + 1}`);
					}
					// Nothing is left behind by the folder at all: the graph is as an engine that never had one.
					assert.strictEqual(first.afterRemoval, empty);
					assert.deepStrictEqual(first.tablesAfterRemoval, emptyHeld);
				}),
			).pipe(Effect.provide(foldersPlatform)),
		30_000,
	);

	it.effect(
		"folders that come and go under different paths leave nothing behind, however many there are",
		() =>
			withDir("okfit-forget-", (dir) =>
				Effect.gen(function* () {
					const engine = yield* build();
					const nodeCount = Effect.map(engine.snapshot(), (graph) => Graph.nodeCount(graph));
					const empty = yield* nodeCount;
					const counts: Array<number> = [];
					for (let round = 0; round < 20; round++) {
						const folder = join(dir, `project-${round}`);
						yield* writeTree(folder, PROJECT_TREE);
						yield* send(engine, [added(folderAt(folder))]);
						const roots = (yield* engine.bundles()).map((bundle) => bundle.root);
						yield* send(engine, [], { validate: roots, tier: "full" });
						yield* send(engine, [{ _tag: "FolderRemoved", folder }]);
						yield* Effect.promise(macrotask);
						counts.push(yield* nodeCount);
					}
					assert.deepStrictEqual(
						counts,
						Array.from({ length: 20 }, () => empty),
					);
				}),
			).pipe(Effect.provide(foldersPlatform)),
		30_000,
	);

	it.effect("a config file that leaves the record loses its config and rejection sources", () =>
		withDir("okfit-forget-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				const local = join(dir, "okfit.local.toml");
				const project = join(dir, "okfit.toml");
				const held = (file: string) => [`config:${file}`, `rejection:${file}`, `rejectionDiagnostics[${file}]`];
				yield* send(engine, [added(folderAt(dir))]);

				// The local file is rejected for its own text, and its rejection is read, so a member of the diagnostics family exists.
				yield* writeTree(dir, { "okfit.local.toml": TYPO });
				yield* send(engine, [changed(local)]);
				assert.strictEqual((yield* engine.diagnosticsFor(local)).length, 1);
				assert.isDefined(yield* sourceAt(engine, local));
				const before = yield* heldNodes(engine);
				for (const node of held(local)) assert.include(before, node);
				for (const node of [`config:${project}`, `rejection:${project}`]) assert.include(before, node);

				// The file goes: it leaves the record, and what the graph held for it goes with it.
				yield* gone(dir, "okfit.local.toml");
				yield* send(engine, [removed(local)]);
				assert.isUndefined(yield* sourceAt(engine, local));
				yield* Effect.promise(macrotask);
				const after = yield* heldNodes(engine);
				for (const node of held(local)) assert.notInclude(after, node);
				// The project file is still on record, with what it had.
				for (const node of [`config:${project}`, `rejection:${project}`]) assert.include(after, node);
				// A query about the file that is gone reads nothing it released.
				assert.deepStrictEqual(yield* engine.diagnosticsFor(local), []);

				// The file comes back: it is a new source at its first revision.
				yield* writeTree(dir, { "okfit.local.toml": LOCAL });
				yield* send(engine, [changed(local)]);
				assert.strictEqual((yield* sourceAt(engine, local))?.revision, 1);
				assert.include(yield* heldNodes(engine), `config:${local}`);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);
});
