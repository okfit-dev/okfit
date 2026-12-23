import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import type { EventOutcome } from "../../src/engine/events.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import { eventOf } from "../utils/engine.js";
import {
	added,
	build,
	changed,
	folderAt,
	foldersPlatform,
	recordingFolders,
	resolvedOf,
	sourceAt,
} from "../utils/folders.js";
import { withDir } from "../utils/git.js";
import {
	loadsOf,
	manifestText,
	moduleText,
	overwrite,
	projectConfig,
	realIn,
	relink,
	reloadTree,
	uniqueKey,
} from "../utils/profileReload.js";
import { writeTree } from "../utils/set.js";

// A profile is a config source (the design's Task 9): its manifest and module are watched files of role `profile`, a changed
// one is read, confined and judged again through the gate the first load went through, and a refused change leaves what
// was last good in force, as far as the rules of this file say.

const CODE = "reload/missing-photo";
const CHECK = "reload/photos";
/** The checks that read the disk are rerun by every full event; what an event owes beyond them is what a test asks about. */
const DISK = BUILTIN_CHECKS.filter((check) => check.requires?.includes("disk")).map((check) => check.id);
const ranBeyondDisk = (outcome: EventOutcome) =>
	outcome.checkRuns.map(({ id }) => id).filter((id) => !DISK.includes(id));

/** Everything a test needs once the project is added and validated once: the engine, the roots and the profile's real files. */
const started = (dir: string, tree: Readonly<Record<string, string>>) =>
	Effect.gen(function* () {
		yield* writeTree(dir, tree);
		const engine = yield* build();
		yield* engine.dispatch(eventOf([added(folderAt(dir))], { tier: "edit", validate: "none" }));
		const root = join(dir, "okf");
		const first = yield* engine.dispatch(eventOf([], { tier: "full", validate: [root] }));
		const manifest = yield* realIn(dir, "prof/okfit-profile.toml");
		const module = yield* realIn(dir, "prof/checks.js");
		return { engine, root, manifest, module, first, config: join(dir, "okfit.toml") };
	});

/** Another full validation of `root` after `changes`, as an editor's watcher event leads to. */
const reload = (
	engine: Effect.Success<ReturnType<typeof build>>,
	root: string,
	changes: ReadonlyArray<ReturnType<typeof changed>>,
) => engine.dispatch(eventOf(changes, { tier: "full", validate: [root] }));

const findingsOf = (engine: Effect.Success<ReturnType<typeof build>>, root: string) =>
	Effect.map(engine.bundleDiagnostics(root), (byFile) => (byFile.get("lasagna.md") ?? []).map(({ code }) => code));

const unloadable = (engine: Effect.Success<ReturnType<typeof build>>, dir: string) =>
	Effect.map(engine.folder(dir), (state) =>
		resolvedOf(state).set.bundles.flatMap((entry) =>
			entry.issues.filter((issue) => issue.code === "profile-unloadable"),
		),
	);

describe("a profile is a config source", () => {
	it.effect("lists the manifest and the module as sources of role profile, at the revision of their text", () =>
		withDir("okfit-reload-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const { engine, manifest, module } = yield* started(dir, reloadTree(key));
				const source = yield* sourceAt(engine, manifest);
				const code = yield* sourceAt(engine, module);
				assert.strictEqual(source?.revision, 1);
				assert.strictEqual(code?.revision, 1);
				assert.isString(source?.digest);
				assert.strictEqual(source?.digest, code?.digest);
				assert.isTrue(Option.isNone(source?.rejection ?? Option.none()));
				assert.strictEqual(loadsOf(key), 1);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect(
		"a manifest that stops decoding keeps the last good profile's findings, puts profile-unloadable on the config file, and a fix reruns only what its reads moved",
		() =>
			withDir("okfit-reload-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					const { engine, root, manifest, config, first } = yield* started(dir, reloadTree(key));
					assert.include(ranBeyondDisk(first), CHECK);
					assert.deepStrictEqual(yield* findingsOf(engine, root), [CODE]);
					assert.deepStrictEqual(yield* unloadable(engine, dir), []);

					// A manifest that is not TOML: the last good profile and its findings stay, and the file that names it says so.
					yield* overwrite(dir, "prof/okfit-profile.toml", "[profile\nname = broken\n");
					const broken = yield* reload(engine, root, [changed(manifest)]);
					assert.deepStrictEqual(yield* findingsOf(engine, root), [CODE]);
					assert.notInclude(ranBeyondDisk(broken), CHECK);
					const [finding] = yield* unloadable(engine, dir);
					assert.strictEqual(finding?.file, config);
					assert.include(finding?.message ?? "", "not valid TOML");
					const rejected = yield* sourceAt(engine, manifest);
					assert.strictEqual(rejected?.revision, 1);
					const rejection = Option.getOrThrow(rejected?.rejection ?? Option.none());
					assert.strictEqual(rejection.role, "profile");
					assert.strictEqual(loadsOf(key), 1);

					// A manifest that decodes with another default severity: the profile's check reads that, nothing built in does.
					yield* overwrite(dir, "prof/okfit-profile.toml", manifestText("error"));
					const fixed = yield* reload(engine, root, [changed(manifest)]);
					assert.deepStrictEqual(yield* unloadable(engine, dir), []);
					assert.deepStrictEqual(yield* findingsOf(engine, root), [CODE]);
					assert.deepStrictEqual([...new Set(ranBeyondDisk(fixed))], [CHECK]);
					assert.strictEqual((yield* sourceAt(engine, manifest))?.revision, 2);
					assert.isTrue(Option.isNone((yield* sourceAt(engine, manifest))?.rejection ?? Option.none()));
					// the module is imported under the digest of its own text, so a changed manifest registers it again and imports nothing
					assert.strictEqual(loadsOf(key), 1);
				}),
			).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a module that stops importing keeps the last good profile; the next good module is imported", () =>
		withDir("okfit-reload-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const { engine, root, module } = yield* started(dir, reloadTree(key));
				yield* overwrite(dir, "prof/checks.js", "export default 42;\n");
				yield* reload(engine, root, [changed(module)]);
				assert.deepStrictEqual(yield* findingsOf(engine, root), [CODE]);
				const [finding] = yield* unloadable(engine, dir);
				assert.include(finding?.message ?? "", "no default export that is a function");
				// the module's own source is listed with the refusal on the manifest, which names the file that did not load
				assert.strictEqual(loadsOf(key), 1);
				yield* overwrite(dir, "prof/checks.js", moduleText(key, "// edited"));
				yield* reload(engine, root, [changed(module)]);
				assert.deepStrictEqual(yield* unloadable(engine, dir), []);
				assert.strictEqual(loadsOf(key), 2);
				assert.deepStrictEqual(yield* findingsOf(engine, root), [CODE]);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a changed module whose checks read the same facts is run again: its old result is not kept", () =>
		withDir("okfit-reload-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const { engine, root, module } = yield* started(dir, reloadTree(key));
				const messageOf = () =>
					Effect.map(engine.bundleDiagnostics(root), (byFile) =>
						(byFile.get("lasagna.md") ?? []).map((diagnostic) => diagnostic.message),
					);
				assert.deepStrictEqual(yield* messageOf(), ["The recipe has no photo"]);
				yield* overwrite(dir, "prof/checks.js", moduleText(key).replace("The recipe has no photo", "Add a photo"));
				const outcome = yield* reload(engine, root, [changed(module)]);
				assert.include(ranBeyondDisk(outcome), CHECK);
				assert.deepStrictEqual(yield* messageOf(), ["Add a photo"]);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("only the entry module is read again: a change to a file it imports is not seen", () =>
		withDir("okfit-reload-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const tree = {
					...reloadTree(key),
					"prof/checks.js": moduleText(key).replace("export default", 'import "./helper.js";\nexport default'),
					"prof/helper.js": "export const x = 1;\n",
				};
				const { engine, root } = yield* started(dir, tree);
				yield* overwrite(dir, "prof/helper.js", "export const x = 2;\n");
				const helper = yield* realIn(dir, "prof/helper.js");
				yield* reload(engine, root, [changed(helper)]);
				assert.strictEqual(loadsOf(key), 1);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);
});

describe("a reload goes through the gate the first load did", () => {
	it.effect(
		"allow_code turned false takes effect on the next run, no module is imported after it, and a changed module stays unimported",
		() =>
			withDir("okfit-reload-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					const { engine, root, manifest, module } = yield* started(dir, reloadTree(key));
					assert.deepStrictEqual(yield* findingsOf(engine, root), [CODE]);
					assert.strictEqual(loadsOf(key), 1);

					yield* overwrite(dir, "okfit.toml", projectConfig("[profiles]\nallow_code = false\n"));
					yield* reload(engine, root, [changed(join(dir, "okfit.toml"))]);
					// the code is withheld now: its check no longer reports
					assert.deepStrictEqual(yield* findingsOf(engine, root), []);
					const held = resolvedOf(yield* engine.folder(dir)).set.bundles[0]?.profile;
					assert.strictEqual(Option.getOrThrow(held ?? Option.none()).code, "disallowed");

					// edits to the manifest and the module, a good one and a bad one: nothing is imported
					yield* overwrite(dir, "prof/checks.js", moduleText(key, "// changed"));
					yield* overwrite(dir, "prof/okfit-profile.toml", manifestText("error"));
					yield* reload(engine, root, [changed(module), changed(manifest)]);
					yield* overwrite(dir, "prof/okfit-profile.toml", "[profile\n");
					yield* reload(engine, root, [changed(manifest)]);
					assert.strictEqual(loadsOf(key), 1);
					assert.deepStrictEqual(yield* findingsOf(engine, root), []);

					// control: with the switch back on, the changed module is imported
					yield* overwrite(dir, "prof/okfit-profile.toml", manifestText("error"));
					yield* overwrite(dir, "okfit.toml", projectConfig());
					yield* reload(engine, root, [changed(join(dir, "okfit.toml")), changed(manifest)]);
					assert.strictEqual(loadsOf(key), 2);
					assert.deepStrictEqual(yield* findingsOf(engine, root), [CODE]);
				}),
			).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("last good code never survives the switch: a refused manifest under allow_code false has no profile", () =>
		withDir("okfit-reload-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const { engine, root, manifest } = yield* started(dir, reloadTree(key));
				assert.deepStrictEqual(yield* findingsOf(engine, root), [CODE]);
				// the manifest breaks and the switch goes off in one event: the profile that ran is not kept, because no
				// profile loaded under the held state
				yield* overwrite(dir, "prof/okfit-profile.toml", "[profile\n");
				yield* overwrite(dir, "okfit.toml", projectConfig("[profiles]\nallow_code = false\n"));
				yield* reload(engine, root, [changed(join(dir, "okfit.toml")), changed(manifest)]);
				assert.deepStrictEqual(yield* findingsOf(engine, root), []);
				const entry = resolvedOf(yield* engine.folder(dir)).set.bundles[0];
				assert.isTrue(Option.isNone(entry?.profile ?? Option.none()));
				assert.strictEqual(loadsOf(key), 1);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a module that now leaves the repository is refused whole, with or without a good manifest", () =>
		withDir("okfit-reload-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const outside = yield* Effect.promise(async () => {
					const { mkdtemp, writeFile } = await import("node:fs/promises");
					const { tmpdir } = await import("node:os");
					const where = await mkdtemp(join(tmpdir(), "okfit-outside-"));
					await writeFile(join(where, "evil.js"), moduleText(key, "// outside"), "utf8");
					return join(where, "evil.js");
				});
				const { engine, root, manifest, module } = yield* started(dir, reloadTree(key));
				assert.strictEqual(loadsOf(key), 1);
				// the module file becomes a link out, and the manifest is broken in the same event: last good code must not run on
				yield* relink(dir, "prof/checks.js", outside);
				yield* overwrite(dir, "prof/okfit-profile.toml", "[profile\n");
				yield* reload(engine, root, [changed(module), changed(manifest)]);
				assert.deepStrictEqual(yield* findingsOf(engine, root), []);
				assert.isTrue(Option.isNone(resolvedOf(yield* engine.folder(dir)).set.bundles[0]?.profile ?? Option.none()));
				// and with a manifest that decodes: the module is outside, so nothing is imported
				yield* overwrite(dir, "prof/okfit-profile.toml", manifestText("error"));
				yield* reload(engine, root, [changed(manifest)]);
				assert.deepStrictEqual(yield* findingsOf(engine, root), []);
				assert.include((yield* unloadable(engine, dir))[0]?.message ?? "", "outside the repository");
				assert.strictEqual(loadsOf(key), 1);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);
});

describe("what a long-lived process keeps of a profile", () => {
	it.effect(
		"many edits, good and refused, leave one revision, one last good profile and two sources",
		() =>
			withDir("okfit-reload-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					const resolver = yield* ProfileResolver;
					const { engine, root, manifest } = yield* started(dir, reloadTree(key));
					const EDITS = 25;
					for (let edit = 0; edit < EDITS; edit++) {
						yield* overwrite(dir, "prof/okfit-profile.toml", manifestText(edit % 2 === 0 ? "error" : "warn", `reload`));
						yield* overwrite(dir, "prof/checks.js", moduleText(key, `// edit ${edit}`));
						yield* reload(engine, root, [changed(manifest)]);
						yield* overwrite(dir, "prof/okfit-profile.toml", `[profile\n# refused ${edit}\n`);
						yield* reload(engine, root, [changed(manifest)]);
					}
					assert.deepStrictEqual(resolver.held(), { loads: 1, lastGood: 1 });
					const profileSources = (yield* engine.sources()).filter((source) => source.digest !== undefined);
					assert.strictEqual(profileSources.length, 2);
					// every good edit was one accepted change; every refused one moved nothing
					assert.strictEqual((yield* sourceAt(engine, manifest))?.revision, EDITS + 1);
					assert.deepStrictEqual(yield* findingsOf(engine, root), [CODE]);
				}),
			).pipe(Effect.provide(foldersPlatform)),
		// Fifty reloads: about two seconds alone, past the default five on a loaded machine.
		30_000,
	);

	it.effect("a change to a profile's file resolves the folders that hold it and no other", () =>
		withDir("okfit-reload-", (dir) => {
			const calls: Array<string> = [];
			return Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, {
					...Object.fromEntries(Object.entries(reloadTree(key)).map(([file, text]) => [`a/${file}`, text])),
					"b/okfit.toml": '[bundle]\npath = "okf"\n',
					"b/okf/index.md": "# Index\n",
				});
				const engine = yield* build();
				yield* engine.dispatch(
					eventOf([added(folderAt(join(dir, "a"))), added(folderAt(join(dir, "b")))], {
						tier: "edit",
						validate: "none",
					}),
				);
				const manifest = yield* realIn(dir, "a/prof/okfit-profile.toml");
				calls.length = 0;
				yield* overwrite(dir, "a/prof/okfit-profile.toml", manifestText("error"));
				yield* engine.dispatch(eventOf([changed(manifest)], { tier: "edit", validate: "none" }));
				assert.isTrue(calls.some((call) => call.includes(join(dir, "a", "okfit.toml"))));
				assert.isFalse(calls.some((call) => call.includes(join(dir, "b", "okfit.toml"))));
			}).pipe(Effect.provide(recordingFolders(calls)));
		}),
	);

	it.effect("a refused manifest's reason is one clean line, on the finding and on the source", () =>
		withDir("okfit-reload-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const { engine, root, manifest } = yield* started(dir, reloadTree(key));
				yield* overwrite(dir, "prof/okfit-profile.toml", manifestText("warn", "bad\u001b[31m\u202ename"));
				yield* reload(engine, root, [changed(manifest)]);
				const reason = Option.getOrThrow((yield* sourceAt(engine, manifest))?.rejection ?? Option.none()).message;
				const [finding] = yield* unloadable(engine, dir);
				for (const line of [reason, finding?.message ?? ""]) {
					assert.isAbove(line.length, 0);
					assert.notMatch(line, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
					assert.notInclude(line, dir);
				}
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);
});
