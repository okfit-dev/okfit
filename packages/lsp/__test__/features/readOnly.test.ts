import { readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { GitFixture } from "@effected/git/testing";
import { Effect } from "effect";
import type { CodeAction } from "../../src/protocol/types.js";
import { request } from "../utils/harness.js";
import { identityReads, testPlatformCountingIdentity } from "../utils/platform.js";
import type { SetHarness } from "../utils/setHarness.js";
import { makeSetHarnessWith } from "../utils/setHarness.js";

/**
 * Read-only bundles through code actions and commands, over the `mounted-set` fixture: `infra` is `read`, `api` is
 * `read-write`, `broken` is invalid. The server never offers or sends an edit into a read-only bundle.
 */

const INFRA = "mounts/knowledge/infra/decisions/shared.md";
const API = "mounts/notes/api/decisions/shared.md";
const BROKEN = "mounts/notes/broken/x.md";
const OUTSIDE = "README.md";
const DISABLED = { textDocument: { codeAction: { disabledSupport: true } } } as const;
const WHOLE_FILE = { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } };

const INFRA_ROOT = "mounts/knowledge/infra";
const API_ROOT = "mounts/notes/api";

const actionsOf = (h: SetHarness, relative: string) =>
	request<ReadonlyArray<CodeAction>>(h.client, "textDocument/codeAction", {
		textDocument: { uri: h.uriOf(relative) },
		range: WHOLE_FILE,
		context: { diagnostics: [] },
	});

/** `workspace/executeCommand`, answering the failure's code and data instead of failing. */
const failureOf = (h: SetHarness, command: string, args: ReadonlyArray<unknown>) =>
	Effect.tryPromise({
		try: () => h.client.sendRequest("workspace/executeCommand", { command, arguments: args }),
		catch: (error) => error as { readonly code: number; readonly message: string; readonly data?: unknown },
	}).pipe(Effect.flip);

const COMMANDS: ReadonlyArray<readonly [string, (uri: string) => ReadonlyArray<unknown>]> = [
	["okfit.lsp.setStatus", (uri) => [uri, "draft"]],
	["okfit.lsp.markVerified", (uri) => [uri]],
	["okfit.lsp.verifyAndMarkStable", (uri) => [uri]],
	["okfit.lsp.applyMigrationFix", (uri) => [uri, "okf-version"]],
	["okfit.lsp.applyMigrationFixes", (uri) => [uri]],
];

describe("a read-only bundle", () => {
	it.live(
		"gets no code action and no identity lookup",
		() =>
			Effect.gen(function* () {
				const recorder = GitFixture.recorder();
				const h = yield* makeSetHarnessWith({ platform: testPlatformCountingIdentity(recorder) });
				yield* h.open(INFRA);
				yield* h.loaded(INFRA_ROOT);
				assert.deepStrictEqual(yield* actionsOf(h, INFRA), []);
				assert.strictEqual(identityReads(recorder), 0);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"offers only disabled actions, naming why, to a client that supports them",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith({ clientCapabilities: DISABLED });
				yield* h.open(INFRA);
				yield* h.loaded(INFRA_ROOT);
				const actions = yield* actionsOf(h, INFRA);
				assert.isTrue(actions.length > 0);
				for (const action of actions) {
					assert.isUndefined(action.edit);
					assert.isUndefined(action.command);
					assert.include(action.disabled?.reason, "is read-only in this repository");
					assert.include(action.disabled?.reason, 'It comes from checkout "knowledge".');
				}
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"shows the action that migrates the bundle disabled, or not at all to a client that cannot show that",
		() =>
			Effect.gen(function* () {
				const prepare = (root: string) =>
					Effect.promise(() =>
						writeFile(join(root, INFRA_ROOT, "index.md"), '---\nokf_version: "0.2"\n---\n\n# Index\n'),
					);
				const offered = (clientCapabilities: Record<string, unknown>) =>
					Effect.gen(function* () {
						const h = yield* makeSetHarnessWith({ clientCapabilities, prepare });
						yield* h.open(INFRA);
						yield* h.loaded(INFRA_ROOT);
						return yield* request<ReadonlyArray<CodeAction>>(h.client, "textDocument/codeAction", {
							textDocument: { uri: h.uriOf(INFRA) },
							range: WHOLE_FILE,
							context: { diagnostics: [], only: ["source.okfit.migrate"] },
						});
					});
				const [action, ...others] = yield* offered(DISABLED);
				assert.deepStrictEqual(others, []);
				assert.strictEqual(action?.kind, "source.okfit.migrate");
				assert.isUndefined(action?.command);
				assert.include(action?.disabled?.reason, "is read-only in this repository");
				assert.deepStrictEqual(yield* offered({}), []);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"leaves a read-write mounted bundle's actions as they were",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith();
				yield* h.open(API);
				yield* h.loaded(API_ROOT);
				const actions = yield* actionsOf(h, API);
				assert.isTrue(actions.some((action) => action.kind === "okfit.status" && action.edit !== undefined));
			}).pipe(Effect.scoped),
		30_000,
	);

	for (const [command, args] of COMMANDS) {
		it.live(
			`refuses ${command} before anything is sent to the client`,
			() =>
				Effect.gen(function* () {
					const h = yield* makeSetHarnessWith();
					yield* h.open(INFRA);
					yield* h.loaded(INFRA_ROOT);
					const failure = yield* failureOf(h, command, args(h.uriOf(INFRA)));
					assert.strictEqual(failure.code, -32803);
					assert.deepStrictEqual((failure.data as { _tag: string; bundle: string })._tag, "BundleReadOnly");
					assert.strictEqual((failure.data as { bundle: string }).bundle, "infra");
					assert.strictEqual(h.serverRequests.filter((r) => r.method === "workspace/applyEdit").length, 0);
				}).pipe(Effect.scoped),
			30_000,
		);
	}

	it.live(
		"is one whose own config says so, in a read-write checkout: named as the reason, refused, and followed when it changes",
		() =>
			Effect.gen(function* () {
				const file = `${API_ROOT}/okfit.toml`;
				const setAccess = (root: string, on: boolean) =>
					Effect.promise(async () => {
						const text = await readFile(join(root, file), "utf8");
						const without = text.replace('access = "read"\n', "");
						await writeFile(
							join(root, file),
							on ? without.replace("[bundle]\n", '[bundle]\naccess = "read"\n') : without,
						);
					});
				const h = yield* makeSetHarnessWith({
					clientCapabilities: DISABLED,
					prepare: (root) => setAccess(root, true),
				});
				yield* h.open(API);
				yield* h.loaded(API_ROOT);
				const actions = yield* actionsOf(h, API);
				assert.isTrue(actions.length > 0);
				for (const action of actions) {
					assert.isUndefined(action.edit);
					assert.include(action.disabled?.reason, 'Its own okfit.toml sets access = "read"');
					assert.notInclude(action.disabled?.reason, "checkout");
				}
				for (const [command, args] of COMMANDS) {
					const failure = yield* failureOf(h, command, args(h.uriOf(API)));
					assert.strictEqual((failure.data as { _tag: string })._tag, "BundleReadOnly", command);
				}
				assert.strictEqual(h.serverRequests.filter((r) => r.method === "workspace/applyEdit").length, 0);

				yield* setAccess(h.root, false);
				yield* h.watch(file);
				yield* Effect.sleep("500 millis");
				yield* h.open(API);
				yield* h.loaded(API_ROOT);
				assert.isTrue((yield* actionsOf(h, API)).some((action) => action.edit !== undefined));
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"inside a writable one holds its own files: every action disabled, every command refused",
		() =>
			Effect.gen(function* () {
				const inner = `${API_ROOT}/decisions/okfit.toml`;
				const h = yield* makeSetHarnessWith({
					clientCapabilities: DISABLED,
					prepare: (root) => Effect.promise(() => writeFile(join(root, inner), '[bundle]\naccess = "read"\n')),
				});
				yield* h.open(API);
				yield* h.loaded(API_ROOT);
				const actions = yield* actionsOf(h, API);
				assert.isTrue(actions.length > 0);
				for (const action of actions) {
					assert.isUndefined(action.edit);
					assert.include(action.disabled?.reason, "holds files of another bundle, which is read-only");
				}
				for (const [command, args] of COMMANDS) {
					const failure = yield* failureOf(h, command, args(h.uriOf(API)));
					assert.strictEqual((failure.data as { _tag: string })._tag, "BundleReadOnly", command);
				}
				assert.strictEqual(h.serverRequests.filter((r) => r.method === "workspace/applyEdit").length, 0);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"inside a writable one stops a migration of the whole bundle that would edit its files, whichever file names it",
		() =>
			Effect.gen(function* () {
				const command = "okfit.lsp.applyMigrationFixes";
				const top = `${API_ROOT}/top.md`;
				const concept = (body: string) => `---\ntype: Decision\ntitle: T\ndescription: D.\n---\n\n# T\n\n${body}\n`;
				const seed = (root: string) =>
					Effect.promise(async () => {
						await writeFile(join(root, top), concept("Nothing to root."));
						await writeFile(join(root, API), concept("See [top](top.md)."));
						await writeFile(join(root, `${API_ROOT}/index.md`), '---\nokf_version: "0.2"\n---\n\n# Index\n');
					});
				const h = yield* makeSetHarnessWith({
					prepare: (root) =>
						Effect.andThen(
							seed(root),
							Effect.promise(() =>
								writeFile(join(root, `${API_ROOT}/decisions/okfit.toml`), '[bundle]\naccess = "read"\n'),
							),
						),
				});
				yield* h.open(top);
				yield* h.loaded(API_ROOT);
				const failure = yield* failureOf(h, command, [h.uriOf(top)]);
				assert.strictEqual((failure.data as { _tag: string })._tag, "BundleReadOnly");
				assert.include(failure.message, "holds files of another bundle, which is read-only");
				assert.strictEqual(h.serverRequests.filter((r) => r.method === "workspace/applyEdit").length, 0);

				// Control: the same bundle with nothing read-only in it is migrated.
				const open = yield* makeSetHarnessWith({ prepare: seed });
				yield* open.open(top);
				yield* open.loaded(API_ROOT);
				yield* request(open.client, "workspace/executeCommand", { command, arguments: [open.uriOf(top)] });
				assert.strictEqual(open.serverRequests.filter((r) => r.method === "workspace/applyEdit").length, 1);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"refuses a file of an invalid bundle, and one that is in no bundle",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith();
				yield* h.open(API);
				const invalid = yield* failureOf(h, "okfit.lsp.setStatus", [h.uriOf(BROKEN), "draft"]);
				assert.strictEqual((invalid.data as { _tag: string })._tag, "BundleInvalid");
				const outside = yield* failureOf(h, "okfit.lsp.setStatus", [h.uriOf(OUTSIDE), "draft"]);
				const data = outside.data as { _tag: string; bundles: ReadonlyArray<string> };
				assert.strictEqual(data._tag, "NotInBundle");
				for (const name of ["okf", "infra", "api"]) assert.include(data.bundles, name);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"follows a config change of the access, both ways",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith();
				yield* h.open(INFRA);
				yield* h.loaded(INFRA_ROOT);
				assert.deepStrictEqual(yield* actionsOf(h, INFRA), []);
				const config = yield* Effect.promise(() =>
					import("node:fs/promises").then((fs) => fs.readFile(join(h.root, ".config/okfit.toml"), "utf8")),
				);
				const write = (text: string) =>
					Effect.promise(() =>
						import("node:fs/promises").then((fs) => fs.writeFile(join(h.root, ".config/okfit.toml"), text, "utf8")),
					);
				yield* write(config.replace('access = "read"', 'access = "read-write"'));
				yield* h.watch(".config/okfit.toml");
				yield* Effect.sleep("500 millis");
				yield* h.open(INFRA);
				yield* h.loaded(INFRA_ROOT);
				assert.isTrue((yield* actionsOf(h, INFRA)).some((action) => action.kind === "okfit.status"));
				yield* write(config);
				yield* h.watch(".config/okfit.toml");
				yield* Effect.sleep("500 millis");
				yield* h.open(INFRA);
				yield* h.loaded(INFRA_ROOT);
				assert.deepStrictEqual(yield* actionsOf(h, INFRA), []);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"is read-only when reached through a link to its checkout, by the real path",
		() =>
			Effect.gen(function* () {
				const h = yield* makeSetHarnessWith();
				const real = join(h.root, "mounts", "knowledge");
				const link = join(h.root, "k-link");
				yield* Effect.promise(() => symlink(real, link));
				const config = yield* Effect.promise(() =>
					import("node:fs/promises").then((fs) => fs.readFile(join(h.root, ".config/okfit.toml"), "utf8")),
				);
				yield* Effect.promise(() =>
					import("node:fs/promises").then((fs) =>
						fs.writeFile(
							join(h.root, ".config/okfit.toml"),
							config.replace('path = "mounts/knowledge"', 'path = "k-link"'),
							"utf8",
						),
					),
				);
				yield* h.watch(".config/okfit.toml");
				yield* Effect.sleep("500 millis");
				yield* h.open(INFRA);
				yield* h.loaded("k-link/infra");
				assert.deepStrictEqual(yield* actionsOf(h, INFRA), []);
			}).pipe(Effect.scoped),
		30_000,
	);
});
