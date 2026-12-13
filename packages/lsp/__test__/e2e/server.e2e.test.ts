/**
 * @module-tag e2e
 */

import type { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { Effect } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import { LSP_BIN, SIBLINGS_IMPORT, spawnLsp } from "./utils/lspBin.js";
import { makeSandbox } from "./utils/sandbox.js";
import { handshakeSandbox } from "./utils/session.js";

interface PublishDiagnosticsParams {
	readonly uri: string;
	readonly diagnostics: ReadonlyArray<{ readonly code?: string | number }>;
}

describe("okfit-lsp over real stdio", () => {
	it.live("initialize answers with the server name and stdout carries nothing but frames", () =>
		Effect.gen(function* () {
			const sandbox = yield* makeSandbox();
			const server = yield* spawnLsp(sandbox.env);
			const response = yield* handshakeSandbox(server, sandbox);
			const result = response.result as { readonly serverInfo: { readonly name: string } };
			assert.strictEqual(result.serverInfo.name, "okfit-lsp");
			yield* server.send({ jsonrpc: "2.0", id: 2, method: "shutdown", params: null });
			yield* server.readUntilResponse(2);
			yield* server.send({ jsonrpc: "2.0", method: "exit", params: null });
			const code = yield* server.exitCode.pipe(
				Effect.timeoutOrElse({ duration: "2 seconds", orElse: () => Effect.fail("did not exit" as const) }),
			);
			assert.strictEqual(code, 0);
			yield* server.assertOnlyFrames;
			const stderr = yield* server.stderrFinal;
			assert.notOk(stderr.includes("Content-Length"));
			assert.ok(stderr.includes("okfit-lsp"));
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);

	it.live("a broken-link edit publishes a diagnostic over the wire", () =>
		Effect.gen(function* () {
			const sandbox = yield* makeSandbox();
			const server = yield* spawnLsp(sandbox.env);
			yield* handshakeSandbox(server, sandbox);

			const alphaUri = LspUri.fromPath(join(sandbox.cwd, "okf", "modules", "alpha.md"), URI_OPTIONS);
			const brokenText = yield* Effect.promise(() =>
				import("node:fs/promises").then((fs) =>
					fs
						.readFile(join(sandbox.cwd, "okf", "modules", "alpha.md"), "utf8")
						.then((text) => text.replace("See [Beta](beta.md).", "See [Gamma](gamma.md).")),
				),
			);
			yield* server.send({
				jsonrpc: "2.0",
				method: "textDocument/didOpen",
				params: {
					textDocument: { uri: alphaUri, languageId: "markdown", version: 1, text: brokenText },
				},
			});

			const published = yield* Effect.gen(function* () {
				while (true) {
					const frame = yield* server.nextMessage;
					if (frame.method === "textDocument/publishDiagnostics") {
						const params = frame.params as PublishDiagnosticsParams;
						if (params.uri === alphaUri) return params;
					}
				}
			}).pipe(Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.fail("no publish" as const) }));

			assert.ok(published.diagnostics.some((d) => d.code === "broken-links"));

			yield* server.send({ jsonrpc: "2.0", id: 2, method: "shutdown", params: null });
			yield* server.send({ jsonrpc: "2.0", method: "exit", params: null });
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);

	it.live(
		"a typo saved into the config file puts one diagnostic on it and clears none; fixing it clears that one",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* makeSandbox();
				const server = yield* spawnLsp(sandbox.env);
				yield* handshakeSandbox(server, sandbox);

				const alphaFile = join(sandbox.cwd, "okf", "modules", "alpha.md");
				const configFile = join(sandbox.cwd, ".okfit.toml");
				const alphaUri = LspUri.fromPath(alphaFile, URI_OPTIONS);
				const configUri = LspUri.fromPath(configFile, URI_OPTIONS);
				const fs = yield* Effect.promise(() => import("node:fs/promises"));
				const brokenText = (yield* Effect.promise(() => fs.readFile(alphaFile, "utf8"))).replace(
					"See [Beta](beta.md).",
					"See [Gamma](gamma.md).",
				);
				const goodConfig = yield* Effect.promise(() => fs.readFile(configFile, "utf8"));
				yield* server.send({
					jsonrpc: "2.0",
					method: "textDocument/didOpen",
					params: { textDocument: { uri: alphaUri, languageId: "markdown", version: 1, text: brokenText } },
				});

				/** Every publish up to and including the first for `uri`, and a failure when it never arrives. */
				const publishesUntil = (uri: string) =>
					Effect.gen(function* () {
						const seen: Array<PublishDiagnosticsParams> = [];
						while (true) {
							const frame = yield* server.nextMessage;
							if (frame.method !== "textDocument/publishDiagnostics") continue;
							const params = frame.params as PublishDiagnosticsParams;
							seen.push(params);
							if (params.uri === uri) return seen;
						}
					}).pipe(Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.fail("no publish" as const) }));
				const first = yield* publishesUntil(alphaUri);
				assert.ok(first.at(-1)?.diagnostics.some((d) => d.code === "broken-links"));

				// The typo: the config no longer parses. The one thing published is a diagnostic on the file, and nothing is cleared.
				yield* Effect.promise(() => fs.writeFile(configFile, `${goodConfig}\n[lint\n`, "utf8"));
				yield* server.send({
					jsonrpc: "2.0",
					method: "workspace/didChangeWatchedFiles",
					params: { changes: [{ uri: configUri, type: 2 }] },
				});
				const rejected = yield* publishesUntil(configUri);
				assert.deepStrictEqual(
					rejected.map((p) => [p.uri, p.diagnostics.map((d) => d.code)]),
					[[configUri, ["config-invalid"]]],
				);

				// Fixed: that diagnostic clears, and nothing else is sent.
				yield* Effect.promise(() => fs.writeFile(configFile, goodConfig, "utf8"));
				yield* server.send({
					jsonrpc: "2.0",
					method: "workspace/didChangeWatchedFiles",
					params: { changes: [{ uri: configUri, type: 2 }] },
				});
				const cleared = yield* publishesUntil(configUri);
				assert.deepStrictEqual(cleared, [{ uri: configUri, diagnostics: [] }]);

				yield* server.send({ jsonrpc: "2.0", id: 2, method: "shutdown", params: null });
				yield* server.send({ jsonrpc: "2.0", method: "exit", params: null });
			}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);

	it.live(
		"serves a project's mounted bundles: reference lints, no edit into a read-only bundle",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* makeSandbox("okfit-lsp-set-", { fixture: "mounted-set" });
				const server = yield* spawnLsp(sandbox.env);
				yield* handshakeSandbox(server, sandbox);

				const open = (relative: string) =>
					Effect.gen(function* () {
						const file = join(sandbox.cwd, relative);
						const text = yield* Effect.promise(() => readFile(file, "utf8"));
						const uri = LspUri.fromPath(file, URI_OPTIONS);
						yield* server.send({
							jsonrpc: "2.0",
							method: "textDocument/didOpen",
							params: { textDocument: { uri, languageId: "markdown", version: 1, text } },
						});
						return uri;
					});

				// 1. A mounted, writable bundle's reference lint reaches the editor.
				const ordersUri = yield* open("mounts/notes/api/endpoints/orders.md");
				const published = yield* Effect.gen(function* () {
					while (true) {
						const frame = yield* server.nextMessage;
						if (frame.method === "textDocument/publishDiagnostics") {
							const params = frame.params as PublishDiagnosticsParams;
							if (params.uri === ordersUri && params.diagnostics.some((d) => d.code === "reference-missing"))
								return params;
						}
					}
				}).pipe(
					Effect.timeoutOrElse({ duration: "20 seconds", orElse: () => Effect.fail("no reference lint" as const) }),
				);
				assert.ok(published.diagnostics.some((d) => d.code === "reference-missing"));

				// 2. A read-only bundle is offered no action, and 3. a command into it is refused.
				const sharedUri = yield* open("mounts/knowledge/infra/decisions/shared.md");
				yield* Effect.sleep("3 seconds");
				yield* server.send({
					jsonrpc: "2.0",
					id: 2,
					method: "textDocument/codeAction",
					params: {
						textDocument: { uri: sharedUri },
						range: { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } },
						context: { diagnostics: [] },
					},
				});
				const actions = (yield* server.readUntilResponse(2)).response as { readonly result?: ReadonlyArray<unknown> };
				assert.deepStrictEqual(actions.result, []);
				yield* server.send({
					jsonrpc: "2.0",
					id: 3,
					method: "workspace/executeCommand",
					params: { command: "okfit.lsp.setStatus", arguments: [sharedUri, "draft"] },
				});
				const refused = (yield* server.readUntilResponse(3)).response as {
					readonly error?: { readonly message: string };
				};
				assert.include(refused.error?.message ?? "", "is read-only in this repository");

				yield* server.send({ jsonrpc: "2.0", id: 4, method: "shutdown", params: null });
				yield* server.send({ jsonrpc: "2.0", method: "exit", params: null });
			}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
		60_000,
	);

	it.live("shutdown then exit exits 0 within two seconds when launched with --clientProcessId", () =>
		Effect.gen(function* () {
			const sandbox = yield* makeSandbox();
			// The library's node entry installs a never-unref'd liveness interval at module load when this flag is in argv.
			const server = yield* spawnLsp(sandbox.env, [`--clientProcessId=${process.pid}`]);
			yield* handshakeSandbox(server, sandbox);
			yield* server.send({ jsonrpc: "2.0", id: 2, method: "shutdown", params: null });
			yield* server.readUntilResponse(2);
			yield* server.send({ jsonrpc: "2.0", method: "exit", params: null });
			const code = yield* server.exitCode.pipe(
				Effect.timeoutOrElse({ duration: "2 seconds", orElse: () => Effect.fail("did not exit" as const) }),
			);
			assert.strictEqual(code, 0);
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);

	it.live("exit without shutdown exits 1", () =>
		Effect.gen(function* () {
			const sandbox = yield* makeSandbox();
			const server = yield* spawnLsp(sandbox.env);
			yield* handshakeSandbox(server, sandbox);
			yield* server.send({ jsonrpc: "2.0", method: "exit", params: null });
			const code = yield* server.exitCode.pipe(
				Effect.timeoutOrElse({ duration: "2 seconds", orElse: () => Effect.fail("did not exit" as const) }),
			);
			assert.strictEqual(code, 1);
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);

	it.live("closing stdin after initialize exits 0 within two seconds", () =>
		Effect.gen(function* () {
			const sandbox = yield* makeSandbox();
			const server = yield* spawnLsp(sandbox.env);
			yield* handshakeSandbox(server, sandbox);
			yield* server.closeStdin;
			const code = yield* server.exitCode.pipe(
				Effect.timeoutOrElse({ duration: "2 seconds", orElse: () => Effect.fail("did not exit" as const) }),
			);
			assert.strictEqual(code, 0);
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);

	it.live("launched with stdin from /dev/null, exits 0 and writes nothing to stderr (#198)", () =>
		Effect.gen(function* () {
			const sandbox = yield* makeSandbox();
			// A file descriptor for stdin gives the child an fs.ReadStream, which has no `unref`.
			const result = yield* Effect.promise(
				() =>
					new Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }>((resolve) => {
						const devNull = openSync("/dev/null", "r");
						const child = spawn(process.execPath, [...SIBLINGS_IMPORT, LSP_BIN, "--stdio"], {
							env: sandbox.env,
							cwd: sandbox.cwd,
							stdio: [devNull, "pipe", "pipe"],
							timeout: 10_000,
						});
						closeSync(devNull);
						let stdout = "";
						let stderr = "";
						child.stdout?.on("data", (chunk: Buffer) => {
							stdout += chunk.toString();
						});
						child.stderr?.on("data", (chunk: Buffer) => {
							stderr += chunk.toString();
						});
						child.on("close", (code) => resolve({ code, stdout, stderr }));
					}),
			);
			assert.strictEqual(result.stdout, "");
			assert.strictEqual(result.stderr, "");
			assert.strictEqual(result.code, 0);
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);
});
