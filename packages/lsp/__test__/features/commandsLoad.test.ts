import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { DateTime, Effect, Option } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import type { LspError } from "../../src/errors.js";
import { registerCommands } from "../../src/features/commands.js";
import type { LspTransportShape } from "../../src/protocol/LspTransport.js";
import type { OpenDocuments } from "../../src/session/documents.js";
import { makeDocumentMemory } from "../../src/session/documents.js";
import type { SessionRegistryShape } from "../../src/session/registry.js";
import { makeSessionRegistry } from "../../src/session/registry.js";
import { die } from "../utils/fakeTransport.js";
import { testPlatform, testPlatformWithIdentity } from "../utils/platform.js";
import { copyMountedSet } from "../utils/sets.js";

const API = "mounts/notes/api/decisions/shared.md";

/** A registry that builds sessions and revalidates them only when it is asked to: no document event reaches it. */
const makeQuietRegistry = makeSessionRegistry({
	delay: "10 millis",
	maxWait: "10 seconds",
	onRevalidate: (handle, tier) =>
		Effect.gen(function* () {
			const now = yield* DateTime.now;
			yield* Effect.ignore(handle.session.revalidate({ now, tier }));
		}),
	onDispose: () => Effect.void,
});

/** The commands over `registry` and `documents`: `run` executes one, and `applied` is every edit sent to the client. */
const makeCommands = (registry: SessionRegistryShape, documents: OpenDocuments) =>
	Effect.gen(function* () {
		const handlers = new Map<string, (params: unknown) => Effect.Effect<unknown, LspError>>();
		const applied: Array<unknown> = [];
		const transport = {
			onInitialize: die("onInitialize"),
			onInitialized: die("onInitialized"),
			onShutdown: die("onShutdown"),
			onNotification: die("onNotification"),
			sendNotification: () => Effect.void,
			listen: Effect.die("not used"),
			onRequest: (method: string, handler: (params: unknown) => Effect.Effect<unknown, LspError>) =>
				Effect.sync(() => void handlers.set(method, handler)),
			sendRequest: (_method: string, params: unknown) =>
				Effect.sync(() => {
					applied.push(params);
					return { applied: true };
				}),
		} as unknown as LspTransportShape;
		yield* registerCommands(transport, registry, documents);
		const run = (command: string, args: ReadonlyArray<unknown>) =>
			handlers.get("workspace/executeCommand")?.({ command, arguments: args }) ?? Effect.die("no handler");
		return { run, applied };
	});

describe("a command run on a session that was just built", () => {
	it.live("waits for the session's first load instead of failing as not a concept", () =>
		Effect.gen(function* () {
			const { root } = yield* copyMountedSet();
			// Nothing revalidates its sessions (no `onRebuilt`, no document event): the state a command meets right after a
			// rebuild, before the new session's first full revalidate has run.
			const registry = yield* makeQuietRegistry;
			yield* registry.setFolders([root]);
			const file = join(root, API);
			const built = yield* registry.sessionFor(file, { resolve: true });
			const handle = Option.getOrThrow(built.handle);
			assert.isTrue(Option.isNone(yield* handle.session.bundle()), "control: the new session has not loaded");

			const { run, applied } = yield* makeCommands(registry, yield* makeDocumentMemory());
			const uri = LspUri.fromPath(file, URI_OPTIONS);
			assert.deepStrictEqual(yield* run("okfit.lsp.setStatus", [uri, "draft"]), { applied: true });
			assert.strictEqual(applied.length, 1);
		}).pipe(Effect.scoped, Effect.provide(testPlatform())),
	);
});

const CONFIG = ".config/okfit.toml";
const INFRA = "mounts/knowledge/infra";
const concept = (front: string, body: string) =>
	`---\ntype: Decision\ntitle: T\ndescription: D.\n${front}generated:\n  by: "human:a"\n  at: "2026-01-01T00:00:00Z"\n---\n\n# T\n\n${body}\n`;

describe("a command whose bundle becomes read-only while it runs", () => {
	for (const [command, file, ...rest] of [
		["okfit.lsp.setStatus", "decisions/shared.md", "draft"],
		["okfit.lsp.markVerified", "decisions/shared.md"],
		["okfit.lsp.verifyAndMarkStable", "decisions/draft.md"],
		["okfit.lsp.applyMigrationFix", "decisions/shared.md", "root-relative-path"],
		["okfit.lsp.applyMigrationFixes", "decisions/shared.md"],
	] as const) {
		for (const narrows of [false, true]) {
			it.live(`${command} is ${narrows ? "refused, and sends nothing" : "applied when it does not (control)"}`, () =>
				Effect.gen(function* () {
					const { root } = yield* copyMountedSet();
					const readOnly = yield* Effect.promise(() => readFile(join(root, CONFIG), "utf8"));
					yield* Effect.promise(async () => {
						await writeFile(join(root, CONFIG), readOnly.replace('access = "read"\n', 'access = "read-write"\n'));
						await writeFile(join(root, INFRA, "index.md"), '---\nokf_version: "0.2"\n---\n\n# Index\n');
						await writeFile(join(root, INFRA, "top.md"), concept("", "Top."));
						await writeFile(join(root, INFRA, "decisions/shared.md"), concept("", "See [top](top.md)."));
						await writeFile(join(root, INFRA, "decisions/draft.md"), concept("status: draft\n", "Draft."));
					});
					const registry = yield* makeQuietRegistry;
					yield* registry.setFolders([root]);
					const documents = yield* makeDocumentMemory();
					let narrowed = 0;
					// Every command reads the open documents after its first look at the access.
					const { run, applied } = yield* makeCommands(registry, {
						...documents,
						get: (path) =>
							Effect.gen(function* () {
								if (narrows && narrowed++ === 0) {
									yield* Effect.promise(() => writeFile(join(root, CONFIG), readOnly));
									yield* registry.configChanged([join(root, CONFIG)]);
								}
								return yield* documents.get(path);
							}),
					});
					const running = run(command, [LspUri.fromPath(join(root, INFRA, file), URI_OPTIONS), ...rest]);
					if (!narrows) {
						assert.deepStrictEqual(yield* running, { applied: true });
						assert.lengthOf(applied, 1);
						return;
					}
					const refused = yield* Effect.flip(running);
					assert.isAbove(narrowed, 0, "the access must change while the command runs");
					assert.deepStrictEqual((refused.data as { readonly _tag: string } | undefined)?._tag, "BundleReadOnly");
					assert.include(refused.message, 'It comes from checkout "knowledge".');
					assert.deepStrictEqual(applied, []);
				}).pipe(Effect.scoped, Effect.provide(testPlatformWithIdentity())),
			);
		}
	}
});
