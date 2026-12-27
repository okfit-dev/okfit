import { assert, describe, it } from "@effect/vitest";
import type { BundleEntry } from "@okfit/engine";
import { Effect, Option } from "effect";
import { readOnlyReason } from "../../src/features/refusals.js";
import type { SessionHandle, SessionRegistryShape } from "../../src/session/registry.js";
import { testPlatform } from "../utils/platform.js";
import { makeRegistry, resolved } from "../utils/setRegistry.js";
import { entryAt, setOf } from "../utils/sets.js";

const platform = testPlatform();

const ROOT = "/p/mounts/k/infra";
/** `/m` and `/n` mount the bundle at `ROOT`, and `/k` has it as its own. */
const mounted = (folder: string, access: "read" | "read-write", over: Partial<BundleEntry> = {}) =>
	resolved(
		setOf([
			entryAt(ROOT, {
				name: `from ${folder}`,
				projectRoot: folder,
				checkout: Option.some(`in ${folder}`),
				access,
				...over,
			}),
		]),
	);
const own = (over: Partial<BundleEntry> = {}) =>
	resolved(setOf([entryAt(ROOT, { name: "own", projectRoot: "/k", ...over })], "own"));
const nothing = resolved(setOf([]));

const only = (registry: SessionRegistryShape) =>
	Effect.map(registry.sessions, (handles) => {
		assert.lengthOf(handles, 1);
		return handles[0] as SessionHandle;
	});
const accessNow = (registry: SessionRegistryShape) => Effect.map(only(registry), ({ access }) => access);

const ORDERS = [
	["/m", "/k"],
	["/k", "/m"],
];
/** The two ways the folders are resolved again. */
const EVENTS = [
	["a config event", (registry: SessionRegistryShape) => registry.configChanged(["/m/okfit.toml"])],
	["a refresh", (registry: SessionRegistryShape) => registry.refreshFolders(["/m"])],
] as const;

describe("a folder whose config stops loading keeps the read-only limits of its last config that loaded", () => {
	for (const order of ORDERS) {
		for (const [event, run] of EVENTS) {
			const title = `(${order.join(" ")}, ${event})`;

			it.effect(`the bundle another folder serves read-write stays read-only, and says why ${title}`, () =>
				Effect.gen(function* () {
					const answers = new Map([
						["/m", mounted("/m", "read")],
						["/k", own()],
					]);
					const { registry, disposed, entryChanged } = yield* makeRegistry(answers);
					yield* registry.setFolders(order);
					yield* registry.warm(...order);
					const before = yield* only(registry);
					assert.strictEqual(before.access, "read", "control");
					assert.notInclude(readOnlyReason(before), "does not load");
					const announced = entryChanged.length;

					answers.delete("/m");
					yield* run(registry);
					assert.deepStrictEqual(yield* registry.failed, ["/m"], "control");
					const held = yield* only(registry);
					assert.strictEqual(held.access, "read");
					assert.include(readOnlyReason(held), 'It comes from checkout "in /m".');
					assert.include(readOnlyReason(held), "workspace folder /m does not load");
					// The folder that loads decides and nothing is validated again for the limit, but the text stays another's.
					assert.deepStrictEqual([held.folder, held.own], ["/k", false]);
					assert.lengthOf(entryChanged, announced);
					// Asked again it is the same, and an old handle answers as the new one does.
					yield* run(registry);
					assert.strictEqual(yield* accessNow(registry), "read");
					assert.strictEqual(before.access, "read");
					assert.lengthOf(entryChanged, announced);
					assert.deepStrictEqual(disposed, []);
				}).pipe(Effect.scoped, Effect.provide(platform)),
			);

			for (const [now, recovered] of [
				["without the mount", nothing],
				["with the mount read-write", mounted("/m", "read-write")],
			] as const) {
				it.effect(`the limit goes away when the folder loads ${now} ${title}`, () =>
					Effect.gen(function* () {
						const answers = new Map([
							["/m", mounted("/m", "read")],
							["/k", own()],
						]);
						const { registry, entryChanged } = yield* makeRegistry(answers);
						yield* registry.setFolders(order);
						yield* registry.warm(...order);
						answers.delete("/m");
						yield* run(registry);
						assert.strictEqual(yield* accessNow(registry), "read", "control");
						const announced = entryChanged.length;

						answers.set("/m", recovered);
						yield* run(registry);
						const free = yield* only(registry);
						assert.deepStrictEqual([free.access, free.limit], ["read-write", undefined]);
						assert.strictEqual(free.own, recovered === nothing);
						assert.lengthOf(entryChanged, announced + 1, "a change of the access is announced");

						// A last known read-write access, or none, limits nothing.
						answers.delete("/m");
						yield* run(registry);
						assert.strictEqual(yield* accessNow(registry), "read-write");
					}).pipe(Effect.scoped, Effect.provide(platform)),
				);
			}

			for (const state of ["invalid", "not-mounted"] as const) {
				it.effect(
					`a mount that is ${state} limits the bundle, whether or not its folder loads, and serves nothing ${title}`,
					() =>
						Effect.gen(function* () {
							const answers = new Map([
								["/m", mounted("/m", "read", { state })],
								["/k", own()],
							]);
							const { registry, disposed } = yield* makeRegistry(answers);
							yield* registry.setFolders(order);
							yield* registry.warm(...order);
							for (const fails of [false, true]) {
								if (fails) answers.delete("/m");
								yield* run(registry);
								const held = yield* only(registry);
								assert.deepStrictEqual([held.folder, held.access, held.own], ["/k", "read", false]);
								assert.include(readOnlyReason(held), 'It comes from checkout "in /m".');
							}
							// It keeps no root that nothing serves.
							answers.set("/m", mounted("/m", "read", { state }));
							answers.set("/k", nothing);
							yield* registry.refreshFolders(order);
							assert.deepStrictEqual(yield* registry.sessions, []);
							assert.lengthOf(disposed, 1);
						}).pipe(Effect.scoped, Effect.provide(platform)),
				);
			}

			it.effect(`a root that is served for the first time meanwhile is read-only ${title}`, () =>
				Effect.gen(function* () {
					const answers = new Map([["/m", mounted("/m", "read")]]);
					const { registry } = yield* makeRegistry(answers);
					yield* registry.setFolders(order);
					yield* registry.refreshFolders(order);
					answers.delete("/m");
					yield* run(registry);
					assert.deepStrictEqual(yield* registry.sessions, [], "control: neither folder loads and no session is up");

					answers.set("/k", own());
					yield* registry.warm("/k");
					assert.strictEqual(yield* accessNow(registry), "read");
					assert.include(readOnlyReason(yield* only(registry)), "workspace folder /m does not load");
				}).pipe(Effect.scoped, Effect.provide(platform)),
			);
		}

		it.effect(
			`the limit goes away with the folder, and is not known when it comes back broken (${order.join(" ")})`,
			() =>
				Effect.gen(function* () {
					const answers = new Map([
						["/m", mounted("/m", "read")],
						["/k", own()],
					]);
					const { registry, entryChanged } = yield* makeRegistry(answers);
					yield* registry.setFolders(order);
					yield* registry.warm(...order);
					answers.delete("/m");
					yield* registry.refreshFolder("/m");
					const announced = entryChanged.length;
					yield* registry.removeFolders(["/m"]);
					assert.strictEqual(yield* accessNow(registry), "read-write");
					assert.lengthOf(entryChanged, announced + 1);

					yield* registry.addFolders(["/m"]);
					yield* registry.refreshFolder("/m");
					assert.deepStrictEqual(yield* registry.failed, ["/m"], "control");
					assert.strictEqual(yield* accessNow(registry), "read-write");
				}).pipe(Effect.scoped, Effect.provide(platform)),
		);

		for (const [was, first, last] of [
			["loaded and then failed", mounted("/m", "read"), undefined],
			["never loaded", undefined, undefined],
			["had it read-write", mounted("/m", "read-write"), mounted("/m", "read-write")],
		] as const) {
			it.effect(
				`is never writable between the answer and what follows it, for a folder that ${was} (${order.join(" ")})`,
				() =>
					Effect.gen(function* () {
						const answers = new Map([["/k", own()]]);
						if (first !== undefined) answers.set("/m", first);
						/** What the live handle answers as each answer of `/m` is reported: recorded, and not reconciled yet. */
						const seen: Array<string> = [];
						const live: { handle?: SessionHandle } = {};
						const { registry } = yield* makeRegistry(answers, {
							onResolve: (folder) =>
								Effect.sync(() => {
									if (folder === "/m" && live.handle !== undefined) seen.push(live.handle.access);
								}),
						});
						yield* registry.setFolders(order);
						yield* registry.warm(...order);
						if (last === undefined) answers.delete("/m");
						yield* registry.refreshFolder("/m");
						live.handle = yield* only(registry);

						answers.set("/m", mounted("/m", "read"));
						yield* registry.refreshFolder("/m");
						answers.delete("/m");
						yield* registry.configChanged(["/m/okfit.toml"]);
						answers.set("/m", mounted("/m", "read"));
						yield* registry.configChanged(["/m/okfit.toml"]);
						assert.deepStrictEqual(seen, ["read", "read", "read"]);
						assert.include(readOnlyReason(live.handle), 'checkout "in /m"');
					}).pipe(Effect.scoped, Effect.provide(platform)),
			);
		}
	}

	it.effect("the bundle stays another repository's while the folder that mounts it read-write does not load", () =>
		Effect.gen(function* () {
			const answers = new Map([
				["/m", mounted("/m", "read-write")],
				["/k", own()],
			]);
			const { registry } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/m", "/k"]);
			yield* registry.warm("/m", "/k");
			answers.delete("/m");
			yield* registry.refreshFolder("/m");
			const held = yield* only(registry);
			assert.deepStrictEqual([held.access, held.own], ["read-write", false]);
			yield* registry.removeFolders(["/m"]);
			assert.isTrue((yield* only(registry)).own);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	for (const [says, over, access] of [
		["nothing of it", { realRoot: ROOT }, "read-write"],
		["it in its own table", { realRoot: ROOT, readOnlyTable: true }, "read"],
		["it on a checkout", { realRoot: ROOT, readOnlyBy: ["wide"] }, "read"],
		["what cannot be told, since its root was refused", {}, "read"],
	] as const) {
		it.effect(
			`a read that the engine assumes for a config it cannot read counts only as the project's says: ${says}`,
			() =>
				Effect.gen(function* () {
					const entry = mounted("/m", "read", { state: "invalid", ceiling: "unread", ...over });
					const { registry } = yield* makeRegistry(
						new Map([
							["/m", entry],
							["/k", own()],
						]),
					);
					yield* registry.setFolders(["/m", "/k"]);
					yield* registry.warm("/m", "/k");
					const held = yield* only(registry);
					assert.deepStrictEqual([held.access, held.own], [access, false]);
				}).pipe(Effect.scoped, Effect.provide(platform)),
		);
	}

	it.effect("a folder that never loaded limits nothing", () =>
		Effect.gen(function* () {
			const { registry } = yield* makeRegistry(new Map([["/k", own()]]));
			yield* registry.setFolders(["/m", "/k"]);
			yield* registry.warm("/m", "/k");
			assert.deepStrictEqual(yield* registry.failed, ["/m"], "control");
			assert.strictEqual(yield* accessNow(registry), "read-write");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a limit keeps no root served that no loading folder serves", () =>
		Effect.gen(function* () {
			const answers = new Map([["/m", mounted("/m", "read")]]);
			const { registry, disposed } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/m"]);
			yield* registry.warm("/m");
			answers.delete("/m");
			yield* registry.refreshFolder("/m");
			assert.deepStrictEqual(yield* registry.sessions, []);
			assert.lengthOf(disposed, 1);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a checkout that was not in place yet when the config last loaded limits the bundle too", () =>
		Effect.gen(function* () {
			const answers = new Map([["/m", mounted("/m", "read", { state: "not-mounted" })]]);
			const { registry } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/m", "/k"]);
			yield* registry.refreshFolder("/m");
			answers.delete("/m");
			answers.set("/k", own());
			yield* registry.refreshFolder("/m");
			yield* registry.warm("/k");
			assert.strictEqual(yield* accessNow(registry), "read");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("of two such folders the first of the workspace is named, and each holds until it loads or goes", () =>
		Effect.gen(function* () {
			const answers = new Map([
				["/n", mounted("/n", "read")],
				["/m", mounted("/m", "read")],
				["/k", own()],
			]);
			const { registry } = yield* makeRegistry(answers);
			yield* registry.setFolders(["/n", "/k", "/m"]);
			yield* registry.warm("/m", "/n", "/k");
			answers.delete("/n");
			yield* registry.refreshFolder("/n");
			// A folder that loads and has it read-only gives the reason before one that does not load.
			assert.include(readOnlyReason(yield* only(registry)), 'checkout "in /m"');
			assert.notInclude(readOnlyReason(yield* only(registry)), "does not load");
			answers.delete("/m");
			yield* registry.refreshFolder("/m");
			assert.include(readOnlyReason(yield* only(registry)), "workspace folder /n does not load");
			answers.set("/n", nothing);
			yield* registry.refreshFolder("/n");
			assert.include(readOnlyReason(yield* only(registry)), "workspace folder /m does not load");
			yield* registry.removeFolders(["/m"]);
			assert.strictEqual(yield* accessNow(registry), "read-write");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("the folder is named as one plain line, after a reason that is cut", () =>
		Effect.gen(function* () {
			const folder = `/m${String.fromCodePoint(0x0a, 0x202e)}x`;
			const answers = new Map([
				[folder, mounted(folder, "read", { name: "n".repeat(900) })],
				["/k", own()],
			]);
			const { registry } = yield* makeRegistry(answers);
			yield* registry.setFolders([folder, "/k"]);
			yield* registry.warm(folder, "/k");
			answers.delete(folder);
			yield* registry.refreshFolder(folder);
			const reason = readOnlyReason(yield* only(registry));
			assert.include(reason, "does not load");
			assert.isFalse(/[\p{Cc}\p{Cf}]/u.test(reason));
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);
});
