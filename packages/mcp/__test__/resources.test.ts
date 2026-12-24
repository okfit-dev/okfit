import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";
import { copyFixtureProject, copyMountedSetProject } from "./utils/fixtureProject.js";
import type { ProtocolVersion } from "./utils/harness.js";
import { makeHarness } from "./utils/harness.js";

/**
 * The fixture bundle's concept ids, one static resource each (Ruling,
 * task C4). Kept as a literal list rather than re-deriving it from the
 * bundle: a change here should be a deliberate, visible edit to this test,
 * not a silent pass-through of whatever the loader currently produces.
 */
const FIXTURE_CONCEPT_IDS = [
	"computations/gross-margin-period",
	"computations/revenue-ytd",
	"metrics/churn",
	"metrics/gross-margin",
	"metrics/gross-margin-legacy",
	"metrics/revenue",
	"policies/margin-standard",
	"policies/revenue-recognition",
	"skills/run-on-bq",
	"tables/orders",
];

const open = (fixture: "project" | "missing-bundle" = "project") =>
	Effect.gen(function* () {
		const root = yield* copyFixtureProject(fixture);
		const harness = yield* makeHarness(root);
		yield* harness.initialize;
		return { root, harness };
	});

/** The message of a failed read without the roots it ends with, which are the one place it names an absolute path. */
const messageBeforeRoots = ({ error }: { readonly error?: unknown }): string => {
	const { message } = error as { readonly message: string };
	const roots = message.lastIndexOf(" (project_root: ");
	assert.isAtLeast(roots, 0, message);
	return message.slice(0, roots);
};

describe("resources", () => {
	it.effect("lists a static resource for every fixture concept, plus okf://index and okf://bundles", () =>
		Effect.gen(function* () {
			const { harness } = yield* open();
			const resources = yield* harness.listResources;
			const uris = resources.map((resource) => resource.uri);
			assert.ok(uris.includes("okf://index"));
			for (const id of FIXTURE_CONCEPT_IDS) {
				assert.ok(uris.includes(`okf://concept/${id}`), `missing okf://concept/${id}`);
			}
			assert.strictEqual(uris.length, FIXTURE_CONCEPT_IDS.length + 2);
		}).pipe(Effect.scoped),
	);

	it.effect("reads okf://index as the fixture bundle's root index.md verbatim", () =>
		Effect.gen(function* () {
			const { root, harness } = yield* open();
			const expected = readFileSync(join(root, "bundle", "index.md"), "utf8");
			const result = yield* harness.readResource("okf://index");
			assert.strictEqual(result.contents[0]?.text, expected);
			assert.strictEqual(result.contents[0]?.mimeType, "text/markdown");
		}).pipe(Effect.scoped),
	);

	it.effect("reads a nested concept id as that file's full text, frontmatter included", () =>
		Effect.gen(function* () {
			const { root, harness } = yield* open();
			const expected = readFileSync(join(root, "bundle", "metrics", "revenue.md"), "utf8");
			const result = yield* harness.readResource("okf://concept/metrics/revenue");
			assert.strictEqual(result.contents[0]?.text, expected);
			assert.ok(expected.startsWith("---\n"));
			assert.strictEqual(result.contents[0]?.mimeType, "text/markdown");
		}).pipe(Effect.scoped),
	);

	it.effect("fails a read of an unregistered concept uri at the protocol level", () =>
		Effect.gen(function* () {
			const { harness } = yield* open();
			const message = yield* harness.sendRequest("resources/read", { uri: "okf://concept/metrics/nope" });
			assert.ok(message.error !== undefined);
			assert.strictEqual(message.result, undefined);
		}).pipe(Effect.scoped),
	);

	it.effect("fails a read of okf://index when the bundle has no root index.md", () =>
		Effect.gen(function* () {
			const { root, harness } = yield* open();
			yield* Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				yield* fs.remove(path.join(root, "bundle", "index.md"));
			}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);
			const message = yield* harness.sendRequest("resources/read", { uri: "okf://index" });
			assert.ok(message.error !== undefined);
			assert.include(JSON.stringify(message), "no readable index.md");
			assert.notInclude(messageBeforeRoots(message), root);
		}).pipe(Effect.scoped),
	);

	describe("a root index.md that is a symbolic link (OKF 0.3 section 3.2)", () => {
		const SECRET = "# SECRET OUTSIDE INDEX\n";
		/** Replace the fixture's root index.md with a link to `target(outsideDir)`; returns the read response. */
		const readLinked = (target: (outside: string) => string, writeTarget: boolean) =>
			Effect.gen(function* () {
				const { root, harness } = yield* open();
				yield* Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					const path = yield* Path.Path;
					const outside = yield* fs.makeTempDirectoryScoped();
					if (writeTarget) yield* fs.writeFileString(path.join(outside, "index.md"), SECRET);
					const index = path.join(root, "bundle", "index.md");
					yield* fs.remove(index);
					yield* fs.symlink(target(outside), index);
				}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);
				return yield* harness.sendRequest("resources/read", { uri: "okf://index" });
			}).pipe(Effect.scoped);

		it.effect("refuses an index.md linked outside the bundle and never serves the outside text", () =>
			Effect.gen(function* () {
				const message = yield* readLinked((outside) => `${outside}/index.md`, true);
				assert.ok(message.error !== undefined);
				assert.notInclude(JSON.stringify(message), "SECRET OUTSIDE INDEX");
				assert.include(JSON.stringify(message), "links out of the bundle");
			}),
		);

		it.effect("refuses a dangling index.md link", () =>
			Effect.gen(function* () {
				const message = yield* readLinked((outside) => `${outside}/missing.md`, false);
				assert.ok(message.error !== undefined);
				assert.include(JSON.stringify(message), "links out of the bundle");
			}),
		);

		it.effect("refuses an index.md that is a FIFO, and says so, instead of waiting on it (#704)", () =>
			Effect.gen(function* () {
				const { root, harness } = yield* open();
				const index = join(root, "bundle", "index.md");
				rmSync(index);
				assert.strictEqual(spawnSync("mkfifo", [index]).status, 0);
				const message = yield* harness.sendRequest("resources/read", { uri: "okf://index" });
				assert.ok(message.error !== undefined);
				assert.include(JSON.stringify(message), "is not a regular file");
				assert.notInclude(JSON.stringify(message), "links out of the bundle");
			}).pipe(Effect.scoped),
		);

		it.effect("still serves an index.md linked to another file inside the bundle (control)", () =>
			Effect.gen(function* () {
				const { root, harness } = yield* open();
				const expected = readFileSync(join(root, "bundle", "index.md"), "utf8");
				yield* Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					const path = yield* Path.Path;
					yield* fs.copyFile(path.join(root, "bundle", "index.md"), path.join(root, "bundle", "real-index.md"));
					yield* fs.remove(path.join(root, "bundle", "index.md"));
					yield* fs.symlink(path.join(root, "bundle", "real-index.md"), path.join(root, "bundle", "index.md"));
				}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);
				const result = yield* harness.readResource("okf://index");
				assert.strictEqual(result.contents[0]?.text, expected);
			}).pipe(Effect.scoped),
		);
	});

	describe("a concept file that links out of the bundle after boot (OKF 0.3 section 3.2)", () => {
		/** Runs `swap(bundleRoot, outside)` on the real disk after the server booted, then reads `uri`. */
		const readAfter = (
			uri: string,
			swap: (fs: FileSystem.FileSystem, bundle: string, outside: string) => Effect.Effect<void, unknown>,
		) =>
			Effect.gen(function* () {
				const { root, harness } = yield* open();
				yield* Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					const outside = yield* fs.makeTempDirectoryScoped();
					yield* swap(fs, join(root, "bundle"), outside);
				}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);
				const refused = yield* harness.sendRequest("resources/read", { uri });
				return { harness, refused, root };
			});

		const secretFile = (fs: FileSystem.FileSystem, outside: string, text: string) =>
			fs.writeFileString(`${outside}/revenue.md`, text);

		it.effect("refuses a concept replaced by a link out of the bundle, and serves an unchanged one (#460)", () =>
			Effect.gen(function* () {
				const { harness, refused, root } = yield* readAfter("okf://concept/metrics/revenue", (fs, bundle, outside) =>
					Effect.gen(function* () {
						yield* secretFile(fs, outside, "SECRET OUTSIDE CONCEPT");
						yield* fs.remove(`${bundle}/metrics/revenue.md`);
						yield* fs.symlink(`${outside}/revenue.md`, `${bundle}/metrics/revenue.md`);
					}),
				);
				assert.ok(refused.error !== undefined);
				assert.notInclude(JSON.stringify(refused), "SECRET OUTSIDE CONCEPT");
				assert.include(JSON.stringify(refused), "metrics/revenue.md links out of the bundle");
				const churn = yield* harness.readResource("okf://concept/metrics/churn");
				assert.strictEqual(churn.contents[0]?.text, readFileSync(join(root, "bundle", "metrics", "churn.md"), "utf8"));
			}).pipe(Effect.scoped),
		);

		it.effect("refuses a concept whose directory was replaced by a link out of the bundle (#460)", () =>
			Effect.gen(function* () {
				const { harness, refused, root } = yield* readAfter("okf://concept/metrics/revenue", (fs, bundle, outside) =>
					Effect.gen(function* () {
						yield* secretFile(fs, outside, "SECRET OUTSIDE DIR");
						yield* fs.rename(`${bundle}/metrics`, `${bundle}/metrics.moved`);
						yield* fs.symlink(outside, `${bundle}/metrics`);
					}),
				);
				assert.ok(refused.error !== undefined);
				assert.notInclude(JSON.stringify(refused), "SECRET OUTSIDE DIR");
				assert.include(JSON.stringify(refused), "metrics/revenue.md links out of the bundle");
				const orders = yield* harness.readResource("okf://concept/tables/orders");
				assert.strictEqual(orders.contents[0]?.text, readFileSync(join(root, "bundle", "tables", "orders.md"), "utf8"));
			}).pipe(Effect.scoped),
		);

		it.effect("refuses a concept replaced by a dangling link (#460)", () =>
			Effect.gen(function* () {
				const { refused } = yield* readAfter("okf://concept/metrics/revenue", (fs, bundle, outside) =>
					Effect.gen(function* () {
						yield* fs.remove(`${bundle}/metrics/revenue.md`);
						yield* fs.symlink(`${outside}/missing.md`, `${bundle}/metrics/revenue.md`);
					}),
				);
				assert.ok(refused.error !== undefined);
				assert.include(JSON.stringify(refused), "metrics/revenue.md links out of the bundle");
			}).pipe(Effect.scoped),
		);

		it.effect("refuses a concept whose directory was replaced by a dangling link (#460)", () =>
			Effect.gen(function* () {
				const { refused } = yield* readAfter("okf://concept/metrics/revenue", (fs, bundle, outside) =>
					Effect.gen(function* () {
						yield* fs.rename(`${bundle}/metrics`, `${bundle}/metrics.moved`);
						yield* fs.symlink(`${outside}/nowhere`, `${bundle}/metrics`);
					}),
				);
				assert.ok(refused.error !== undefined);
				assert.include(JSON.stringify(refused), "metrics/revenue.md links out of the bundle");
			}).pipe(Effect.scoped),
		);

		it.effect("refuses a concept whose grandparent directory was replaced by a link out (#460)", () =>
			Effect.gen(function* () {
				const root = yield* copyFixtureProject("project");
				yield* Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					yield* fs.makeDirectory(`${root}/bundle/deep/mid`, { recursive: true });
					yield* fs.writeFileString(`${root}/bundle/deep/mid/c.md`, "---\ntype: Metric\ntitle: c\n---\n\n# c\n");
				}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);
				const harness = yield* makeHarness(root);
				yield* harness.initialize;
				const listed = (yield* harness.listResources).map((resource) => resource.uri);
				assert.include(listed, "okf://concept/deep/mid/c");
				yield* Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					const outside = yield* fs.makeTempDirectoryScoped();
					yield* fs.makeDirectory(`${outside}/mid`);
					yield* fs.writeFileString(`${outside}/mid/c.md`, "SECRET GRANDPARENT");
					yield* fs.rename(`${root}/bundle/deep`, `${root}/bundle/deep.moved`);
					yield* fs.symlink(outside, `${root}/bundle/deep`);
				}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);
				const refused = yield* harness.sendRequest("resources/read", { uri: "okf://concept/deep/mid/c" });
				assert.ok(refused.error !== undefined);
				assert.notInclude(JSON.stringify(refused), "SECRET GRANDPARENT");
				assert.include(JSON.stringify(refused), "deep/mid/c.md links out of the bundle");
			}).pipe(Effect.scoped),
		);

		it.effect("answers a concept deleted after boot with a bundle-relative message (#460)", () =>
			Effect.gen(function* () {
				const { refused, root } = yield* readAfter("okf://concept/metrics/revenue", (fs, bundle) =>
					fs.remove(`${bundle}/metrics/revenue.md`),
				);
				assert.ok(refused.error !== undefined);
				assert.include(JSON.stringify(refused), "no readable concept file at metrics/revenue.md");
				assert.notInclude(messageBeforeRoots(refused), root);
			}).pipe(Effect.scoped),
		);

		it.effect("still serves a concept replaced by a link to another file inside the bundle (control)", () =>
			Effect.gen(function* () {
				const { root, harness } = yield* open();
				const expected = readFileSync(join(root, "bundle", "metrics", "revenue.md"), "utf8");
				yield* Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					const bundle = join(root, "bundle");
					yield* fs.copyFile(`${bundle}/metrics/revenue.md`, `${bundle}/real-revenue.md`);
					yield* fs.remove(`${bundle}/metrics/revenue.md`);
					yield* fs.symlink(`${bundle}/real-revenue.md`, `${bundle}/metrics/revenue.md`);
				}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);
				const result = yield* harness.readResource("okf://concept/metrics/revenue");
				assert.strictEqual(result.contents[0]?.text, expected);
			}).pipe(Effect.scoped),
		);
	});

	describe("a file replaced between its resolution and the identity compare (#460)", () => {
		/**
		 * Boots the server, then lets the `nth` `lstat` of the file ending in `suffix` re-save it first (new inode, and
		 * text carrying a sentinel an unconfined read would serve). Both reads first load the
		 * bundle, whose walk and loader lstat the file three times before the resource's own read (the fourth).
		 */
		const RESAVED = "RESAVED-SENTINEL-TEXT";
		const readWhileResaved = (uri: string, suffix: string, nth = 1) =>
			Effect.gen(function* () {
				const root = yield* copyFixtureProject("project");
				let armed = false;
				let fired = false;
				let calls = 0;
				const harness = yield* makeHarness(root, {
					wrapFileSystem: (fs) => ({
						...fs,
						lstat: (target) =>
							armed && !fired && target.endsWith(suffix) && ++calls >= nth
								? Effect.suspend(() => {
										fired = true;
										return fs.readFileString(target).pipe(
											Effect.flatMap((text) =>
												Effect.andThen(fs.remove(target), fs.writeFileString(target, `${text}\n${RESAVED}\n`)),
											),
											Effect.orDie,
										);
									}).pipe(Effect.andThen(fs.lstat(target)))
								: fs.lstat(target),
					}),
				});
				yield* harness.initialize;
				armed = true;
				const message = yield* harness.sendRequest("resources/read", { uri });
				return { message, fired };
			}).pipe(Effect.scoped);

		it.effect("a concept answers 'changed while it was read; try again', never a link verdict", () =>
			Effect.gen(function* () {
				const { message, fired } = yield* readWhileResaved(
					"okf://concept/metrics/revenue",
					"/bundle/metrics/revenue.md",
					4,
				);
				assert.isTrue(fired, "the re-save must have run");
				assert.ok(message.error !== undefined);
				assert.include(JSON.stringify(message), '\\"metrics/revenue.md\\" changed while it was read; try again');
				assert.notInclude(JSON.stringify(message), "links out of the bundle");
				assert.notInclude(JSON.stringify(message), RESAVED);
			}),
		);

		it.effect("okf://index answers 'changed while it was read; try again', never a link verdict", () =>
			Effect.gen(function* () {
				const { message, fired } = yield* readWhileResaved("okf://index", "/bundle/index.md", 4);
				assert.isTrue(fired, "the re-save must have run");
				assert.ok(message.error !== undefined);
				assert.include(JSON.stringify(message), '\\"index.md\\" changed while it was read; try again');
				assert.notInclude(JSON.stringify(message), "links out of the bundle");
				assert.notInclude(JSON.stringify(message), RESAVED);
			}),
		);
	});

	it.effect("boots with only okf://index and okf://bundles listed when the bundle fails to load", () =>
		Effect.gen(function* () {
			const { harness } = yield* open("missing-bundle");
			const resources = yield* harness.listResources;
			assert.deepStrictEqual(
				resources.map((resource) => resource.uri),
				["okf://index", "okf://bundles"],
			);
		}).pipe(Effect.scoped),
	);

	describe("concept resources follow the own bundle without a restart", () => {
		const NEW_CONCEPT =
			"---\ntype: Metric\ntitle: New\ndescription: A metric added after boot.\n---\n\n# New\n\nBody.\n";
		const openWith = (protocolVersion: ProtocolVersion, fixture: "project" | "mounted" = "project") =>
			Effect.gen(function* () {
				const root = fixture === "project" ? yield* copyFixtureProject("project") : yield* copyMountedSetProject();
				const harness = yield* makeHarness(root, { protocolVersion });
				yield* harness.initialize;
				return { root, harness };
			});
		const onDisk = <A>(use: (fs: FileSystem.FileSystem) => Effect.Effect<A, unknown, never>) =>
			Effect.gen(function* () {
				return yield* use(yield* FileSystem.FileSystem);
			}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);
		const uriList = (harness: {
			readonly listResources: Effect.Effect<ReadonlyArray<{ readonly uri: string }>, unknown>;
		}) =>
			harness.listResources.pipe(
				Effect.map((all) => all.map((resource) => resource.uri)),
				Effect.orDie,
			);

		it.effect("lists a concept added after boot once an own-bundle tool call has run, and notifies on 2025-11-25", () =>
			Effect.gen(function* () {
				const { root, harness } = yield* openWith("2025-11-25");
				yield* onDisk((fs) => fs.writeFileString(`${root}/bundle/metrics/new.md`, NEW_CONCEPT));
				assert.notInclude(yield* uriList(harness), "okf://concept/metrics/new");
				yield* harness.callTool("list_concepts", {});
				assert.include(yield* uriList(harness), "okf://concept/metrics/new");
				const read = yield* harness.readResource("okf://concept/metrics/new");
				assert.strictEqual(read.contents[0]?.text, NEW_CONCEPT);
				// The server's own frame, not `sentSoFar` (which is what the client wrote). Only 2025-11-25 sends it: 2026-07-28
				// advertises `listChanged` but delivers the notification to `subscriptions/listen` streams alone.
				const notification = yield* harness.awaitOutboundMethod("notifications/resources/list_changed");
				assert.strictEqual(notification.method, "notifications/resources/list_changed");
			}).pipe(Effect.scoped),
		);

		it.effect("lists a concept added after boot once an own-bundle tool call has run, on 2026-07-28", () =>
			Effect.gen(function* () {
				const { root, harness } = yield* openWith("2026-07-28");
				yield* onDisk((fs) => fs.writeFileString(`${root}/bundle/metrics/new.md`, NEW_CONCEPT));
				assert.notInclude(yield* uriList(harness), "okf://concept/metrics/new");
				yield* harness.callTool("list_concepts", {});
				assert.include(yield* uriList(harness), "okf://concept/metrics/new");
			}).pipe(Effect.scoped),
		);

		it.effect("a call that chose another bundle adds no concept resource", () =>
			Effect.gen(function* () {
				const { harness } = yield* openWith("2025-11-25", "mounted");
				const before = yield* uriList(harness);
				yield* harness.callTool("list_concepts", { bundle: "api" });
				assert.deepStrictEqual(yield* uriList(harness), before);
			}).pipe(Effect.scoped),
		);

		it.effect("reads a concept from the own bundle's root as of the read, after the config moves it", () =>
			Effect.gen(function* () {
				const { root, harness } = yield* openWith("2025-11-25");
				yield* onDisk((fs) =>
					Effect.gen(function* () {
						yield* fs.copy(`${root}/bundle`, `${root}/bundle2`);
						yield* fs.writeFileString(`${root}/bundle2/metrics/churn.md`, NEW_CONCEPT.replace("New", "Second root"));
						const config = `${root}/.config/okfit.toml`;
						const text = yield* fs.readFileString(config);
						yield* fs.writeFileString(config, text.replace('path = "bundle"', 'path = "bundle2"'));
					}),
				);
				const read = yield* harness.readResource("okf://concept/metrics/churn");
				assert.include(read.contents[0]?.text ?? "", "Second root");
			}).pipe(Effect.scoped),
		);

		it.effect("refreshes a listed concept's title once an own-bundle tool call has run after it changed (#583)", () =>
			Effect.gen(function* () {
				const { root, harness } = yield* openWith("2025-11-25");
				const descriptionOf = Effect.gen(function* () {
					const listed = yield* harness.listResources.pipe(Effect.orDie);
					return listed.filter((resource) => resource.uri === "okf://concept/metrics/churn");
				});
				const before = yield* descriptionOf;
				assert.strictEqual(before.length, 1);
				assert.strictEqual(before[0]?.description, "Churn");
				yield* onDisk((fs) =>
					Effect.gen(function* () {
						const file = `${root}/bundle/metrics/churn.md`;
						const text = yield* fs.readFileString(file);
						yield* fs.writeFileString(file, text.replace("title: Churn", "title: Customer churn"));
					}),
				);
				yield* harness.callTool("list_concepts", {});
				const after = yield* descriptionOf;
				// Replaced in place: one entry, never a second one beside the stale title.
				assert.strictEqual(after.length, 1);
				assert.strictEqual(after[0]?.description, "Customer churn");
			}).pipe(Effect.scoped),
		);

		it.effect("answers a deleted concept's resource as unreadable until an own-bundle call has reloaded the list", () =>
			Effect.gen(function* () {
				const { root, harness } = yield* openWith("2025-11-25");
				yield* onDisk((fs) => fs.remove(`${root}/bundle/metrics/churn.md`));
				// Still listed: nothing has reloaded the bundle since the file went.
				assert.include(yield* uriList(harness), "okf://concept/metrics/churn");
				const message = yield* harness.sendRequest("resources/read", { uri: "okf://concept/metrics/churn" });
				assert.ok(message.error !== undefined);
				assert.include(JSON.stringify(message), "no readable concept file at metrics/churn.md");
			}).pipe(Effect.scoped),
		);

		// A removed concept leaves the list and reads as a URI that was never registered, on every revision: the kit's
		// `McpResourceSet` answers a removed URI as core answers an unknown one, whose shape differs by revision.
		for (const version of ["2025-06-18", "2025-11-25", "2026-07-28"] as const) {
			it.effect(
				`a concept deleted from the bundle leaves the list and reads as never registered, and comes back (${version})`,
				() =>
					Effect.gen(function* () {
						const { root, harness } = yield* openWith(version);
						const file = `${root}/bundle/metrics/churn.md`;
						const uri = "okf://concept/metrics/churn";
						const original = readFileSync(file, "utf8");
						const neverRegistered = (yield* harness.sendRequest("resources/read", {
							uri: "okf://concept/metrics/never-registered",
						})).error;
						assert.ok(neverRegistered !== undefined, "control: an unknown URI is an error");
						// The same error with the URI swapped: what a never-registered URI answers.
						const asNeverRegistered = (error: unknown) =>
							JSON.stringify(error).split("metrics/never-registered").join("metrics/churn");

						// Control: listed and readable before the file goes.
						assert.include(yield* uriList(harness), uri);
						assert.strictEqual((yield* harness.readResource(uri)).contents[0]?.text, original);

						yield* onDisk((fs) => fs.remove(file));
						yield* harness.callTool("list_concepts", {});
						assert.notInclude(yield* uriList(harness), uri);
						const gone = yield* harness.sendRequest("resources/read", { uri });
						assert.ok(gone.error !== undefined);
						assert.strictEqual(JSON.stringify(gone.error), asNeverRegistered(neverRegistered));
						assert.notInclude(JSON.stringify(gone), "no readable concept file");
						// The rest of the bundle is untouched.
						assert.include(yield* uriList(harness), "okf://concept/metrics/revenue");

						yield* onDisk((fs) => fs.writeFileString(file, original));
						yield* harness.callTool("list_concepts", {});
						assert.include(yield* uriList(harness), uri);
						assert.strictEqual((yield* harness.readResource(uri)).contents[0]?.text, original);
					}).pipe(Effect.scoped),
			);
		}

		it.effect("announces one list_changed when the list changed and none when it did not (2025-11-25)", () =>
			Effect.gen(function* () {
				const { root, harness } = yield* openWith("2025-11-25");
				const file = `${root}/bundle/metrics/churn.md`;
				const original = readFileSync(file, "utf8");
				// The harness counts cumulatively since it was made, so each assertion below is a running total. Control: the
				// total is zero at boot, so a later total of one is the call's own announcement.
				const announced = harness.receivedCount("notifications/resources/list_changed");
				assert.strictEqual(
					yield* announced,
					0,
					"control: nothing is announced at boot, so a later count is the calls' own",
				);

				yield* harness.callTool("list_concepts", {});
				assert.strictEqual(yield* announced, 0, "an own-bundle call that changed nothing announces nothing");

				yield* onDisk((fs) => fs.remove(file));
				yield* harness.callTool("list_concepts", {});
				assert.strictEqual(yield* announced, 1, "a removed concept is one announcement");

				yield* harness.callTool("list_concepts", {});
				assert.strictEqual(yield* announced, 1, "the same bundle again announces nothing");

				yield* onDisk((fs) => fs.writeFileString(file, original));
				yield* harness.callTool("list_concepts", {});
				assert.strictEqual(yield* announced, 2, "a concept put back is one announcement");
			}).pipe(Effect.scoped),
		);

		it.effect(
			"a project with no bundle of its own lists okf://index and okf://bundles, and okf://index points at them",
			() =>
				Effect.gen(function* () {
					const root = yield* copyMountedSetProject({ own: false });
					const harness = yield* makeHarness(root);
					yield* harness.initialize;
					assert.deepStrictEqual(yield* uriList(harness), ["okf://index", "okf://bundles"]);
					const index = yield* harness.readResource("okf://index");
					assert.strictEqual(
						index.contents[0]?.text,
						"This project has no bundle of its own. Read okf://bundles or call list_bundles, then pass a bundle name to the tools.",
					);
				}).pipe(Effect.scoped),
		);

		it.effect("answers a concept that stopped being one as unreadable, never its file text", () =>
			Effect.gen(function* () {
				const { root, harness } = yield* openWith("2025-11-25");
				yield* onDisk((fs) => fs.writeFileString(`${root}/bundle/metrics/churn.md`, "STRIPPED, no frontmatter\n"));
				const message = yield* harness.sendRequest("resources/read", { uri: "okf://concept/metrics/churn" });
				assert.ok(message.error !== undefined);
				assert.include(JSON.stringify(message), "no readable concept file at metrics/churn.md");
				assert.notInclude(JSON.stringify(message), "STRIPPED");
			}).pipe(Effect.scoped),
		);

		it.effect("answers the okfit init refusal when the own bundle vanished after boot, with no file text", () =>
			Effect.gen(function* () {
				const { root, harness } = yield* openWith("2025-11-25");
				yield* onDisk((fs) => fs.remove(`${root}/bundle`, { recursive: true }));
				const message = yield* harness.sendRequest("resources/read", { uri: "okf://concept/metrics/churn" });
				assert.ok(message.error !== undefined);
				assert.include(JSON.stringify(message), "okfit init");
				assert.notInclude(JSON.stringify(message), "Churn is the count");
			}).pipe(Effect.scoped),
		);

		it.effect("validate_bundle lists a concept added after boot", () =>
			Effect.gen(function* () {
				const { root, harness } = yield* openWith("2025-11-25");
				yield* onDisk((fs) => fs.writeFileString(`${root}/bundle/metrics/new.md`, NEW_CONCEPT));
				yield* harness.callTool("validate_bundle", {});
				assert.include(yield* uriList(harness), "okf://concept/metrics/new");
				const read = yield* harness.readResource("okf://concept/metrics/new");
				assert.strictEqual(read.contents[0]?.text, NEW_CONCEPT);
			}).pipe(Effect.scoped),
		);

		it.effect("validate_bundle with all: true lists the own bundle's new concept", () =>
			Effect.gen(function* () {
				const root = yield* copyMountedSetProject();
				const harness = yield* makeHarness(root);
				yield* harness.initialize;
				yield* onDisk((fs) => fs.writeFileString(`${root}/okf/metrics/new.md`, NEW_CONCEPT));
				yield* harness.callTool("validate_bundle", { all: true });
				assert.include(yield* uriList(harness), "okf://concept/metrics/new");
			}).pipe(Effect.scoped),
		);

		it.effect("validate_bundle with stand-in documents registers nothing for them", () =>
			Effect.gen(function* () {
				const { harness } = yield* openWith("2025-11-25");
				yield* harness.callTool("validate_bundle", { documents: [{ path: "metrics/standin.md", text: NEW_CONCEPT }] });
				assert.notInclude(yield* uriList(harness), "okf://concept/metrics/standin");
			}).pipe(Effect.scoped),
		);

		it.effect("validate_bundle of another bundle registers nothing", () =>
			Effect.gen(function* () {
				const { harness } = yield* openWith("2025-11-25", "mounted");
				const before = yield* uriList(harness);
				yield* harness.callTool("validate_bundle", { bundle: "api" });
				assert.deepStrictEqual(yield* uriList(harness), before);
			}).pipe(Effect.scoped),
		);
	});
});
