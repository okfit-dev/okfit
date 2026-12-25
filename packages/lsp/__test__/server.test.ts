import { mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Fiber } from "effect";
import { makeServeHarness, notify, request } from "./utils/harness.js";
import { captureLogs, chainFailures } from "./utils/logs.js";

const BROKEN = (text: string) => text.replace("See [Beta](beta.md).", "See [Gamma](gamma.md).");
const readFixture = (root: string, relative: string) =>
	Effect.promise(() => import("node:fs/promises").then((fs) => fs.readFile(`${root}/${relative}`, "utf8")));
const writeFixture = (root: string, relative: string, text: string) =>
	Effect.promise(() => import("node:fs/promises").then((fs) => fs.writeFile(`${root}/${relative}`, text, "utf8")));
const BROKEN_CONFIG = "[lint\nbroken = ";

describe("serve", () => {
	it.live("initialize advertises full sync, save, and workspace folders, and names the server", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			const result = yield* h.initialize;
			assert.deepStrictEqual(result.capabilities.textDocumentSync, { openClose: true, change: 1, save: true });
			assert.deepStrictEqual(result.capabilities.workspace?.workspaceFolders, {
				supported: true,
				changeNotifications: true,
			});
			assert.deepStrictEqual(result.capabilities.codeActionProvider, {
				codeActionKinds: ["quickfix", "source.fixAll.okfit", "source.okfit.migrate", "okfit.status", "okfit.verify"],
			});
			assert.deepStrictEqual(result.capabilities.executeCommandProvider, {
				commands: [
					"okfit.lsp.setStatus",
					"okfit.lsp.markVerified",
					"okfit.lsp.verifyAndMarkStable",
					"okfit.lsp.revalidate",
					"okfit.lsp.refresh",
					"okfit.lsp.applyMigrationFix",
					"okfit.lsp.applyMigrationFixes",
				],
			});
			assert.strictEqual(result.capabilities.inlayHintProvider, true);
			assert.strictEqual(result.serverInfo?.name, "okfit-lsp");
		}).pipe(Effect.scoped),
	);

	it.live("the harness answers a server-to-client applyEdit request by default, and a test can override it", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			yield* h.initialize;
			const edit = { changes: {} };
			const defaultResult = yield* h.transport.sendRequest<unknown, { applied: boolean }>("workspace/applyEdit", {
				edit,
			});
			assert.deepStrictEqual(defaultResult, { applied: true });
			assert.deepStrictEqual(h.serverRequests, [{ method: "workspace/applyEdit", params: { edit } }]);

			h.onServerRequest<unknown, { applied: boolean; failureReason: string }>("workspace/applyEdit", () => ({
				applied: false,
				failureReason: "rejected",
			}));
			const overriddenResult = yield* h.transport.sendRequest<unknown, { applied: boolean; failureReason: string }>(
				"workspace/applyEdit",
				{ edit },
			);
			assert.deepStrictEqual(overriddenResult, { applied: false, failureReason: "rejected" });
			assert.deepStrictEqual(h.serverRequests, [
				{ method: "workspace/applyEdit", params: { edit } },
				{ method: "workspace/applyEdit", params: { edit } },
			]);
		}).pipe(Effect.scoped),
	);

	it.live(
		"opening a clean concept publishes nothing; breaking its link publishes one broken-links warning with a range",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness();
				yield* h.initialize;
				yield* h.open("okf/modules/alpha.md");
				assert.deepStrictEqual(yield* h.drainPublished, []);
				const text = yield* readFixture(h.root, "okf/modules/alpha.md");
				yield* h.change("okf/modules/alpha.md", BROKEN(text), 2);
				const published = yield* h.nextPublish();
				assert.strictEqual(published.uri, h.uriOf("okf/modules/alpha.md"));
				assert.strictEqual(published.diagnostics.length, 1);
				assert.strictEqual(published.diagnostics[0].code, "broken-links");
				assert.strictEqual(published.diagnostics[0].severity, 2);
				assert.strictEqual(published.diagnostics[0].source, "okfit");
				assert.isTrue(published.diagnostics[0].range.start.line > 0);
			}).pipe(Effect.scoped),
	);

	it.live("fixing the link publishes an empty list for the file", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			yield* h.initialize;
			const text = yield* readFixture(h.root, "okf/modules/alpha.md");
			yield* h.open("okf/modules/alpha.md", BROKEN(text));
			yield* h.nextPublish();
			yield* h.change("okf/modules/alpha.md", text, 2);
			const fixed = yield* h.nextPublish();
			assert.deepStrictEqual(fixed, { uri: h.uriOf("okf/modules/alpha.md"), diagnostics: [] });
		}).pipe(Effect.scoped),
	);

	it.live("a burst of changes publishes once", () =>
		Effect.gen(function* () {
			// A debounce wide enough that a scheduling gap under load cannot split the three changes into two runs.
			const h = yield* makeServeHarness({ delay: "250 millis" });
			yield* h.initialize;
			const text = yield* readFixture(h.root, "okf/modules/alpha.md");
			yield* h.open("okf/modules/alpha.md");
			yield* h.change("okf/modules/alpha.md", BROKEN(text), 2);
			yield* h.change("okf/modules/alpha.md", BROKEN(text).replace("gamma", "delta"), 3);
			yield* h.change("okf/modules/alpha.md", BROKEN(text), 4);
			yield* h.nextPublish();
			yield* Effect.sleep("100 millis");
			assert.deepStrictEqual(yield* h.drainPublished, []);
		}).pipe(Effect.scoped),
	);

	it.live("editing beta so alpha's link breaks publishes against alpha, a file that is not open (cross-file)", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			yield* h.initialize;
			// alpha links beta.md#beta; renaming beta's only heading leaves that anchor dangling.
			const beta = yield* readFixture(h.root, "okf/modules/beta.md");
			yield* h.open("okf/modules/beta.md", beta.replace("# Beta\n", "# Renamed\n"));
			const published = yield* h.drainUntil((p) => p.uri === h.uriOf("okf/modules/alpha.md"));
			assert.ok(published.diagnostics.some((d) => d.code === "broken-links"));
		}).pipe(Effect.scoped),
	);

	it.live("closing an unsaved broken document reverts its diagnostics to the disk state", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			yield* h.initialize;
			const text = yield* readFixture(h.root, "okf/modules/alpha.md");
			yield* h.open("okf/modules/alpha.md", BROKEN(text));
			yield* h.nextPublish();
			yield* h.close("okf/modules/alpha.md");
			const reverted = yield* h.nextPublish();
			assert.deepStrictEqual(reverted, { uri: h.uriOf("okf/modules/alpha.md"), diagnostics: [] });
		}).pipe(Effect.scoped),
	);

	it.live(
		"a markdown file outside the bundle publishes nothing, while the same edit inside the bundle publishes (control)",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness();
				yield* h.initialize;
				yield* h.open("README.md", "# Not a concept\n\nSee [nowhere](nowhere.md).\n");
				yield* h.change("README.md", "# Not a concept\n\nSee [elsewhere](elsewhere.md).\n", 2);
				yield* Effect.sleep("100 millis");
				assert.deepStrictEqual(yield* h.drainPublished, []);
				yield* h.open(
					"okf/modules/beta.md",
					"---\ntype: Module\ntitle: Beta\nresource: beta.md\nx-okfit-kind: package\n---\n\n# Beta\n\nSee [nowhere](nowhere.md).\n",
				);
				const published = yield* h.drainUntil((p) => p.uri === h.uriOf("okf/modules/beta.md"));
				assert.ok(published.diagnostics.some((d) => d.code === "broken-links"));
			}).pipe(Effect.scoped),
	);

	it.live("a non-file URI is ignored and the server keeps answering", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			yield* h.initialize;
			yield* notify(h.client, "textDocument/didOpen", {
				textDocument: { uri: "untitled:Untitled-1", languageId: "markdown", version: 1, text: "# x" },
			});
			yield* Effect.sleep("50 millis");
			assert.deepStrictEqual(yield* h.drainPublished, []);
			yield* request(h.client, "shutdown", null);
			yield* notify(h.client, "exit", null);
			assert.deepStrictEqual(yield* Fiber.join(h.listening), { reason: "exit", shutdownReceived: true });
		}).pipe(Effect.scoped),
	);

	it.live("a workspace folder added at runtime is served; one removed stops being served", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			// initialize with NO folders, then add the fixture root.
			yield* request(h.client, "initialize", {
				processId: null,
				rootUri: null,
				capabilities: {},
				workspaceFolders: [],
			});
			yield* notify(h.client, "initialized", {});
			const text = yield* readFixture(h.root, "okf/modules/alpha.md");
			yield* h.open("okf/modules/alpha.md", BROKEN(text));
			yield* Effect.sleep("100 millis");
			assert.deepStrictEqual(yield* h.drainPublished, []);
			yield* notify(h.client, "workspace/didChangeWorkspaceFolders", {
				event: { added: [{ uri: h.uriOf(""), name: "project" }], removed: [] },
			});
			yield* h.change("okf/modules/alpha.md", BROKEN(text), 2);
			const published = yield* h.nextPublish();
			assert.strictEqual(published.diagnostics[0].code, "broken-links");
			// The publish above is the positive control: once the folder is removed, the same kind of edit publishes nothing.
			yield* notify(h.client, "workspace/didChangeWorkspaceFolders", {
				event: { added: [], removed: [{ uri: h.uriOf(""), name: "project" }] },
			});
			// Removing the folder clears what it had published (task 4's dispose behaviour): drain that
			// before asserting the later edit, now unserved, publishes nothing further.
			const cleared = yield* h.nextPublish();
			assert.deepStrictEqual(cleared, { uri: h.uriOf("okf/modules/alpha.md"), diagnostics: [] });
			yield* h.change("okf/modules/alpha.md", BROKEN(text).replace("gamma", "delta"), 3);
			yield* Effect.sleep("100 millis");
			assert.deepStrictEqual(yield* h.drainPublished, []);
		}).pipe(Effect.scoped),
	);

	it.live(
		"shutdown drains queued document work: a publish for an edit sent just before shutdown precedes the response",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness();
				yield* h.initialize;
				const text = yield* readFixture(h.root, "okf/modules/alpha.md");
				yield* h.open("okf/modules/alpha.md", BROKEN(text));
				yield* request(h.client, "shutdown", null);
				// Taken without waiting: only publishes that arrived before the shutdown response count.
				const before = yield* h.pollPublished;
				assert.ok(
					before.some(
						(p) => p.uri === h.uriOf("okf/modules/alpha.md") && p.diagnostics.some((d) => d.code === "broken-links"),
					),
				);
				yield* notify(h.client, "exit", null);
				assert.deepStrictEqual(yield* Fiber.join(h.listening), { reason: "exit", shutdownReceived: true });
			}).pipe(Effect.scoped),
	);

	it.live(
		"a folder whose config failed recovers on save once the config is fixed: only the config finding publishes while broken, the save publishes",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness();
				const config = yield* readFixture(h.root, ".okfit.toml");
				const alpha = yield* readFixture(h.root, "okf/modules/alpha.md");
				yield* writeFixture(h.root, ".okfit.toml", BROKEN_CONFIG);
				yield* h.initialize;
				// alpha is broken on disk and in the editor: a healthy folder would publish a broken-links warning for it.
				yield* writeFixture(h.root, "okf/modules/alpha.md", BROKEN(alpha));
				yield* h.open("okf/modules/alpha.md");
				yield* Effect.sleep("100 millis");
				// no concept diagnostic while the config is broken: only the finding on the config file itself
				assert.deepStrictEqual(
					(yield* h.drainPublished).map((p) => [p.uri, p.diagnostics.map((d) => d.code)]),
					[[h.uriOf(".okfit.toml"), ["config-invalid"]]],
				);
				yield* writeFixture(h.root, ".okfit.toml", config);
				yield* h.save("okf/modules/alpha.md");
				const published = yield* h.drainUntil((p) => p.uri === h.uriOf("okf/modules/alpha.md"), "2 seconds");
				assert.ok(published.diagnostics.some((d) => d.code === "broken-links"));
			}).pipe(Effect.scoped),
	);

	it.live("a folder whose config failed recovers on a watched-file change under it once the config is fixed", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			const config = yield* readFixture(h.root, ".okfit.toml");
			const alpha = yield* readFixture(h.root, "okf/modules/alpha.md");
			yield* writeFixture(h.root, ".okfit.toml", BROKEN_CONFIG);
			yield* h.initialize;
			yield* writeFixture(h.root, "okf/modules/alpha.md", BROKEN(alpha));
			yield* h.open("okf/modules/alpha.md");
			yield* Effect.sleep("100 millis");
			assert.deepStrictEqual(
				(yield* h.drainPublished).map((p) => [p.uri, p.diagnostics.map((d) => d.code)]),
				[[h.uriOf(".okfit.toml"), ["config-invalid"]]],
			);
			yield* writeFixture(h.root, ".okfit.toml", config);
			yield* notify(h.client, "workspace/didChangeWatchedFiles", {
				changes: [{ uri: h.uriOf(".okfit.toml"), type: 2 }],
			});
			const published = yield* h.drainUntil((p) => p.uri === h.uriOf("okf/modules/alpha.md"), "2 seconds");
			assert.ok(published.diagnostics.some((d) => d.code === "broken-links"));
		}).pipe(Effect.scoped),
	);

	it.live(
		"okfit/bundleChanged notifies after a revalidate publishes, and again with reason dropped once the folder is removed",
		() => {
			const logs = captureLogs();
			return Effect.gen(function* () {
				const h = yield* makeServeHarness({ logger: logs.layer });
				yield* h.initialize;
				const text = yield* readFixture(h.root, "okf/modules/alpha.md");
				yield* h.open("okf/modules/alpha.md", BROKEN(text));
				const published = yield* h.nextPublish();
				assert.strictEqual(published.uri, h.uriOf("okf/modules/alpha.md"));
				const revalidated = yield* h.nextNotification((n) => n.method === "okfit/bundleChanged");
				assert.deepStrictEqual(revalidated.params, { rootUri: h.uriOf("okf"), reason: "revalidated" });

				yield* notify(h.client, "workspace/didChangeWorkspaceFolders", {
					event: { added: [], removed: [{ uri: h.uriOf(""), name: "project" }] },
				});
				// Dropping the session's last folder clears what it had published (task 4's dispose behaviour).
				yield* h.nextPublish();
				const dropped = yield* h.nextNotification((n) => n.method === "okfit/bundleChanged");
				assert.deepStrictEqual(dropped.params, { rootUri: h.uriOf("okf"), reason: "dropped" });
				// A revalidate chain that died would show here at once, not only as a notification that never comes.
				assert.deepStrictEqual(chainFailures(logs.lines), []);
			}).pipe(
				// A chain that died leaves the wait above to time out; say why instead of only that it did.
				Effect.tapCause(() =>
					Effect.sync(() => {
						const dead = chainFailures(logs.lines);
						if (dead.length > 0) assert.fail(`a revalidate chain died: ${dead.join(" | ")}`);
					}),
				),
				Effect.scoped,
			);
		},
	);

	it.live("okfit/bundleChanged reports a config change as revalidated, never dropped", () => {
		const logs = captureLogs();
		return Effect.gen(function* () {
			const h = yield* makeServeHarness({ logger: logs.layer });
			yield* h.initialize;
			const text = yield* readFixture(h.root, "okf/modules/alpha.md");
			yield* h.open("okf/modules/alpha.md", BROKEN(text));
			yield* h.nextPublish();
			yield* h.nextNotification((n) => n.method === "okfit/bundleChanged");

			// A config change that changes the bundle's entry: the root is revalidated under the fresh handle, not disposed.
			const config = yield* readFixture(h.root, ".okfit.toml");
			yield* writeFixture(h.root, ".okfit.toml", config.replace('status_missing = "off"', 'status_missing = "warn"'));
			yield* notify(h.client, "workspace/didChangeWatchedFiles", {
				changes: [{ uri: h.uriOf(".okfit.toml"), type: 2 }],
			});
			const changed = yield* h.nextNotification((n) => n.method === "okfit/bundleChanged", "5 seconds");
			assert.deepStrictEqual(changed.params, { rootUri: h.uriOf("okf"), reason: "revalidated" });
			const dropped = yield* Effect.flip(
				h.nextNotification(
					(n) => n.method === "okfit/bundleChanged" && (n.params as { reason: string }).reason === "dropped",
					"500 millis",
				),
			);
			assert.strictEqual(dropped, "no notification");

			// The control: removing the folder is still a drop.
			yield* notify(h.client, "workspace/didChangeWorkspaceFolders", {
				event: { added: [], removed: [{ uri: h.uriOf(""), name: "project" }] },
			});
			const removed = yield* h.nextNotification(
				(n) => n.method === "okfit/bundleChanged" && (n.params as { reason: string }).reason === "dropped",
				"5 seconds",
			);
			assert.deepStrictEqual(removed.params, { rootUri: h.uriOf("okf"), reason: "dropped" });
			// The revalidates above ran to the end: none of their chains died.
			assert.deepStrictEqual(chainFailures(logs.lines), []);
		}).pipe(Effect.scoped);
	});

	it.live("publishes generated-at-future for a concept stamped far in the future (#471)", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			// The fixture config turns the lint off (its tests run on TestClock); turn it back on for this one.
			const config = yield* readFixture(h.root, ".okfit.toml");
			yield* writeFixture(
				h.root,
				".okfit.toml",
				config.replace('generated_at_future = "off"', 'generated_at_future = "warn"'),
			);
			yield* h.initialize;
			const alpha = yield* readFixture(h.root, "okf/modules/alpha.md");
			yield* h.open("okf/modules/alpha.md", alpha.replace("2026-01-01T00:00:00Z", "2099-01-01T00:00:00Z"));
			const published = yield* h.drainUntil((p) => p.uri === h.uriOf("okf/modules/alpha.md"));
			assert.ok(published.diagnostics.some((d) => d.code === "generated-at-future"));
		}).pipe(Effect.scoped),
	);

	it.live("a bundle-level diagnostic publishes against the bundle's index.md", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			yield* h.initialize;
			// Remove the Project concept from the overlay: software-project's "exactly one Project" is bundle-level.
			yield* h.open(
				"okf/project.md",
				"---\ntype: Module\ntitle: Was Project\nresource: project.md\nx-okfit-kind: package\n---\n\n# Was Project\n",
			);
			const published = yield* h.drainUntil((p) => p.uri === h.uriOf("okf/index.md"));
			assert.ok(published.diagnostics.length > 0);
		}).pipe(Effect.scoped),
	);

	const PROJECT_AS_MODULE =
		"---\ntype: Module\ntitle: Was Project\nresource: project.md\nx-okfit-kind: package\n---\n\n# Was Project\n";
	const STRAY_PARAGRAPH = (text: string) => text.replace("# LSP Fixture\n", "# LSP Fixture\n\nA stray paragraph.\n");
	const codesOfPublish = (p: { readonly diagnostics: ReadonlyArray<{ readonly code?: unknown }> }) =>
		p.diagnostics.map((d) => String(d.code));

	it.live("a root index diagnostic and a bundle-level one are both shown, whichever changed last (#500)", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			yield* h.initialize;
			const index = yield* readFixture(h.root, "okf/index.md");
			const project = yield* readFixture(h.root, "okf/project.md");
			const rootUri = h.uriOf("okf/index.md");
			yield* h.open("okf/project.md", PROJECT_AS_MODULE);
			const first = yield* h.drainUntil((p) => p.uri === rootUri);
			assert.include(codesOfPublish(first), "software-project/project-missing");

			yield* h.open("okf/index.md", STRAY_PARAGRAPH(index));
			const both = yield* h.drainUntil((p) => p.uri === rootUri);
			assert.include(codesOfPublish(both), "software-project/project-missing");
			assert.include(codesOfPublish(both), "index-malformed");

			yield* h.change("okf/index.md", index, 2);
			const bundleOnly = yield* h.drainUntil((p) => p.uri === rootUri);
			assert.deepStrictEqual(codesOfPublish(bundleOnly), ["software-project/project-missing"]);

			yield* h.change("okf/project.md", project, 2);
			const cleared = yield* h.drainUntil((p) => p.uri === rootUri);
			assert.deepStrictEqual(cleared.diagnostics, []);
		}).pipe(Effect.scoped),
	);

	it.live("one revalidate that changes both keys publishes the root index once", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ delay: "200 millis" });
			yield* h.initialize;
			const index = yield* readFixture(h.root, "okf/index.md");
			const rootUri = h.uriOf("okf/index.md");
			yield* h.open("okf/project.md", PROJECT_AS_MODULE);
			yield* h.open("okf/index.md", STRAY_PARAGRAPH(index));
			const published = yield* h.drainUntil((p) => p.uri === rootUri);
			assert.include(codesOfPublish(published), "software-project/project-missing");
			assert.include(codesOfPublish(published), "index-malformed");
			yield* h.nextNotification((n) => n.method === "okfit/bundleChanged");
			const rest = yield* h.drainPublished;
			assert.strictEqual(rest.filter((p) => p.uri === rootUri).length, 0);
		}).pipe(Effect.scoped),
	);

	it.live("dropping the session clears the root index URI once", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			yield* h.initialize;
			const index = yield* readFixture(h.root, "okf/index.md");
			const rootUri = h.uriOf("okf/index.md");
			yield* h.open("okf/project.md", PROJECT_AS_MODULE);
			yield* h.open("okf/index.md", STRAY_PARAGRAPH(index));
			const both = yield* h.drainUntil((p) => p.uri === rootUri && p.diagnostics.length >= 2);
			assert.isAbove(both.diagnostics.length, 1);
			yield* h.nextNotification((n) => n.method === "okfit/bundleChanged");
			yield* h.drainPublished;
			yield* notify(h.client, "workspace/didChangeWorkspaceFolders", {
				event: { added: [], removed: [{ uri: h.uriOf(""), name: "project" }] },
			});
			yield* h.nextNotification(
				(n) => n.method === "okfit/bundleChanged" && (n.params as { reason?: string }).reason === "dropped",
			);
			const after = (yield* h.drainPublished).filter((p) => p.uri === rootUri);
			assert.deepStrictEqual(after, [{ uri: rootUri, diagnostics: [] }]);
		}).pipe(Effect.scoped),
	);

	it.live("okfit/concepts warms up the bundle when no document has been opened yet", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			yield* h.initialize;
			// No didOpen: the folder's session has never been resolved before this request.
			const result = yield* request<{ readonly bundles: ReadonlyArray<{ readonly root: string }> }>(
				h.client,
				"okfit/concepts",
				{},
			);
			assert.isTrue(result.bundles.length > 0);
			const revalidated = yield* h.nextNotification((n) => n.method === "okfit/bundleChanged");
			assert.deepStrictEqual(revalidated.params, { rootUri: h.uriOf("okf"), reason: "revalidated" });
		}).pipe(Effect.scoped),
	);

	it.live(
		"okfit/concepts re-warms a bundle root after a config change forgets it (production forgetWarmup wiring)",
		() =>
			Effect.gen(function* () {
				// Proves server.ts's own conceptsBox wiring -- registerConcepts's forgetWarmup threaded into
				// the registry's onEntryChanged and onConfigAccepted -- not just the test fixture's copy of it (concepts.test.ts).
				const h = yield* makeServeHarness();
				yield* h.initialize;

				// Warm the root once via okfit/concepts (no document ever opened).
				const first = yield* request<{ readonly bundles: ReadonlyArray<{ readonly root: string }> }>(
					h.client,
					"okfit/concepts",
					{},
				);
				assert.isTrue(first.bundles.length > 0);
				yield* h.nextNotification((n) => n.method === "okfit/bundleChanged");

				// Break the bundle root on disk, then touch the config (a config file event is accepted whatever
				// its content). The registry reports the accepted config to onConfigAccepted -- forgetWarmup runs
				// here, if server.ts wired it; diagnostics.ts's onWatchedFiles schedules a full revalidate on
				// the live session directly (independent of registerConcepts's own warm-up guard), and it fails,
				// since the bundle root is now gone. Drain that notification: it is not the evidence this test needs.
				yield* Effect.promise(() =>
					import("node:fs/promises").then((fs) => fs.rm(`${h.root}/okf`, { recursive: true })),
				);
				const config = yield* readFixture(h.root, ".okfit.toml");
				yield* writeFixture(h.root, ".okfit.toml", `${config}\n`);
				yield* notify(h.client, "workspace/didChangeWatchedFiles", {
					changes: [{ uri: h.uriOf(".okfit.toml"), type: 2 }],
				});
				yield* h.nextNotification((n) => n.method === "okfit/bundleChanged", "2 seconds");

				// A second okfit/concepts request. With forgetWarmup wired, the config event above forgot this
				// root, so this request treats it as unwarmed and schedules its own revalidate attempt -- a
				// second "revalidated" notification beyond the event's own. Without that wiring the root
				// would still read as warmed from the very first request, and this would time out.
				yield* request(h.client, "okfit/concepts", {});
				const rewarmed = yield* h.nextNotification((n) => n.method === "okfit/bundleChanged", "2 seconds");
				assert.deepStrictEqual(rewarmed.params, { rootUri: h.uriOf("okf"), reason: "revalidated" });
			}).pipe(Effect.scoped),
	);

	it.live(
		"okfit/concepts re-warms a root whose entry a command found changed, with no config event (production onEntryChanged wiring)",
		() =>
			Effect.gen(function* () {
				// The other re-warm test goes through `onConfigAccepted` (a watched config file). This one sends no watched-file
				// event, so the only way the root is forgotten is the registry's `onEntryChanged`, which `server.ts` wires to
				// `registerConcepts`'s `forgetWarmup`. The engine does not read a config file again without an event, so the
				// entry changes through the bundle root itself: the project's own bundle is served while its directory is
				// absent (its first revalidate fails and says so), and the entry's state changes when the directory appears.
				const h = yield* makeServeHarness();
				const okf = `${h.root}/okf`;
				yield* Effect.promise(() => rm(okf, { recursive: true }));
				yield* h.initialize;
				const bundleChanged = (n: { readonly method: string }) => n.method === "okfit/bundleChanged";

				// The first request warms the root up: one revalidate, which fails, and the root is recorded as warmed.
				const first = yield* request<{ readonly bundles: ReadonlyArray<unknown> }>(h.client, "okfit/concepts", {});
				assert.strictEqual(first.bundles.length, 0);
				yield* h.nextNotification(bundleChanged, "5 seconds");
				// A second request schedules nothing: the root is warmed, whatever became of its bundle. This is the control
				// the assertion at the end relies on.
				yield* request(h.client, "okfit/concepts", {});
				assert.strictEqual(yield* Effect.flip(h.nextNotification(bundleChanged, "1 second")), "no notification");

				// The directory appears nested past Bundle.load's depth limit (256 levels), so every load of it still fails and
				// the root has no bundle; no file mode changes, so it works whoever runs the test. No watched-file event is
				// sent: a command resolves the set afresh and finds the entry's state changed.
				yield* Effect.sync(() => mkdirSync(`${okf}/${"d/".repeat(260)}`, { recursive: true }));
				// The command reaches the engine (it resolves the set to find the file's bundle) and then refuses, because the
				// bundle holds no concept at the path: a failure, so nothing is written to the fixture.
				const command = yield* Effect.exit(
					Effect.tryPromise(() =>
						h.client.sendRequest("workspace/executeCommand", {
							command: "okfit.lsp.setStatus",
							arguments: [h.uriOf("okf/modules/alpha.md"), "draft"],
						}),
					),
				);
				assert.isTrue(Exit.isFailure(command));
				// The registry's own full revalidate of the fresh handle; it is not the evidence this test needs.
				yield* h.nextNotification(bundleChanged, "5 seconds");
				assert.strictEqual(yield* Effect.flip(h.nextNotification(bundleChanged, "1 second")), "no notification");

				// With `onEntryChanged` wired the root was forgotten, so this request warms it up again. Without it the
				// root still reads as warmed from the first request and nothing is scheduled.
				const again = yield* request<{ readonly bundles: ReadonlyArray<unknown> }>(h.client, "okfit/concepts", {});
				assert.strictEqual(again.bundles.length, 0);
				const rewarmed = yield* h.nextNotification(bundleChanged, "5 seconds");
				assert.deepStrictEqual(rewarmed.params, { rootUri: h.uriOf("okf"), reason: "revalidated" });
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live("a bundle that selects a writing style gets its findings while typing; without one there are none", () =>
		Effect.gen(function* () {
			const typed = (style: string) =>
				Effect.gen(function* () {
					const h = yield* makeServeHarness();
					const config = yield* readFixture(h.root, ".okfit.toml");
					yield* writeFixture(h.root, ".okfit.toml", `[bundle]\n${style}\n${config}`);
					yield* h.initialize;
					const text = yield* readFixture(h.root, "okf/modules/alpha.md");
					yield* h.open("okf/modules/alpha.md");
					// The broken link is the control: it is published with or without a style.
					const long = `Word ${Array.from({ length: 49 }, () => "word").join(" ")}. Run it in order to see.`;
					yield* h.change("okf/modules/alpha.md", `${BROKEN(text)}\n${long}\n`, 2);
					const published = yield* h.nextPublish("5 seconds");
					return published.diagnostics.map(({ code, severity }) => `${code} ${severity}`).sort();
				}).pipe(Effect.scoped);
			assert.deepStrictEqual(yield* typed('style = "plain"'), [
				"broken-links 2",
				"style-avoid 2",
				"style-sentence-length 3",
			]);
			assert.deepStrictEqual(yield* typed(""), ["broken-links 2"]);
		}),
	);
});
