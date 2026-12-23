import { assert, describe, it } from "@effect/vitest";
import type { BundleSet } from "@okfit/engine";
import { Effect, Logger, Option } from "effect";
import type { SessionHandle, SetResolution } from "../../src/session/registry.js";
import { makeSessionRegistry } from "../../src/session/registry.js";
import { testPlatform } from "../utils/platform.js";
import { entryAt, presentEntry, setOf } from "../utils/sets.js";

const platform = testPlatform();

const resolved = (set: BundleSet): SetResolution => ({ _tag: "Resolved", set });

/** A registry over `resolveSet` doubles: `folders` answer whatever `answers` holds now, and every call is counted. */
const makeRegistry = (answers: Map<string, SetResolution>) =>
	Effect.gen(function* () {
		const resolves: Array<string> = [];
		const disposed: Array<string> = [];
		const entryChanged: Array<string> = [];
		const registry = yield* makeSessionRegistry({
			delay: "10 millis",
			maxWait: "10 seconds",
			onRevalidate: () => Effect.void,
			onDispose: (handle) => Effect.sync(() => void disposed.push(handle.name)),
			onEntryChanged: (handle) => Effect.sync(() => void entryChanged.push(handle.name)),
			resolveSet: (folder) =>
				Effect.sync(() => {
					resolves.push(folder);
					return (
						answers.get(folder) ?? {
							_tag: "Failed",
							message: "no double",
							configPath: Option.none(),
							range: Option.none(),
						}
					);
				}),
		});
		return { registry, resolves, disposed, entryChanged };
	});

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
				for (const folder of [...order, ...order]) {
					assert.deepStrictEqual((yield* registry.refreshFolder(folder)).changed, []);
					assert.deepStrictEqual<unknown>(yield* seen, [false, "read"]);
				}

				yield* registry.removeFolders([order[0]]);
				assert.deepStrictEqual<unknown>(yield* seen, alone[order[1]]);
				assert.deepStrictEqual(entryChanged, []);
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

	it.effect(
		"the reference context is read from any folder of the root that resolved, not only the one that installed it",
		() =>
			Effect.gen(function* () {
				const phantom = { name: "phantom", repo: "acme/phantom", path: "", local: Option.none(), missing: false };
				const own = entryAt("/p/okf", { references: new Map([["phantom", phantom]]) });
				const set = resolved(setOf([own], "okf"));
				const answers = new Map<string, SetResolution>([
					["/p", set],
					["/p/okf", set],
				]);
				const { registry } = yield* makeRegistry(answers);
				yield* registry.setFolders(["/p", "/p/okf"]);
				// The inner folder installs the handle; the outer one then joins the same root.
				yield* registry.warm("/p/okf");
				yield* registry.warm("/p");
				const handle = Option.getOrThrow(yield* registry.sessionFor("/p/okf/a.md"));
				assert.strictEqual(handle.folder, "/p/okf");
				const before = yield* registry.referenceContext(handle);
				assert.isTrue(Option.isSome(before), "control: the folder that installed the handle gives the context");

				// The installing folder stops resolving; the outer one still serves the root.
				answers.set("/p/okf", { _tag: "Failed", message: "gone", configPath: Option.none(), range: Option.none() });
				yield* registry.warm("/p/okf");
				assert.strictEqual((yield* registry.sessions).length, 1, "control: the root is still served");
				const after = yield* registry.referenceContext(handle);
				assert.isTrue(Option.isSome(after));
				assert.isTrue(Option.getOrThrow(after).references.has("phantom"));
			}).pipe(Effect.scoped, Effect.provide(platform)),
	);
});
