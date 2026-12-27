import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { Effect } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import type { BundlesResult } from "../../src/features/bundles.js";
import { BUNDLES_REQUEST } from "../../src/features/bundles.js";
import type { BundleChangedParams, ConceptsResult } from "../../src/features/concepts.js";
import { BUNDLE_CHANGED_NOTIFICATION, CONCEPTS_REQUEST } from "../../src/features/concepts.js";
import type { CodeAction, Hover, LspDiagnostic } from "../../src/protocol/types.js";
import type { Published } from "../utils/harness.js";
import { notify, request } from "../utils/harness.js";
import type { SetHarness } from "../utils/setHarness.js";
import { makeSetHarnessWith } from "../utils/setHarness.js";

const FROM_CHECKOUT = "What the checkout calls a decision";
const INFRA = "mounts/knowledge/infra";
const CONCEPT = `${INFRA}/decisions/shared.md`;
const PROJECT = ".config/okfit.toml";
const NOTES = "mounts/notes/okfit.toml";
/** The root config of a checkout that says which directories hold a bundle. */
const discovering = (directories: string) => `[bundle_set]\ndiscover = ["${directories}/okfit.toml"]\n`;
const ORDERS = [
	["", "mounts/knowledge"],
	["mounts/knowledge", ""],
] as const;

/** Makes the checkout `mounts/knowledge` a project of its own, whose own bundle is the `infra` the outer project mounts. */
const ownProject = (root: string) =>
	Effect.promise(() =>
		writeFile(
			join(root, "mounts/knowledge/.okfit.toml"),
			`[bundle]\npath = "infra"\nprofile = "none"\n\n[types.Decision]\ndescription = "${FROM_CHECKOUT}"\n`,
		),
	);

/**
 * A window that holds a project and, as a folder of its own, a checkout the project mounts. The two folders disagree on
 * whose bundle `infra` is, and share its one session: a client that asks again after each change must come to rest.
 */
describe("a bundle that is one folder's own and another folder's mount", () => {
	for (const folders of ORDERS) {
		it.live(
			`settles after its first load, whatever is asked again (folders ${JSON.stringify(folders)})`,
			() =>
				Effect.gen(function* () {
					const h = yield* makeSetHarnessWith({ folders, prepare: ownProject });
					const rounds: Array<ReadonlyArray<readonly [string, boolean, string]>> = [];
					for (let round = 0; round < 5; round++) {
						const { bundles } = yield* request<ConceptsResult>(h.client, CONCEPTS_REQUEST, {});
						rounds.push(bundles.map(({ name, own, access }) => [name, own, access] as const));
						yield* request<BundlesResult>(h.client, BUNDLES_REQUEST, {});
					}
					// `shutdown` answers once every scheduled revalidate has run, so the count is final.
					yield* request(h.client, "shutdown", undefined);
					const changes = (yield* h.pollNotifications)
						.filter((notification) => notification.method === BUNDLE_CHANGED_NOTIFICATION)
						.map((notification) => notification.params as BundleChangedParams);
					assert.sameDeepMembers(
						changes,
						["okf", "mounts/knowledge/infra", "mounts/notes/api"].map((root) => ({
							rootUri: h.uriOf(root),
							reason: "revalidated" as const,
						})),
					);
					// The narrowest of what the folders say, like the access: another repository's text is never taken as the user's own.
					for (const round of rounds) {
						assert.sameDeepMembers(
							[...round],
							[
								["infra", false, "read"],
								["api", false, "read-write"],
								["okf", true, "read-write"],
							],
						);
					}
				}).pipe(Effect.scoped),
			30_000,
		);
	}

	/** The checkout's description of a decision, or whatever else the hover on the concept's type says. */
	const typeHover = (h: SetHarness) =>
		Effect.map(
			request<Hover | null>(h.client, "textDocument/hover", {
				textDocument: { uri: h.uriOf(CONCEPT) },
				position: { line: 1, character: 8 },
			}),
			(hover) => (JSON.stringify(hover?.contents ?? null).includes(FROM_CHECKOUT) ? "checkout" : "project"),
		);

	const load = (h: SetHarness) =>
		Effect.gen(function* () {
			const { bundles } = yield* request<ConceptsResult>(h.client, CONCEPTS_REQUEST, {});
			return bundles.map(({ name, own, access }) => [name, own, access] as const);
		});

	/** The changes of `INFRA` sent so far, taken off the queue; `shutdown` first, so that nothing is still to come. */
	const infraChanges = (h: SetHarness) =>
		Effect.gen(function* () {
			yield* request(h.client, "shutdown", undefined);
			return (yield* h.pollNotifications)
				.filter((notification) => notification.method === BUNDLE_CHANGED_NOTIFICATION)
				.map((notification) => notification.params as BundleChangedParams)
				.filter((change) => change.rootUri === h.uriOf(INFRA))
				.map((change) => change.reason);
		});

	for (const folders of ORDERS) {
		const order = JSON.stringify(folders);

		it.live(
			`takes the checkout's own config, before and after the project stops mounting it (folders ${order})`,
			() =>
				Effect.gen(function* () {
					const h = yield* makeSetHarnessWith({ folders, prepare: ownProject });
					yield* load(h);
					assert.strictEqual(yield* typeHover(h), "checkout");
					yield* h.pollNotifications;

					yield* Effect.promise(() =>
						writeFile(join(h.root, ".config/okfit.toml"), '[bundle]\npath = "okf"\nprofile = "none"\n'),
					);
					yield* h.watch(".config/okfit.toml");
					yield* h.loaded(INFRA);
					assert.strictEqual(yield* typeHover(h), "checkout");
					assert.sameDeepMembers(yield* load(h), [
						["infra", true, "read-write"],
						["okf", true, "read-write"],
					]);
					// A config event also revalidates every session, so there can be one more than `loaded` took; never a drop.
					assert.notInclude(yield* infraChanges(h), "dropped");
				}).pipe(Effect.scoped),
			30_000,
		);

		it.live(
			`goes back to the project's view when the checkout's folder is closed, and to its own when the project's is (folders ${order})`,
			() =>
				Effect.gen(function* () {
					const h = yield* makeSetHarnessWith({ folders, prepare: ownProject });
					const change = (added: ReadonlyArray<string>, removed: ReadonlyArray<string>) => {
						const of = (relative: string) => ({ uri: LspUri.fromPath(join(h.root, relative), URI_OPTIONS), name: "x" });
						return notify(h.client, "workspace/didChangeWorkspaceFolders", {
							event: { added: added.map(of), removed: removed.map(of) },
						});
					};
					yield* load(h);
					yield* h.pollNotifications;
					yield* change([], ["mounts/knowledge"]);
					yield* h.loaded(INFRA);
					assert.strictEqual(yield* typeHover(h), "project");

					yield* change(["mounts/knowledge"], []);
					yield* load(h);
					yield* h.loaded(INFRA);
					assert.strictEqual(yield* typeHover(h), "checkout");

					yield* change([], [""]);
					yield* h.loaded(INFRA);
					assert.strictEqual(yield* typeHover(h), "checkout");
					assert.deepStrictEqual(yield* load(h), [["infra", true, "read-write"]]);
					assert.deepStrictEqual(yield* infraChanges(h), []);
				}).pipe(Effect.scoped),
			30_000,
		);

		it.live(
			`gives one reason why it is read-only, the project's, wherever it is asked (folders ${order})`,
			() =>
				Effect.gen(function* () {
					const h = yield* makeSetHarnessWith({
						folders,
						prepare: ownProject,
						clientCapabilities: { textDocument: { codeAction: { disabledSupport: true } } },
					});
					yield* load(h);
					const { bundles } = yield* request<BundlesResult>(h.client, BUNDLES_REQUEST, {});
					const reason = bundles.find((bundle) => bundle.rootUri === h.uriOf(INFRA))?.readOnlyReason;
					assert.include(reason ?? "", "It belongs to a code repository");

					const uri = h.uriOf(CONCEPT);
					const refused = yield* Effect.tryPromise({
						try: () =>
							h.client.sendRequest("workspace/executeCommand", {
								command: "okfit.lsp.setStatus",
								arguments: [uri, "draft"],
							}),
						catch: (error) => (error as Error).message,
					}).pipe(Effect.flip);
					assert.strictEqual(refused, reason);

					const actions = yield* request<ReadonlyArray<CodeAction>>(h.client, "textDocument/codeAction", {
						textDocument: { uri },
						range: { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } },
						context: {
							diagnostics: [
								{
									range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
									message: "x",
									data: { source: "migrate", fix: "okf-version" },
								},
							],
						},
					});
					assert.deepStrictEqual(
						actions.map((action) => action.disabled?.reason),
						[reason, reason, reason],
					);
				}).pipe(Effect.scoped),
			30_000,
		);
	}

	for (const folders of ORDERS) {
		it.live(
			`stays read-only everywhere while the project's config does not load, and says so (folders ${JSON.stringify(folders)})`,
			() =>
				Effect.gen(function* () {
					const h = yield* makeSetHarnessWith({
						folders,
						prepare: (root) =>
							Effect.andThen(
								ownProject(root),
								Effect.promise(async () => {
									// The checkout "notes" says itself what it holds, so its config can make the project's set impossible.
									const text = await readFile(join(root, PROJECT), "utf8");
									await writeFile(join(root, PROJECT), text.replace('bundles = ["api", "broken"]\n', ""));
									await writeFile(join(root, NOTES), discovering("api"));
									await mkdir(join(root, "mounts/notes/okf"));
									for (const name of ["api", "okf"]) {
										await writeFile(join(root, "mounts/notes", name, "okfit.toml"), '[bundle]\nprofile = "none"\n');
									}
									await writeFile(join(root, "mounts/notes/okf/index.md"), "# Notes\n");
								}),
							),
						clientCapabilities: { textDocument: { codeAction: { disabledSupport: true } } },
					});
					yield* load(h);
					const good = yield* h.read(PROJECT);
					const infra = Effect.map(request<BundlesResult>(h.client, BUNDLES_REQUEST, {}), ({ bundles }) =>
						bundles.find((bundle) => bundle.rootUri === h.uriOf(INFRA)),
					);
					const setStatus = Effect.tryPromise({
						try: () =>
							h.client.sendRequest("workspace/executeCommand", {
								command: "okfit.lsp.setStatus",
								arguments: [h.uriOf(CONCEPT), "draft"],
							}),
						catch: (error) => (error as Error).message,
					});
					const access = Effect.map(load(h), (bundles) => bundles.find(([name]) => name === "infra"));

					// A config that is refused alone leaves the last good set. The folder fails when a checkout no longer fits that set either.
					yield* Effect.promise(() =>
						writeFile(join(h.root, PROJECT), '[bundle]\npath = "okf"\n\n[bundles.other]\npath = "okf"\n'),
					);
					yield* Effect.promise(() => writeFile(join(h.root, NOTES), discovering("*")));
					yield* h.watch(PROJECT, NOTES);
					const row = yield* infra;
					assert.deepStrictEqual(yield* access, ["infra", false, "read"]);
					assert.deepStrictEqual([row?.own, row?.access], [false, "read"]);
					assert.include(row?.readOnlyReason, "It belongs to a code repository");
					assert.include(row?.readOnlyReason, `The config of the workspace folder ${h.root} does not load`);
					assert.strictEqual(yield* Effect.flip(setStatus), row?.readOnlyReason);
					const actions = yield* request<ReadonlyArray<CodeAction>>(h.client, "textDocument/codeAction", {
						textDocument: { uri: h.uriOf(CONCEPT) },
						range: { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } },
						context: { diagnostics: [] },
					});
					assert.isAbove(actions.length, 0);
					for (const { disabled } of actions) assert.strictEqual(disabled?.reason, row?.readOnlyReason);

					// It loads again and mounts the bundle read-write, and the checkout names it as no bundle of its own any more, so it
					// is no code repository: the limit is gone.
					const own = "mounts/knowledge/.okfit.toml";
					yield* Effect.promise(() =>
						writeFile(join(h.root, own), '[bundles.infra]\npath = "infra"\nprofile = "none"\n'),
					);
					yield* Effect.promise(() => writeFile(join(h.root, NOTES), discovering("api")));
					yield* Effect.promise(() =>
						writeFile(join(h.root, PROJECT), good.replace('access = "read"\n', 'access = "read-write"\n')),
					);
					yield* h.watch(PROJECT, NOTES, own);
					const free = yield* infra;
					assert.deepStrictEqual([free?.access, free?.readOnlyReason], ["read-write", undefined]);
					assert.deepStrictEqual(yield* access, ["infra", false, "read-write"]);
				}).pipe(Effect.scoped),
			30_000,
		);
	}

	for (const folders of ORDERS) {
		it.live(
			`stays read-only when its own config breaks, which makes the project's mount invalid (folders ${JSON.stringify(folders)})`,
			() =>
				Effect.gen(function* () {
					const h = yield* makeSetHarnessWith({
						folders,
						prepare: (root) =>
							Effect.andThen(
								ownProject(root),
								Effect.promise(() => writeFile(join(root, INFRA, "okfit.toml"), "[bundle\n")),
							),
					});
					assert.deepStrictEqual(
						(yield* load(h)).find(([name]) => name === "infra"),
						["infra", false, "read"],
					);
					const { bundles } = yield* request<BundlesResult>(h.client, BUNDLES_REQUEST, {});
					const row = bundles.find((bundle) => bundle.rootUri === h.uriOf(INFRA));
					assert.deepStrictEqual([row?.state, row?.own, row?.access], ["present", false, "read"]);
					assert.include(row?.readOnlyReason, "It belongs to a code repository");
					const refused = yield* Effect.tryPromise({
						try: () =>
							h.client.sendRequest("workspace/executeCommand", {
								command: "okfit.lsp.setStatus",
								arguments: [h.uriOf(CONCEPT), "draft"],
							}),
						catch: (error) => (error as Error).message,
					}).pipe(Effect.flip);
					assert.strictEqual(refused, row?.readOnlyReason);
					assert.deepStrictEqual(
						h.serverRequests.filter(({ method }) => method === "workspace/applyEdit"),
						[],
					);
				}).pipe(Effect.scoped),
			30_000,
		);
	}

	/** The two ways the bundle's own config stops being readable for the project that mounts it. */
	const BREAKS = [
		["does not parse", (file: string, _root: string) => writeFile(file, "[bundle\n")],
		[
			"becomes a link out of the checkout",
			async (file: string, root: string) => {
				await writeFile(join(root, "elsewhere.toml"), '[bundle]\nprofile = "none"\n');
				await rm(file);
				await symlink(join(root, "elsewhere.toml"), file);
			},
		],
	] as const;
	for (const folders of [...ORDERS, [""]]) {
		for (const [how, breaks] of BREAKS) {
			for (const when of ["before", "after"] as const) {
				it.live(
					`is not written once its own config, which made it read-only, ${how} ${when} the start (folders ${JSON.stringify(folders)})`,
					() =>
						Effect.gen(function* () {
							const config = `${INFRA}/okfit.toml`;
							const h = yield* makeSetHarnessWith({
								folders,
								prepare: (root) =>
									Effect.andThen(
										ownProject(root),
										Effect.promise(async () => {
											const text = await readFile(join(root, PROJECT), "utf8");
											await writeFile(
												join(root, PROJECT),
												text.replace('access = "read"\n', 'access = "read-write"\n'),
											);
											await writeFile(join(root, config), '[bundle]\naccess = "read"\nprofile = "none"\n');
											if (when === "before") await breaks(join(root, config), root);
										}),
									),
							});
							yield* load(h);
							const setStatus = Effect.tryPromise({
								try: () =>
									h.client.sendRequest("workspace/executeCommand", {
										command: "okfit.lsp.setStatus",
										arguments: [h.uriOf(CONCEPT), "draft"],
									}),
								catch: (error) => error as { readonly message: string; readonly data: { readonly _tag: string } },
							}).pipe(Effect.flip);
							if (when === "after") {
								const before = yield* setStatus;
								assert.include(before.message, 'Its own okfit.toml sets access = "read"', "control");
								yield* Effect.promise(() => breaks(join(h.root, config), h.root));
								yield* h.watch(config);
							}
							for (let round = 0; round < 3; round++) {
								const refused = yield* setStatus;
								const { bundles } = yield* request<BundlesResult>(h.client, BUNDLES_REQUEST, {});
								const row = bundles.find((bundle) => bundle.rootUri === h.uriOf(INFRA));
								assert.strictEqual(row?.access, "read");
								// Text that broke after the start leaves the last good config in force, which says it is read-only.
								const said =
									when === "after" && how === "does not parse"
										? 'Its own okfit.toml sets access = "read"'
										: "Its own okfit.toml could not be read";
								assert.include(row?.readOnlyReason, said);
								assert.notInclude(row?.readOnlyReason, "checkout");
								// The project alone does not serve a bundle whose config it cannot read, so there is none to write.
								if (row?.state === "invalid") assert.strictEqual(refused.data._tag, "BundleInvalid");
								else assert.strictEqual(refused.message, row?.readOnlyReason);
							}
							assert.deepStrictEqual(
								h.serverRequests.filter(({ method }) => method === "workspace/applyEdit"),
								[],
							);
						}).pipe(Effect.scoped),
					30_000,
				);
			}
		}
	}

	it.live(
		"has the same okfit/bundles rows in either order, there or not",
		() =>
			Effect.gen(function* () {
				const rowsOf = (folders: ReadonlyArray<string>, missing: boolean) =>
					Effect.gen(function* () {
						const h = yield* makeSetHarnessWith({
							folders,
							prepare: (root) =>
								Effect.andThen(
									ownProject(root),
									missing ? Effect.promise(() => rm(join(root, INFRA), { recursive: true })) : Effect.void,
								),
						});
						const { bundles } = yield* request<BundlesResult>(h.client, BUNDLES_REQUEST, {});
						return bundles
							.map((row) => JSON.parse(JSON.stringify(row).replaceAll(h.root, "ROOT")) as Record<string, unknown>)
							.sort((a, b) => (String(a.root) < String(b.root) ? -1 : 1));
					});
				for (const missing of [false, true]) {
					const [one, other] = [yield* rowsOf(ORDERS[0], missing), yield* rowsOf(ORDERS[1], missing)];
					assert.deepStrictEqual(other, one);
					assert.deepInclude(
						one.find((row) => row.name === "infra"),
						{ own: false, access: "read", state: missing ? "not-mounted" : "present" },
					);
				}
			}).pipe(Effect.scoped),
		60_000,
	);

	for (const folders of [
		["mounts", "mounts/notes"],
		["mounts/notes", "mounts"],
	]) {
		it.live(
			`is validated by the config of the first folder of the workspace when it is the own bundle of two (folders ${JSON.stringify(folders)})`,
			() =>
				Effect.gen(function* () {
					const own = (root: string, folder: string, path: string, severity: string) =>
						Effect.promise(() =>
							writeFile(
								join(root, folder, ".okfit.toml"),
								`[bundle]\npath = "${path}"\nprofile = "none"\n\n[types.Other]\ndescription = "x"\n\n[lint]\nunknown_type = "${severity}"\n`,
							),
						);
					const h = yield* makeSetHarnessWith({
						folders,
						prepare: (root) =>
							Effect.andThen(own(root, "mounts", "notes/api", "warn"), own(root, "mounts/notes", "api", "error")),
					});
					const file = "mounts/notes/api/decisions/shared.md";
					// Opening the file resolves the nearer folder first, whichever comes first in the workspace.
					yield* h.open(file);
					yield* request(h.client, "shutdown", undefined);
					const published = (yield* h.pollNotifications)
						.filter((notification) => notification.method === "textDocument/publishDiagnostics")
						.map(
							(notification) =>
								notification.params as { readonly uri: string; readonly diagnostics: ReadonlyArray<LspDiagnostic> },
						)
						.filter((params) => params.uri === h.uriOf(file));
					const [warning, error] = [2, 1] as const;
					assert.deepStrictEqual(
						published
							.at(-1)
							?.diagnostics.filter((diagnostic) => diagnostic.code === "unknown-type")
							.map((diagnostic) => diagnostic.severity),
						[folders[0] === "mounts" ? warning : error],
					);
				}).pipe(Effect.scoped),
			30_000,
		);
	}

	/** The last diagnostics published for `file`, once nothing is still to come. */
	const finalDiagnostics = (h: SetHarness, file: string) =>
		Effect.gen(function* () {
			yield* request(h.client, "shutdown", undefined);
			return (yield* h.pollPublished).filter((published) => published.uri === h.uriOf(file)).at(-1)?.diagnostics ?? [];
		});

	for (const folders of ORDERS) {
		it.live(
			`has one view, hover and diagnostics alike, when a config edit makes a mounted bundle the checkout's own (folders ${JSON.stringify(folders)})`,
			() =>
				Effect.gen(function* () {
					const config = "mounts/knowledge/okfit.toml";
					const write = (root: string, text: string) => Effect.promise(() => writeFile(join(root, config), text));
					const h = yield* makeSetHarnessWith({
						folders,
						prepare: (root) =>
							Effect.andThen(
								Effect.promise(() => mkdir(join(root, "mounts/knowledge/elsewhere"))),
								write(root, '[bundle]\npath = "elsewhere"\nprofile = "none"\n'),
							),
					});
					yield* load(h);
					assert.strictEqual(yield* typeHover(h), "project");
					yield* h.pollNotifications;

					yield* write(
						h.root,
						`[bundle]\npath = "infra"\nprofile = "none"\n\n[types.Decision]\ndescription = "${FROM_CHECKOUT}"\nrequired = ["owner"]\n`,
					);
					yield* h.watch(config);
					yield* h.loaded(INFRA);
					// No request has resolved the folders since the edit.
					assert.strictEqual(yield* typeHover(h), "checkout");
					assert.include(
						(yield* finalDiagnostics(h, CONCEPT)).map(({ code }) => code),
						"required-key-missing",
					);
				}).pipe(Effect.scoped),
			30_000,
		);
	}

	for (const [first, last] of [
		["", "mounts"],
		["mounts", ""],
	] as const) {
		it.live(
			`reads references as the folder that is left does once the deciding one is closed (closed "${first}")`,
			() =>
				Effect.gen(function* () {
					const file = "mounts/notes/api/endpoints/orders.md";
					const h = yield* makeSetHarnessWith({
						folders: [first, last],
						// The same bundle with the same settings, but this folder does not mount the repository "shared:" is in.
						prepare: (root) =>
							Effect.promise(() =>
								writeFile(
									join(root, "mounts/okfit.toml"),
									'[checkouts.notes]\nrepo = "acme/notes"\npath = "notes"\nkind = "path"\naccess = "read-write"\nbundles = ["api"]\n',
								),
							),
					});
					const shared = (diagnostics: Published["diagnostics"]) =>
						diagnostics.filter(({ message }) => message.includes('"shared:metrics/nope.md"')).map(({ code }) => code);
					const [mounted, absent] = ["reference-missing", "reference-not-mounted"];
					yield* load(h);
					yield* h.pollNotifications;
					yield* h.open(file);
					yield* h.loaded("mounts/notes/api");
					const before = (yield* h.pollPublished).filter((published) => published.uri === h.uriOf(file)).at(-1);
					assert.deepStrictEqual(shared(before?.diagnostics ?? []), [first === "" ? mounted : absent], "control");
					yield* notify(h.client, "workspace/didChangeWorkspaceFolders", {
						event: { added: [], removed: [{ uri: LspUri.fromPath(join(h.root, first), URI_OPTIONS), name: "x" }] },
					});
					assert.deepStrictEqual(shared(yield* finalDiagnostics(h, file)), [last === "" ? mounted : absent]);
				}).pipe(Effect.scoped),
			30_000,
		);
	}
});
