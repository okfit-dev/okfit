import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { StyleBook } from "@okfit/core";
import type { BundleEntry, BundleSet } from "@okfit/engine";
import { Effect, Logger, Option } from "effect";
import { readOnlyReason } from "../../src/features/refusals.js";
import type { SessionHandle, SessionRegistryShape } from "../../src/session/registry.js";
import { makeSessionRegistry } from "../../src/session/registry.js";
import { testPlatform } from "../utils/platform.js";
import { makeRegistry, resolved } from "../utils/setRegistry.js";
import { copyMountedSet, entryAt, presentEntry, setOf } from "../utils/sets.js";

const platform = testPlatform();

const okf = presentEntry("okf", "/p/okf");
const infra = presentEntry("infra", "/p/mounts/k/infra", "read");
const api = presentEntry("api", "/p/mounts/n/api");
const broken = presentEntry("broken", "/p/mounts/n/broken", "read-write", "invalid");

describe("SessionRegistry over a bundle set", () => {
	it.effect("serves the own bundle, with its name, ownership and access", () =>
		Effect.gen(function* () {
			const { registry } = yield* makeRegistry(new Map([["/p", resolved(setOf([okf], "okf"))]]));
			yield* registry.setFolders(["/p"]);
			const found = yield* registry.sessionFor("/p/okf/a.md", { resolve: true });
			const handle = Option.getOrThrow(found.handle);
			assert.strictEqual(handle.name, "okf");
			assert.isTrue(handle.own);
			assert.strictEqual(handle.access, "read-write");
			assert.strictEqual(found.choice?._tag, "Chosen");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("serves a set with no own bundle, one session per bundle with that bundle's access", () =>
		Effect.gen(function* () {
			const { registry } = yield* makeRegistry(new Map([["/p", resolved(setOf([infra, api]))]]));
			yield* registry.setFolders(["/p"]);
			const a = Option.getOrThrow((yield* registry.sessionFor("/p/mounts/k/infra/x.md", { resolve: true })).handle);
			const b = Option.getOrThrow((yield* registry.sessionFor("/p/mounts/n/api/x.md", { resolve: true })).handle);
			assert.deepStrictEqual([a.name, a.access, a.own], ["infra", "read", false]);
			assert.deepStrictEqual([b.name, b.access, b.own], ["api", "read-write", false]);
			assert.strictEqual((yield* registry.sessions).length, 2);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("serves a bundle mounted from a checkout that is in no workspace folder", () =>
		Effect.gen(function* () {
			const kit = presentEntry("kit", "/elsewhere/kit/okf", "read");
			const { registry } = yield* makeRegistry(new Map([["/p", resolved(setOf([okf, kit], "okf"))]]));
			yield* registry.setFolders(["/p"]);
			const found = yield* registry.sessionFor("/elsewhere/kit/okf/a.md", { resolve: true });
			const handle = Option.getOrThrow(found.handle);
			assert.deepStrictEqual([handle.name, handle.access, handle.own], ["kit", "read", false]);
			const beside = yield* registry.sessionFor("/elsewhere/kit/README.md", { resolve: true });
			assert.isTrue(Option.isNone(beside.handle));
			assert.strictEqual(beside.choice?._tag, "Outside");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a folder over the file is asked first, and the others only when it has no bundle there", () =>
		Effect.gen(function* () {
			const kit = presentEntry("kit", "/kit/okf", "read");
			const home = presentEntry("home", "/kit/okf");
			const answers = new Map([
				["/p", resolved(setOf([okf, kit], "okf"))],
				["/kit", resolved(setOf([home], "home"))],
			]);
			const { registry } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/p", "/kit"]);
			const own = yield* registry.sessionFor("/kit/okf/a.md", { resolve: true });
			assert.strictEqual(own.choice?._tag === "Chosen" ? own.choice.entry.name : undefined, "home");
			answers.set("/kit", resolved(setOf([])));
			const mounted = yield* registry.sessionFor("/kit/okf/a.md", { resolve: true });
			assert.strictEqual(mounted.choice?._tag === "Chosen" ? mounted.choice.entry.name : undefined, "kit");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a file in an invalid bundle is NotPresent and one outside every root is Outside", () =>
		Effect.gen(function* () {
			const { registry } = yield* makeRegistry(new Map([["/p", resolved(setOf([okf, broken], "okf"))]]));
			yield* registry.setFolders(["/p"]);
			const invalid = yield* registry.sessionFor("/p/mounts/n/broken/x.md", { resolve: true });
			assert.isTrue(Option.isNone(invalid.handle));
			assert.strictEqual(invalid.choice?._tag, "NotPresent");
			const outside = yield* registry.sessionFor("/p/README.md", { resolve: true });
			assert.isTrue(Option.isNone(outside.handle));
			assert.strictEqual(outside.choice?._tag, "Outside");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a failed resolution answers Failed and is logged once across calls with the same message", () => {
		const warnings: Array<string> = [];
		const logger = Logger.make<unknown, void>((options) => {
			if (options.logLevel === "Warn") warnings.push(String(options.message));
		});
		return Effect.gen(function* () {
			const { registry } = yield* makeRegistry(
				new Map([["/p", { _tag: "Failed", message: "bad config", configPath: Option.none(), range: Option.none() }]]),
			);
			yield* registry.setFolders(["/p"]);
			const first = yield* registry.sessionFor("/p/okf/a.md", { resolve: true });
			yield* registry.sessionFor("/p/okf/a.md", { resolve: true });
			assert.isTrue(Option.isNone(first.handle));
			assert.strictEqual(first.resolution?._tag, "Failed");
			assert.strictEqual(warnings.filter((line) => line.includes("bad config")).length, 1);
		}).pipe(Effect.scoped, Effect.provide(platform), Effect.provide(Logger.layer([logger])));
	});

	it.effect("an access flip installs a fresh handle once", () =>
		Effect.gen(function* () {
			const answers = new Map([["/p", resolved(setOf([okf, infra], "okf"))]]);
			const { registry, disposed, entryChanged } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/p"]);
			const before = Option.getOrThrow(
				(yield* registry.sessionFor("/p/mounts/k/infra/x.md", { resolve: true })).handle,
			);
			answers.set("/p", resolved(setOf([okf, presentEntry("infra", "/p/mounts/k/infra", "read-write")], "okf")));
			const { changed } = yield* registry.refreshFolder("/p");
			assert.strictEqual(changed.length, 1);
			assert.strictEqual(changed[0]?.access, "read-write");
			assert.notStrictEqual(changed[0], before);
			assert.strictEqual(changed[0]?.scheduler, before.scheduler);
			// Nothing is disposed: the handle is announced as changed instead, once.
			assert.deepStrictEqual(disposed, []);
			assert.deepStrictEqual(entryChanged, ["infra"]);
			// An identical resolution afterwards changes nothing.
			assert.deepStrictEqual((yield* registry.refreshFolder("/p")).changed, []);
			assert.deepStrictEqual(entryChanged, ["infra"]);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	for (const order of [
		["/p", "/p/mounts/k"],
		["/p/mounts/k", "/p"],
	] as const) {
		it.effect(`a root is own only while every folder of it says so (${order.join(" then ")})`, () =>
			Effect.gen(function* () {
				const answers = new Map([
					["/p", resolved(setOf([okf, infra], "okf"))],
					["/p/mounts/k", resolved(setOf([presentEntry("infra", "/p/mounts/k/infra")], "infra"))],
				]);
				const { registry, disposed, entryChanged } = yield* makeRegistry(answers);
				const seen = Effect.map(registry.sessions, (handles) => {
					const handle = handles.find((candidate) => candidate.bundleRoot === "/p/mounts/k/infra");
					return [handle?.own, handle?.access];
				});
				yield* registry.setFolders([order[0]]);
				yield* registry.warm(order[0]);
				const alone = { "/p": [false, "read"], "/p/mounts/k": [true, "read-write"] } as const;
				assert.deepStrictEqual<unknown>(yield* seen, alone[order[0]]);

				yield* registry.addFolders([order[1]]);
				yield* registry.warm(order[1]);
				// The checkout's view is taken over, or the access narrows: one change either way, however often they resolve.
				assert.deepStrictEqual(entryChanged, ["infra"]);
				for (const folder of [...order, ...order]) {
					assert.deepStrictEqual((yield* registry.refreshFolder(folder)).changed, []);
					assert.deepStrictEqual<unknown>(yield* seen, [false, "read"]);
				}
				assert.deepStrictEqual(entryChanged, ["infra"]);

				yield* registry.removeFolders([order[0]]);
				assert.deepStrictEqual<unknown>(yield* seen, alone[order[1]]);
				assert.deepStrictEqual(entryChanged, ["infra", "infra"]);
				assert.notInclude(disposed, "infra");
			}).pipe(Effect.scoped, Effect.provide(platform)),
		);
	}

	it.effect(
		"lists the mount directories the project declares before any a checkout decides, one checkout at a time",
		() =>
			Effect.gen(function* () {
				const inCheckout = (checkout: string, name: string) =>
					entryAt(`/p/m/${checkout}/deep/${name}`, { name, checkout: Option.some(checkout) });
				const checkout = (name: string, path: string) =>
					({ name, path, state: "present", managed: false }) as unknown as BundleSet["checkouts"][number];
				const set: BundleSet = {
					...setOf(
						[
							okf,
							inCheckout("many", "a1"),
							inCheckout("many", "a2"),
							inCheckout("many", "a3"),
							inCheckout("one", "b1"),
						],
						"okf",
					),
					checkouts: [checkout("many", "/p/m/many"), checkout("one", "/p/m/one"), checkout("out", "/elsewhere/out")],
				};
				const second = { ...setOf([]), projectRoot: "/q", checkouts: [checkout("theirs", "/q/theirs")] };
				const { registry } = yield* makeRegistry(
					new Map([
						["/p", resolved(set)],
						["/q", resolved(second)],
					]),
				);
				yield* registry.setFolders(["/p", "/q"]);
				yield* registry.warm("/p");
				yield* registry.warm("/q");
				assert.deepStrictEqual(yield* registry.mountPaths, [
					// The declared checkouts and what is above them inside the project; nothing above one outside it.
					"/p/m",
					"/p/m/many",
					"/p/m/one",
					"/elsewhere/out",
					// Every folder's, before what any checkout holds.
					"/q/theirs",
					// Then what each checkout holds: the first directory of each, the second of each, ...
					"/p/m/many/deep",
					"/p/m/one/deep",
					"/p/m/many/deep/a1",
					"/p/m/one/deep/b1",
					"/p/m/many/deep/a2",
					"/p/m/many/deep/a3",
				]);
			}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	const ROOT = "/p/mounts/k/infra";
	/** What each kind of folder sees at `ROOT`: `name`, `projectRoot` and the reason all differ. */
	const mountedBy = (folder: string, over: Partial<BundleEntry> = {}) =>
		entryAt(ROOT, { name: `from ${folder}`, projectRoot: folder, checkout: Option.some(`in ${folder}`), ...over });
	const ownOf = (folder: string, over: Partial<BundleEntry> = {}) =>
		entryAt(ROOT, { name: `own of ${folder}`, projectRoot: folder, ...over });
	const mounts = (entry: BundleEntry) => resolved(setOf([entry]));
	const owns = (entry: BundleEntry) => resolved(setOf([entry], entry.name));
	const nothing = resolved(setOf([]));
	const only = (registry: SessionRegistryShape) =>
		Effect.map(registry.sessions, (handles) => {
			assert.lengthOf(handles, 1);
			return handles[0] as SessionHandle;
		});

	for (const workspace of [
		["/a", "/b", "/k"],
		["/k", "/b", "/a"],
		["/b", "/a", "/k"],
	]) {
		for (const warming of [workspace, workspace.toReversed()]) {
			it.effect(
				`the folder whose own bundle it is decides the entry, else the first of the workspace (${workspace.join(" ")}, resolved ${warming.join(" ")})`,
				() =>
					Effect.gen(function* () {
						const answers = new Map([
							["/a", mounts(mountedBy("/a"))],
							["/b", mounts(mountedBy("/b"))],
							["/k", owns(ownOf("/k"))],
						]);
						const { registry, disposed, entryChanged } = yield* makeRegistry(answers);
						yield* registry.setFolders(workspace);
						for (const folder of warming) yield* registry.warm(folder);
						const first = yield* only(registry);
						assert.deepStrictEqual([first.folder, first.entry.projectRoot, first.name], ["/k", "/k", "own of /k"]);

						const settled = entryChanged.length;
						for (const folder of [...workspace, ...warming]) {
							assert.deepStrictEqual((yield* registry.refreshFolder(folder)).changed, []);
						}
						assert.strictEqual(entryChanged.length, settled);

						// It stops serving the root: the first folder of the workspace that mounts it takes over, once.
						answers.set("/k", nothing);
						const { changed } = yield* registry.refreshFolder("/k");
						const next = workspace.find((folder) => folder !== "/k") as string;
						assert.deepStrictEqual(
							changed.map((handle) => [handle.folder, handle.name, handle.entry.projectRoot]),
							[[next, `from ${next}`, next]],
						);
						assert.strictEqual(yield* only(registry), changed[0]);
						assert.strictEqual(entryChanged.length, settled + 1);

						// And serves it again.
						answers.set("/k", owns(ownOf("/k")));
						yield* registry.warm("/k");
						assert.strictEqual((yield* only(registry)).folder, "/k");
						assert.strictEqual(entryChanged.length, settled + 2);

						// The same when the folder is closed.
						yield* registry.removeFolders(["/k"]);
						assert.strictEqual((yield* only(registry)).name, `from ${next}`);
						assert.strictEqual(entryChanged.length, settled + 3);
						yield* registry.removeFolders([next]);
						const last = workspace.find((folder) => folder !== "/k" && folder !== next) as string;
						assert.strictEqual((yield* only(registry)).name, `from ${last}`);
						assert.strictEqual(entryChanged.length, settled + 4);
						assert.deepStrictEqual(disposed, []);
						yield* registry.removeFolders([last]);
						assert.lengthOf(disposed, 1);
					}).pipe(Effect.scoped, Effect.provide(platform)),
			);
		}
	}

	/** That a plugin the bundle declares did not load as the folder sees it, and why. */
	const holding = (because: string): Partial<BundleEntry> => ({
		composition: {
			config: undefined,
			checks: [],
			styles: StyleBook.empty,
			owners: { types: new Map(), tags: new Map() },
			codes: new Map(),
			loaded: [],
			plugins: [
				{
					name: "wp",
					origin: "path",
					display: "plug/wp.js",
					declaration: { path: "plug/wp.js" },
					state: "refused",
					refusal: { code: "plugin-not-loaded", reason: because, message: because },
				},
			],
		},
	});
	const heldFor = (entry: BundleEntry) => entry.composition?.plugins[0]?.refusal?.message;

	for (const workspace of [
		["/a", "/b", "/k"],
		["/k", "/b", "/a"],
		["/b", "/k", "/a"],
	]) {
		for (const warming of [workspace, workspace.toReversed()]) {
			it.effect(
				`the first folder that keeps a plugin out decides, before the one whose own bundle it is (${workspace.join(" ")}, resolved ${warming.join(" ")})`,
				() =>
					Effect.gen(function* () {
						const answers = new Map([
							["/a", mounts(mountedBy("/a", holding("load_plugins")))],
							["/b", mounts(mountedBy("/b"))],
							["/k", owns(ownOf("/k"))],
						]);
						const { registry, disposed, entryChanged } = yield* makeRegistry(answers);
						yield* registry.setFolders(workspace);
						for (const folder of warming) yield* registry.warm(folder);
						const decides = Effect.map(only(registry), ({ entry, folder, name }) => [folder, name, heldFor(entry)]);
						assert.deepStrictEqual(yield* decides, ["/a", "from /a", "load_plugins"]);
						let count = entryChanged.length;
						/** Every folder is asked again, as an event of a user-level config does: `expected` changes, then none. */
						const refresh = (expected: number) =>
							Effect.gen(function* () {
								for (const folder of workspace) yield* registry.refreshFolder(folder);
								count += expected;
								assert.lengthOf(entryChanged, count);
								for (const folder of [...workspace, ...warming]) {
									assert.deepStrictEqual((yield* registry.refreshFolder(folder)).changed, []);
								}
								assert.lengthOf(entryChanged, count);
							});
						yield* refresh(0);

						// Two folders hold it: the first of the workspace, and each with its own reason.
						answers.set("/b", mounts(mountedBy("/b", holding("checkout"))));
						const first = workspace.find((folder) => folder !== "/k");
						yield* refresh(first === "/b" ? 1 : 0);
						assert.deepStrictEqual(
							yield* decides,
							first === "/b" ? ["/b", "from /b", "checkout"] : ["/a", "from /a", "load_plugins"],
						);

						// Another reason of the folder that decides is a change of its view.
						answers.set(first as string, mounts(mountedBy(first as string, holding("host"))));
						yield* refresh(1);
						assert.deepStrictEqual(yield* decides, [first, `from ${first}`, "host"]);

						// The holds are lifted: the folder whose own bundle it is decides, until it keeps the plugin out itself.
						answers.set("/a", mounts(mountedBy("/a")));
						answers.set("/b", mounts(mountedBy("/b")));
						for (const folder of workspace) yield* registry.refreshFolder(folder);
						count = entryChanged.length;
						yield* refresh(0);
						assert.deepStrictEqual(yield* decides, ["/k", "own of /k", undefined]);
						answers.set("/k", owns(ownOf("/k", holding("unloadable"))));
						yield* refresh(1);
						assert.deepStrictEqual(yield* decides, ["/k", "own of /k", "unloadable"]);
						answers.set("/k", owns(ownOf("/k")));
						yield* refresh(1);

						// One hold comes back, and goes with its folder.
						answers.set("/a", mounts(mountedBy("/a", holding("load_plugins"))));
						yield* refresh(1);
						assert.deepStrictEqual(yield* decides, ["/a", "from /a", "load_plugins"]);
						yield* registry.removeFolders(["/a"]);
						assert.lengthOf(entryChanged, count + 1);
						assert.deepStrictEqual(yield* decides, ["/k", "own of /k", undefined]);
						assert.deepStrictEqual(disposed, []);
					}).pipe(Effect.scoped, Effect.provide(platform)),
			);
		}
	}

	it.effect("a folder that starts to serve a live root joins it with the config event that says so", () =>
		Effect.gen(function* () {
			const answers = new Map([
				["/a", mounts(mountedBy("/a"))],
				["/k", nothing],
			]);
			const { registry, disposed, entryChanged } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/a", "/k"]);
			for (const folder of ["/a", "/k"]) yield* registry.warm(folder);
			assert.strictEqual((yield* only(registry)).folder, "/a");

			const elsewhere = entryAt("/k/elsewhere", { name: "elsewhere" });
			answers.set("/k", resolved(setOf([ownOf("/k"), elsewhere], "own of /k")));
			yield* registry.configChanged(["/k/okfit.toml"]);
			// It joins the live root, and no session is installed for the one nobody asked for.
			assert.strictEqual((yield* only(registry)).name, "own of /k");
			assert.lengthOf(entryChanged, 1);
			yield* registry.configChanged(["/k/okfit.toml"]);
			assert.lengthOf(entryChanged, 1);

			answers.set("/k", nothing);
			yield* registry.configChanged(["/k/okfit.toml"]);
			assert.strictEqual((yield* only(registry)).name, "from /a");
			assert.lengthOf(entryChanged, 2);
			assert.deepStrictEqual(disposed, []);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a config event that changes what two folders see of a root they share announces it once", () =>
		Effect.gen(function* () {
			const answers = new Map([
				["/a", mounts(mountedBy("/a"))],
				["/k", owns(ownOf("/k"))],
			]);
			const { registry, disposed, entryChanged } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/a", "/k"]);
			for (const folder of ["/k", "/a"]) yield* registry.warm(folder);
			assert.deepStrictEqual(entryChanged, [], "control: nothing changed yet");

			// One folder narrows the access, and the other, which decides the entry, sees another profile.
			answers.set("/a", mounts(mountedBy("/a", { access: "read" })));
			answers.set("/k", owns(ownOf("/k", { profileName: "other" })));
			yield* registry.configChanged(["/a/okfit.toml", "/k/okfit.toml"]);
			const handle = yield* only(registry);
			assert.deepStrictEqual([handle.access, handle.entry.profileName], ["read", "other"]);
			assert.lengthOf(entryChanged, 1);

			// Both fail, and one event serves the root again for both.
			answers.clear();
			yield* registry.configChanged(["/a/okfit.toml"]);
			assert.lengthOf(disposed, 1);
			answers.set("/a", mounts(mountedBy("/a")));
			answers.set("/k", owns(ownOf("/k")));
			yield* registry.configChanged(["/a/okfit.toml"]);
			assert.strictEqual((yield* only(registry)).name, "own of /k");
			assert.lengthOf(entryChanged, 2, "once for both folders");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	for (const workspace of [
		["/a", "/b"],
		["/b", "/a"],
	]) {
		for (const joins of [false, true]) {
			for (const [event, run] of [
				["a config event", (registry: SessionRegistryShape) => registry.configChanged(["/a/okfit.toml"])],
				["a refresh of both", (registry: SessionRegistryShape) => registry.refreshFolders(workspace)],
			] as const) {
				it.effect(
					`a root that a recovering folder installs is served for every folder that sees it (${workspace.join(" ")}, ${event}, the other folder ${joins ? "gains it too" : "had it"})`,
					() =>
						Effect.gen(function* () {
							const readOnly = mounts(mountedBy("/b", { access: "read" }));
							const answers = new Map([["/b", joins ? nothing : readOnly]]);
							const { registry, disposed, entryChanged } = yield* makeRegistry(answers);
							yield* registry.setFolders(workspace);
							// Resolves both, and installs no session.
							yield* registry.refreshFolders(workspace);
							assert.deepStrictEqual(yield* registry.failed, ["/a"], "control: only the one folder failed");
							assert.deepStrictEqual(yield* registry.sessions, [], "control: the root has no session");

							answers.set("/a", owns(ownOf("/a")));
							answers.set("/b", readOnly);
							yield* run(registry);
							assert.strictEqual((yield* only(registry)).access, "read");
							assert.lengthOf(entryChanged, 1);

							yield* registry.removeFolders(["/a"]);
							const left = yield* only(registry);
							assert.deepStrictEqual([left.folder, left.access], ["/b", "read"]);
							assert.deepStrictEqual(disposed, []);
						}).pipe(Effect.scoped, Effect.provide(platform)),
				);
			}
		}
	}

	it.effect("a root that one config event moves from one folder to another stays served", () =>
		Effect.gen(function* () {
			const answers = new Map([
				["/a", mounts(mountedBy("/a"))],
				["/k", nothing],
			]);
			const { registry, disposed, entryChanged } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/a", "/k"]);
			for (const folder of ["/a", "/k"]) yield* registry.warm(folder);
			answers.set("/a", nothing);
			answers.set("/k", owns(ownOf("/k")));
			yield* registry.configChanged(["/a/okfit.toml", "/k/okfit.toml"]);
			assert.strictEqual((yield* only(registry)).name, "own of /k");
			assert.deepStrictEqual([disposed, entryChanged], [[], ["own of /k"]]);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a folder that recovers onto a live root announces it once", () =>
		Effect.gen(function* () {
			const answers = new Map([["/a", mounts(mountedBy("/a"))]]);
			const { registry, entryChanged } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/a", "/k"]);
			for (const folder of ["/a", "/k"]) yield* registry.warm(folder);
			assert.deepStrictEqual(yield* registry.failed, ["/k"]);
			answers.set("/k", owns(ownOf("/k")));
			yield* registry.refreshFolder("/k");
			assert.deepStrictEqual(entryChanged, ["own of /k"]);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect(
		"validates again when another folder decides, or its references lead elsewhere, even if the entry reads the same",
		() =>
			Effect.gen(function* () {
				const same = (local: string) =>
					entryAt(ROOT, {
						name: "infra",
						references: new Map([
							["shared", { name: "shared", repo: "x/y", path: "", local: Option.some(local), missing: false }],
						]),
					});
				const answers = new Map([
					["/a", mounts(same("/one"))],
					["/b", mounts(same("/one"))],
				]);
				const { registry, entryChanged } = yield* makeRegistry(answers);
				yield* registry.setFolders(["/a", "/b"]);
				for (const folder of ["/a", "/b"]) yield* registry.warm(folder);
				assert.lengthOf(entryChanged, 0);
				// The set the references are read from is the deciding folder's, so another one is another set.
				yield* registry.removeFolders(["/a"]);
				assert.strictEqual((yield* only(registry)).folder, "/b");
				assert.lengthOf(entryChanged, 1);
				answers.set("/b", mounts(same("/two")));
				assert.lengthOf((yield* registry.refreshFolder("/b")).changed, 1);
				assert.lengthOf((yield* registry.refreshFolder("/b")).changed, 0);
				assert.lengthOf(entryChanged, 2);
			}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("only a change of the deciding folder, or of the access, replaces the handle", () =>
		Effect.gen(function* () {
			const answers = new Map([
				["/a", mounts(mountedBy("/a"))],
				["/k", owns(ownOf("/k"))],
			]);
			const { registry, entryChanged } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/a", "/k"]);
			yield* registry.warm("/k");
			yield* registry.warm("/a");
			assert.deepStrictEqual(entryChanged, [], "control: the deciding folder resolved first");
			const handle = yield* only(registry);

			answers.set("/a", mounts(mountedBy("/a", { profileName: "other", name: "renamed" })));
			assert.deepStrictEqual((yield* registry.refreshFolder("/a")).changed, []);
			assert.strictEqual(yield* only(registry), handle);

			answers.set("/a", mounts(mountedBy("/a", { access: "read" })));
			assert.lengthOf((yield* registry.refreshFolder("/a")).changed, 1);
			const narrowed = yield* only(registry);
			assert.deepStrictEqual([narrowed.access, narrowed.name], ["read", "own of /k"]);

			answers.set("/k", owns(ownOf("/k", { profileName: "other" })));
			const { changed } = yield* registry.refreshFolder("/k");
			assert.deepStrictEqual(
				changed.map((next) => [next.entry.profileName, next.access]),
				[["other", "read"]],
			);
			assert.lengthOf(entryChanged, 2);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a read-only refusal gives the reason of the folder that makes the bundle read-only", () =>
		Effect.gen(function* () {
			const answers = new Map([
				["/a", mounts(mountedBy("/a"))],
				["/b", mounts(mountedBy("/b", { access: "read" }))],
				["/k", owns(ownOf("/k"))],
			]);
			const { registry } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/a", "/b", "/k"]);
			for (const folder of ["/a", "/b", "/k"]) yield* registry.warm(folder);
			const handle = yield* only(registry);
			assert.strictEqual(handle.name, "own of /k");
			const reason = readOnlyReason(handle);
			assert.include(reason, "from /b");
			assert.include(reason, 'checkout "in /b"');

			// The deciding folder's own reason comes first when it has one.
			answers.set("/k", owns(ownOf("/k", { access: "read", readOnlyBy: ["wide"] })));
			yield* registry.refreshFolder("/k");
			assert.include(readOnlyReason(yield* only(registry)), 'checkout "wide"');
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a bundle one folder stops calling its own installs a fresh handle once", () =>
		Effect.gen(function* () {
			const answers = new Map([["/p", resolved(setOf([okf], "okf"))]]);
			const { registry, entryChanged } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/p"]);
			yield* registry.warm("/p");
			answers.set("/p", resolved(setOf([okf])));
			const { changed } = yield* registry.refreshFolder("/p");
			assert.deepStrictEqual(
				changed.map((handle) => handle.own),
				[false],
			);
			assert.deepStrictEqual((yield* registry.refreshFolder("/p")).changed, []);
			assert.deepStrictEqual(entryChanged, ["okf"]);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a second resolve that unmounts a bundle disposes its session", () =>
		Effect.gen(function* () {
			const answers = new Map([["/p", resolved(setOf([okf, infra], "okf"))]]);
			const { registry, disposed } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/p"]);
			yield* registry.sessionFor("/p/mounts/k/infra/x.md", { resolve: true });
			answers.set(
				"/p",
				resolved(setOf([okf, presentEntry("infra", "/p/mounts/k/infra", "read", "not-mounted")], "okf")),
			);
			const { changed } = yield* registry.refreshFolder("/p");
			assert.deepStrictEqual(changed, []);
			assert.deepStrictEqual(disposed, ["infra"]);
			assert.isTrue(Option.isNone(yield* registry.sessionAt("/p/mounts/k/infra/x.md")));
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("two folders resolving one root keep the narrowest access while both are live", () =>
		Effect.gen(function* () {
			const inner = presentEntry("infra", "/p/mounts/k/infra", "read-write");
			const answers = new Map([
				["/p", resolved(setOf([okf, infra], "okf"))],
				["/p/mounts/k/infra", resolved(setOf([inner], "infra"))],
			]);
			const { registry } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/p", "/p/mounts/k/infra"]);
			const handle = Option.getOrThrow(
				(yield* registry.sessionFor("/p/mounts/k/infra/x.md", { resolve: true })).handle,
			);
			assert.strictEqual(handle.access, "read");
			yield* registry.removeFolders(["/p"]);
			assert.strictEqual(handle.access, "read-write");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a file reached by the real root is served by the right session and opened at the root's spelling", () =>
		Effect.gen(function* () {
			const linked = entryAt("/p/mounts/k/infra", { name: "infra", access: "read", realRoot: "/p/real/k/infra" });
			const { registry } = yield* makeRegistry(new Map([["/p", resolved(setOf([linked]))]]));
			yield* registry.setFolders(["/p"]);
			const found = yield* registry.sessionFor("/p/real/k/infra/x.md", { resolve: true });
			const handle: SessionHandle = Option.getOrThrow(found.handle);
			assert.strictEqual(handle.name, "infra");
			assert.deepStrictEqual(found.choice?._tag === "Chosen" ? found.choice.path : undefined, "/p/mounts/k/infra/x.md");
			assert.isTrue(Option.isSome(yield* registry.sessionAt("/p/real/k/infra/x.md")));
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("sessionAt never resolves a set", () =>
		Effect.gen(function* () {
			const { registry, resolves } = yield* makeRegistry(new Map([["/p", resolved(setOf([okf], "okf"))]]));
			yield* registry.setFolders(["/p"]);
			assert.isTrue(Option.isNone(yield* registry.sessionAt("/p/okf/a.md")));
			yield* registry.sessionFor("/p/okf/a.md", { resolve: true });
			const before = resolves.length;
			assert.isTrue(Option.isSome(yield* registry.sessionAt("/p/okf/a.md")));
			assert.strictEqual(resolves.length, before);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	// Two workspace folders whose sets place different roots over one file: /p serves the read-only bundle
	// /p/k/infra, and /p/k (a folder opened on the checkout itself) serves the whole checkout as a read-write bundle.
	for (const order of [
		["/p", "/p/k"],
		["/p/k", "/p"],
	] as const) {
		it.effect(
			`sessionAt gives a file in a read-only bundle the read-only session, whichever folder warmed first (${order.join(", ")})`,
			() =>
				Effect.gen(function* () {
					const readOnly = presentEntry("infra", "/p/k/infra", "read");
					const whole = presentEntry("k", "/p/k", "read-write");
					const { registry } = yield* makeRegistry(
						new Map([
							["/p", resolved(setOf([readOnly]))],
							["/p/k", resolved(setOf([whole], "k"))],
						]),
					);
					yield* registry.setFolders(["/p", "/p/k"]);
					for (const folder of order) yield* registry.warm(folder);
					const found = Option.getOrThrow(yield* registry.sessionAt("/p/k/infra/x.md"));
					assert.strictEqual(found.access, "read");
					assert.strictEqual(found.name, "infra");
				}).pipe(Effect.scoped, Effect.provide(platform)),
		);
	}

	it.effect("the reference context holds an unsaved buffer of a sibling bundle that was never validated", () =>
		Effect.gen(function* () {
			const { root } = yield* copyMountedSet();
			const registry = yield* makeSessionRegistry({
				delay: "10 millis",
				maxWait: "10 seconds",
				onRevalidate: () => Effect.void,
				onDispose: () => Effect.void,
			});
			yield* registry.setFolders([root]);
			yield* registry.warm(root);
			const api = Option.getOrThrow(yield* registry.sessionFor(join(root, "mounts/notes/api/endpoints/orders.md")));
			const file = join(root, "mounts/knowledge/infra/metrics/uptime.md");
			const sibling = Option.getOrThrow(yield* registry.sessionFor(file));
			const titles = Effect.map(registry.referenceContext(api), (context) =>
				[...(Option.getOrThrow(context).loaded.get(sibling.bundleRoot)?.bundle.concepts.values() ?? [])].map(
					(concept) => concept.frontmatter.title,
				),
			);
			assert.include(yield* titles, "Uptime", "control: the file on disk");
			const text = yield* Effect.promise(() => readFile(file, "utf8"));
			yield* sibling.session.open(file, text.replace("title: Uptime", "title: Unsaved"));
			assert.isTrue(Option.isNone(yield* sibling.session.bundle()), "control: the sibling was not validated");
			assert.include(yield* titles, "Unsaved");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);
});
