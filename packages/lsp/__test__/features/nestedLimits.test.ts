import { cp, mkdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { DateTime, Effect, FileSystem, Option, PlatformError } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import type { LspError } from "../../src/errors.js";
import { registerCodeActions } from "../../src/features/actions.js";
import type { BundlesResult } from "../../src/features/bundles.js";
import { BUNDLES_REQUEST, registerBundles } from "../../src/features/bundles.js";
import { registerCommands } from "../../src/features/commands.js";
import type { RefusalData } from "../../src/features/refusals.js";
import { heldReason } from "../../src/features/refusals.js";
import type { LspTransportShape } from "../../src/protocol/LspTransport.js";
import type { CodeAction } from "../../src/protocol/types.js";
import type { OpenDocuments } from "../../src/session/documents.js";
import { makeDocumentMemory } from "../../src/session/documents.js";
import type { SessionRegistryShape } from "../../src/session/registry.js";
import { makeSessionRegistry } from "../../src/session/registry.js";
import type { RepositoryDocuments } from "../../src/session/repository.js";
import { testPlatformWithIdentity } from "../utils/platform.js";
import { windowFailing } from "../utils/setWindow.js";
import { acquireTempDir } from "../utils/tempDir.js";

const concept = (link: string) =>
	`---\ntype: Decision\ntitle: T\ndescription: D.\ngenerated:\n  by: "human:a"\n  at: "2026-01-01T00:00:00Z"\n---\n\n# T\n\n${link}\n`;

const OWN = '[bundle]\npath = "okf"\nprofile = "none"\n';
const mounting = (path: string, bundle: string) =>
	`[checkouts.kb]\nrepo = "acme/kb"\npath = "${path}"\nkind = "path"\naccess = "read"\nbundles = ["${bundle}"]\n`;
const MOUNT = mounting("../a/okf", "infra");
const NO_MOUNT = "[bundle_set]\ndiscover = []\n";

/**
 * Two workspace folders `a` and `b` on disk, with these configs; `a/okf` holds the directories `infra` and `infra-2`.
 * `la` is a link to `a`.
 */
const makeWorkspace = (a: string, b: string) =>
	Effect.gen(function* () {
		const root = yield* acquireTempDir("okfit-lsp-nested-");
		const at = (path: string) => join(root, path);
		yield* Effect.promise(async () => {
			for (const directory of ["a/okf/infra", "a/okf/infra-2", "b"]) await mkdir(at(directory), { recursive: true });
			await writeFile(at("a/.okfit.toml"), a);
			await writeFile(at("b/.okfit.toml"), b);
			// What a checkout that mounts the directory looks for: with it the bundle is there, not `invalid`.
			for (const bundle of ["okf", "okf/infra"])
				await writeFile(at(`a/${bundle}/okfit.toml`), '[bundle]\nprofile = "none"\n');
			await writeFile(at("a/okf/index.md"), '---\nokf_version: "0.2"\n---\n\n# Index\n');
			for (const file of ["top.md", "infra/one.md", "infra-2/two.md"])
				await writeFile(at(`a/okf/${file}`), concept("Text."));
			await symlink(at("a"), at("la"));
		});
		return at;
	});

/** The commands and code actions over `registry`. */
const makeFeatures = (registry: SessionRegistryShape, documents: OpenDocuments, outside?: RepositoryDocuments) =>
	Effect.gen(function* () {
		const handlers = new Map<string, (params: unknown) => Effect.Effect<unknown, LspError>>();
		const applied: Array<unknown> = [];
		const transport = {
			sendNotification: () => Effect.void,
			onRequest: (method: string, handler: (params: unknown) => Effect.Effect<unknown, LspError>) =>
				Effect.sync(() => void handlers.set(method, handler)),
			sendRequest: (_method: string, params: unknown) =>
				Effect.sync(() => {
					applied.push(params);
					return { applied: true };
				}),
		} as unknown as LspTransportShape;
		yield* registerCommands(transport, registry, documents);
		yield* registerCodeActions(transport, registry, documents, {
			disabledSupport: () => true,
			...(outside === undefined ? {} : { outside }),
		});
		yield* registerBundles(transport, registry);
		const ask = (method: string, params: unknown) => handlers.get(method)?.(params) ?? Effect.die("no handler");
		const uri = (file: string) => LspUri.fromPath(file, URI_OPTIONS);
		return {
			applied,
			setStatus: (file: string) =>
				ask("workspace/executeCommand", { command: "okfit.lsp.setStatus", arguments: [uri(file), "draft"] }),
			migrate: (file: string) =>
				ask("workspace/executeCommand", { command: "okfit.lsp.applyMigrationFixes", arguments: [uri(file)] }),
			rows: Effect.map(ask(BUNDLES_REQUEST, {}), (answer) => (answer as BundlesResult).bundles),
			actions: (file: string, diagnostics: ReadonlyArray<unknown> = []) =>
				Effect.map(
					ask("textDocument/codeAction", {
						textDocument: { uri: uri(file) },
						range: { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } },
						context: { diagnostics },
					}),
					(answer) => answer as ReadonlyArray<CodeAction>,
				),
		};
	});

/** The features over `folders`, each loaded once; `drop` makes one fail from then on. */
const start = (
	folders: ReadonlyArray<string>,
	watch: (registry: SessionRegistryShape, documents: OpenDocuments) => OpenDocuments = (_registry, documents) =>
		documents,
	outside?: RepositoryDocuments,
) =>
	Effect.gen(function* () {
		const failing = new Set<string>();
		const registry = yield* makeSessionRegistry({
			delay: "10 millis",
			maxWait: "10 seconds",
			onRevalidate: (handle, tier) =>
				Effect.gen(function* () {
					yield* Effect.ignore(handle.session.revalidate({ now: yield* DateTime.now, tier }));
				}),
			onDispose: () => Effect.void,
			makeWindow: windowFailing(failing),
		});
		yield* registry.setFolders(folders);
		yield* registry.warm(...folders);
		for (const [, { resolution }] of yield* registry.refreshFolders(folders))
			assert.strictEqual(resolution._tag === "Failed" ? resolution.message : "loads", "loads", "control");
		const settle = Effect.gen(function* () {
			for (const { scheduler } of yield* registry.sessions) {
				yield* scheduler.schedule("full");
				yield* scheduler.settle;
			}
		});
		yield* settle;
		const features = yield* makeFeatures(registry, watch(registry, yield* makeDocumentMemory()), outside);
		const drop = (folder: string) =>
			Effect.gen(function* () {
				failing.add(folder);
				yield* registry.refreshFolder(folder);
				assert.deepStrictEqual(yield* registry.failed, [folder], "control");
				yield* settle;
			});
		return { ...features, registry, drop };
	});
type Started = Effect.Success<ReturnType<typeof start>>;

/** The refusal of `command`, which must be of a read-only bundle and send nothing. */
const refusedBy = (started: Started, command: Effect.Effect<unknown, LspError>) =>
	Effect.gen(function* () {
		const sent = started.applied.length;
		const refused = yield* Effect.flip(command);
		assert.strictEqual((refused.data as RefusalData | undefined)?._tag, "BundleReadOnly");
		assert.lengthOf(started.applied, sent);
		return refused.message;
	});
/** Every action on `file` is disabled for one reason, which is answered. */
const disabledReason = (started: Started, file: string, diagnostics: ReadonlyArray<unknown> = []) =>
	Effect.map(started.actions(file, diagnostics), (actions) => {
		assert.isNotEmpty(actions);
		const [reason, ...others] = new Set(actions.map(({ disabled }) => disabled?.reason));
		assert.deepStrictEqual(others, []);
		assert.isTrue(actions.every(({ edit, command }) => edit === undefined && command === undefined));
		return reason;
	});
const isWritable = (started: Started, file: string) =>
	Effect.gen(function* () {
		const sent = started.applied.length;
		assert.deepStrictEqual(yield* started.setStatus(file), { applied: true });
		assert.lengthOf(started.applied, sent + 1);
		const actions = yield* started.actions(file);
		assert.isTrue(actions.some(({ disabled }) => disabled === undefined));
	});

const FROM_K = 'It comes from checkout "kb".';
/** What is said of `okf` itself, which `a`'s own config names: `a` is a code repository, and that is the first reason. */
const FROM_CODE = "It belongs to a code repository";

describe("a read-only bundle of one folder that lies inside a bundle of another", () => {
	for (const order of [
		["a", "b"],
		["b", "a"],
	]) {
		for (const fails of [false, true]) {
			const title = `(folders ${order.join(" ")}, the folder that mounts it ${fails ? "does not load" : "loads"})`;
			const nested = Effect.gen(function* () {
				const at = yield* makeWorkspace(OWN, MOUNT);
				const started = yield* start(order.map(at));
				if (fails) yield* started.drop(at("b"));
				return { ...started, at };
			});

			it.live(`has its files read-only through the outer bundle, and no other file ${title}`, () =>
				Effect.gen(function* () {
					const started = yield* nested;
					const { at } = started;
					const file = at("a/okf/infra/one.md");
					for (const reason of [
						yield* refusedBy(started, started.setStatus(file)),
						yield* disabledReason(started, file),
					]) {
						assert.include(reason, FROM_K);
						assert[fails ? "include" : "notInclude"](reason, `workspace folder ${at("b")} does not load`);
					}
					yield* isWritable(started, at("a/okf/top.md"));
					yield* isWritable(started, at("a/okf/infra-2/two.md"));
				}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
			);

			it.live(`stops a migration of the outer bundle that would write into it, and no other ${title}`, () =>
				Effect.gen(function* () {
					const started = yield* nested;
					const { at } = started;
					const outer = at("a/okf/top.md");
					const inner = at("a/okf/infra/one.md");
					const text = yield* Effect.promise(() => readFile(inner, "utf8"));
					yield* Effect.promise(() => writeFile(inner, text.replace("Text.", "See [top](top.md).")));
					assert.include(yield* refusedBy(started, started.migrate(outer)), FROM_K);
					yield* Effect.promise(() => writeFile(inner, text));
					assert.deepStrictEqual(yield* started.migrate(outer), { applied: true }, "nothing of it to fix");
				}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
			);

			it.live(`frees its files when the folder that mounts it is closed ${title}`, () =>
				Effect.gen(function* () {
					const started = yield* nested;
					const { at } = started;
					yield* started.registry.removeFolders([at("b")]);
					yield* isWritable(started, at("a/okf/infra/one.md"));
				}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
			);

			it.live(`holds a file that the outer folder reaches through a link ${title}`, () =>
				Effect.gen(function* () {
					const at = yield* makeWorkspace(OWN, MOUNT);
					const started = yield* start(order.map((folder) => at(folder === "a" ? "la" : folder)));
					if (fails) yield* started.drop(at("b"));
					const file = at("la/okf/infra/one.md");
					assert.include(yield* refusedBy(started, started.setStatus(file)), FROM_K);
					assert.include(yield* disabledReason(started, file), FROM_K);
					yield* isWritable(started, at("la/okf/infra-2/two.md"));
				}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
			);

			for (const [says, outer, a, b] of [
				["around it", true, OWN.replace("okf", "okf/infra"), mounting("../a", "okf")],
				["inside it", false, OWN, MOUNT],
			] as const) {
				it.live(
					`the row and the session of a bundle with a read-only one ${says} say what a command on its files answers ${title}`,
					() =>
						Effect.gen(function* () {
							const at = yield* makeWorkspace(a, b);
							const started = yield* start(order.map(at));
							if (fails) yield* started.drop(at("b"));
							const [root, file] = outer
								? [at("a/okf/infra"), at("a/okf/infra/one.md")]
								: [at("a/okf"), at("a/okf/top.md")];
							const said = Effect.gen(function* () {
								const row = (yield* started.rows).find((bundle) => bundle.root === root);
								const handle = (yield* started.registry.sessions).find(({ bundleRoot }) => bundleRoot === root);
								assert.strictEqual(handle?.access, row?.access);
								assert.deepStrictEqual([handle?.own, row?.own], [true, true]);
								return { access: row?.access, reason: row?.readOnlyReason };
							});
							if (!outer) {
								assert.deepStrictEqual(yield* said, { access: "read-write", reason: undefined });
								return yield* isWritable(started, file);
							}
							const reason = yield* refusedBy(started, started.setStatus(file));
							assert.deepStrictEqual(yield* said, { access: "read", reason });
							yield* started.registry.removeFolders([at("b")]);
							assert.deepStrictEqual(yield* said, { access: "read-write", reason: undefined });
						}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
				);
			}

			it.live(`the other way round, a read-only bundle holds one of another folder inside it ${title}`, () =>
				Effect.gen(function* () {
					const at = yield* makeWorkspace(OWN.replace("okf", "okf/infra"), mounting("../a", "okf"));
					const started = yield* start(order.map(at));
					if (fails) yield* started.drop(at("b"));
					const file = at("a/okf/infra/one.md");
					assert.include(yield* refusedBy(started, started.setStatus(file)), FROM_CODE);
					assert.include(yield* disabledReason(started, file), FROM_CODE);
					yield* started.registry.removeFolders([at("b")]);
					yield* isWritable(started, file);
				}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
			);
		}
	}

	for (const fails of [false, true]) {
		it.live(
			`has its files read-only when the folder that mounts it is the nearest one and ${fails ? "does not load" : "loads"}`,
			() =>
				Effect.gen(function* () {
					const at = yield* makeWorkspace(OWN, NO_MOUNT);
					yield* Effect.promise(() =>
						writeFile(at("a/okf/.okfit.toml"), '[bundles.infra]\npath = "infra"\nprofile = "none"\naccess = "read"\n'),
					);
					const started = yield* start([at("a"), at("a/okf")]);
					if (fails) yield* started.drop(at("a/okf"));
					const file = at("a/okf/infra/one.md");
					const refused = yield* Effect.flip(started.setStatus(file));
					assert.strictEqual(
						(refused.data as RefusalData | undefined)?._tag,
						fails ? "ConfigInvalid" : "BundleReadOnly",
					);
					assert.deepStrictEqual(started.applied, []);
					assert.include(yield* disabledReason(started, file), "under [bundles.infra]");
				}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
		);
	}

	for (const fails of [false, true]) {
		it.live(
			`has a link to one of its files read-only, and no other link (the folder that mounts it ${fails ? "does not load" : "loads"})`,
			() =>
				Effect.gen(function* () {
					const at = yield* makeWorkspace(OWN, MOUNT);
					yield* Effect.promise(async () => {
						await symlink("infra/one.md", at("a/okf/alias.md"));
						await symlink("infra-2/two.md", at("a/okf/alias-2.md"));
					});
					const started = yield* start([at("a"), at("b")]);
					if (fails) yield* started.drop(at("b"));
					const alias = at("a/okf/alias.md");
					assert.include(yield* refusedBy(started, started.setStatus(alias)), FROM_K);
					assert.include(yield* disabledReason(started, alias), FROM_K);
					yield* isWritable(started, at("a/okf/alias-2.md"));
				}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
		);
	}

	it.live("has a link to one of its files read-only when its own config makes it so", () =>
		Effect.gen(function* () {
			const at = yield* makeWorkspace(NO_MOUNT, NO_MOUNT);
			yield* Effect.promise(async () => {
				await writeFile(at("a/okf/infra/okfit.toml"), '[bundle]\naccess = "read"\nprofile = "none"\n');
				await symlink("infra/one.md", at("a/okf/alias.md"));
				await writeFile(at(".okfit.toml"), mounting("a", "okf").replace('"read"', '"read-write"'));
			});
			const started = yield* start([at("")]);
			yield* refusedBy(started, started.setStatus(at("a/okf/infra/one.md")));
			yield* refusedBy(started, started.setStatus(at("a/okf/alias.md")));
			yield* isWritable(started, at("a/okf/top.md"));
		}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
	);

	it.live("answers for a dangling link, a link loop and a file that is not there yet", () =>
		Effect.gen(function* () {
			const at = yield* makeWorkspace(OWN, MOUNT);
			yield* Effect.promise(async () => {
				await symlink("nowhere/x.md", at("a/okf/dangling.md"));
				await symlink("loop.md", at("a/okf/loop.md"));
			});
			const { registry } = yield* start([at("a"), at("b")]);
			const reasonOf = (file: string) =>
				Effect.flatMap(registry.sessionAt(at(file)), (handle) =>
					heldReason(registry, Option.getOrUndefined(handle), at(file)),
				);
			for (const file of ["dangling.md", "loop.md", "new.md", "new/new.md"])
				assert.isUndefined(yield* reasonOf(`a/okf/${file}`), file);
			assert.include(yield* reasonOf("a/okf/infra/new/new.md"), FROM_K);
		}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
	);

	it.live("has its files read-only for the actions of a document that no bundle holds while its folder fails", () =>
		Effect.gen(function* () {
			const at = yield* makeWorkspace(OWN.replace('"okf"', '"okf/infra-2"'), MOUNT);
			const file = at("a/okf/infra/one.md");
			const text = concept("Text.");
			const document = { file: "okf/infra/one.md", path: file, text, version: 1, findingsIn: () => Effect.succeed([]) };
			const started = yield* start([at("a"), at("b")], undefined, {
				at: (path: string) => Effect.succeed(path === file ? Option.some(document) : Option.none()),
			} as unknown as RepositoryDocuments);
			yield* started.drop(at("b"));
			assert.isTrue(Option.isNone(yield* started.registry.sessionAt(file)), "control");
			const finding = {
				range: { start: { line: 10, character: 0 }, end: { line: 10, character: 4 } },
				code: "reference-missing",
				message: "m",
			};
			assert.include(yield* disabledReason(started, file, [finding]), FROM_K);
			yield* started.registry.removeFolders([at("b")]);
			const [free] = yield* started.actions(file, [finding]);
			assert.isDefined(free?.edit, "control");
		}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
	);

	it.live("refuses a command that is running when a folder begins to mount it", () =>
		Effect.gen(function* () {
			const at = yield* makeWorkspace(OWN, NO_MOUNT);
			let narrowed = false;
			const started = yield* start([at("a"), at("b")], (registry, documents) => ({
				...documents,
				get: (path) =>
					Effect.gen(function* () {
						if (!narrowed) {
							narrowed = true;
							yield* Effect.promise(() => writeFile(at("b/.okfit.toml"), MOUNT));
							yield* registry.configChanged([at("b/.okfit.toml")]);
						}
						return yield* documents.get(path);
					}),
			}));
			assert.include(yield* refusedBy(started, started.setStatus(at("a/okf/infra/one.md"))), FROM_K);
			assert.isTrue(narrowed, "the mount must come while the command runs");
		}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
	);
});

describe("a bundle that two folders spell in another letter case", () => {
	for (const order of [
		["a", "b"],
		["b", "a"],
	]) {
		for (const fails of [false, true]) {
			it.live(
				`is one bundle on a disk that finds a name in any case, and two on one that does not (folders ${order.join(" ")}, the folder that mounts it ${fails ? "does not load" : "loads"})`,
				() =>
					Effect.gen(function* () {
						const at = yield* makeWorkspace(OWN, mounting("../A", "okf"));
						const isOne = yield* Effect.promise(() =>
							stat(at("A")).then(
								() => true,
								() => false,
							),
						);
						// Where `A` is another directory it is made, so that the mount is there on either disk.
						if (!isOne) yield* Effect.promise(() => cp(at("a"), at("A"), { recursive: true }));
						const started = yield* start(order.map(at));
						if (fails) yield* started.drop(at("b"));
						const handle = Option.getOrThrow(yield* started.registry.sessionAt(at("a/okf/top.md")));
						assert.deepStrictEqual([handle.access, handle.own], isOne ? ["read", false] : ["read-write", true]);
						const row = (yield* started.rows).find(({ root }) => root === at("a/okf"));
						assert.deepStrictEqual([row?.access, row?.own], [handle.access, handle.own]);
						const file = at("a/okf/top.md");
						if (!isOne) return yield* isWritable(started, file);
						assert.include(yield* refusedBy(started, started.setStatus(file)), FROM_CODE);
						assert.include(yield* disabledReason(started, file), FROM_CODE);
						assert.include(row?.readOnlyReason, FROM_CODE);
						yield* started.registry.removeFolders([at("b")]);
						yield* isWritable(started, file);
					}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
			);
		}
	}

	it.live("stays read-only while the disk does not say where the mounted directory is", () => {
		const broken = new Set<string>();
		let refused = 0;
		return Effect.gen(function* () {
			const at = yield* makeWorkspace(OWN, mounting("../A", "okf"));
			const isOne = yield* Effect.promise(() =>
				stat(at("A")).then(
					() => true,
					() => false,
				),
			);
			if (!isOne) yield* Effect.promise(() => cp(at("a"), at("A"), { recursive: true }));
			const started = yield* start([at("a"), at("b")]);
			const file = at("a/okf/top.md");
			for (const failing of [[], [at("A/okf")], [at("A")]]) {
				broken.clear();
				for (const path of failing) broken.add(path);
				refused = 0;
				if (isOne) assert.include(yield* refusedBy(started, started.setStatus(file)), FROM_CODE);
				else yield* isWritable(started, file);
				assert.strictEqual(refused > 0, failing.length > 0, "control: the disk was asked");
			}
		}).pipe(
			Effect.updateService(FileSystem.FileSystem, (fs) => ({
				...fs,
				stat: (path) =>
					Effect.suspend(() => {
						if (!broken.has(path)) return fs.stat(path);
						refused++;
						return Effect.fail(
							PlatformError.systemError({ _tag: "Unknown", module: "FileSystem", method: "stat", description: "EIO" }),
						);
					}),
			})),
			Effect.scoped,
			Effect.provide(testPlatformWithIdentity()),
		);
	});

	it.live("holds a file of a nested bundle that is spelled in another case", () =>
		Effect.gen(function* () {
			const at = yield* makeWorkspace(OWN, mounting("../a/OKF", "infra"));
			const isOne = yield* Effect.promise(() =>
				stat(at("a/OKF")).then(
					() => true,
					() => false,
				),
			);
			if (!isOne) yield* Effect.promise(() => cp(at("a/okf"), at("a/OKF"), { recursive: true }));
			const started = yield* start([at("a"), at("b")]);
			const file = at("a/okf/infra/one.md");
			if (isOne) assert.include(yield* refusedBy(started, started.setStatus(file)), FROM_K);
			else yield* isWritable(started, file);
			yield* isWritable(started, at("a/okf/infra-2/two.md"));
		}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
	);
});
