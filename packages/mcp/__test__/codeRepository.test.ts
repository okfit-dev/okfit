import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { copyMountedSetProject } from "./utils/fixtureProject.js";
import { makeHarness } from "./utils/harness.js";

interface Report {
	readonly exit_code: number;
	readonly diagnostics: ReadonlyArray<{ readonly bundle?: string; readonly file?: string }>;
	readonly bundles: ReadonlyArray<{ readonly name: string; readonly uncounted?: { readonly errors: number } }>;
}
interface Listed {
	readonly bundles: ReadonlyArray<{
		readonly name: string;
		readonly access: string;
		readonly state: string;
		readonly reason?: string;
		readonly read_only_by?: ReadonlyArray<string>;
	}>;
}

/** A project that mounts, writable, the code repository `lib`, whose own bundle holds one conformance error. */
const opened = Effect.gen(function* () {
	const root = yield* copyMountedSetProject();
	const fs = yield* FileSystem.FileSystem;
	const config = `${root}/.config/okfit.toml`;
	yield* fs.writeFileString(
		config,
		`${yield* fs.readFileString(config)}\n[checkouts.lib]\nrepo = "acme/lib"\npath = "mounts/lib"\naccess = "read-write"\n`,
	);
	yield* fs.makeDirectory(`${root}/mounts/lib/.config`, { recursive: true });
	yield* fs.makeDirectory(`${root}/mounts/lib/okf`);
	yield* fs.writeFileString(`${root}/mounts/lib/.config/okfit.toml`, '[bundle]\npath = "okf"\nprofile = "none"\n');
	yield* fs.writeFileString(`${root}/mounts/lib/okf/open.md`, "---\ntype: Note\n");
	const harness = yield* makeHarness(root);
	yield* harness.initialize;
	return { ...harness, root };
}).pipe(Effect.provide(NodeFileSystem.layer));

describe("a mounted code repository over MCP", () => {
	it.effect("validate_bundle counts its findings apart over the set, and lists them when it is named", () =>
		Effect.gen(function* () {
			const harness = yield* opened;
			const all = (yield* harness.callTool("validate_bundle", { all: true })).structuredContent as unknown as Report;
			assert.isFalse(all.diagnostics.some((d) => d.bundle === "lib"));
			assert.isAbove(all.bundles.find((b) => b.name === "lib")?.uncounted?.errors ?? 0, 0);
			const named = (yield* harness.callTool("validate_bundle", { bundle: "lib" }))
				.structuredContent as unknown as Report;
			assert.strictEqual(named.exit_code, 2);
			assert.isTrue(named.diagnostics.some((d) => d.file === "open.md"));
			assert.isUndefined(named.bundles[0]?.uncounted);
		}).pipe(Effect.scoped),
	);

	it.effect("list_bundles says what holds it read-only, and why another is not mounted", () =>
		Effect.gen(function* () {
			const harness = yield* opened;
			const { bundles } = (yield* harness.callTool("list_bundles", {})).structuredContent as unknown as Listed;
			const lib = bundles.find((b) => b.name === "lib");
			assert.deepStrictEqual([lib?.state, lib?.access, lib?.read_only_by], ["present", "read", ["code repository"]]);
			assert.isUndefined(lib?.reason);
			assert.strictEqual(bundles.find((b) => b.name === "ghost")?.reason, "nothing is at its path");
		}).pipe(Effect.scoped),
	);

	it.effect("stale_report over the set passes over one that cannot be read, and says so in its row", () =>
		Effect.gen(function* () {
			const harness = yield* opened;
			const fs = yield* FileSystem.FileSystem;
			yield* fs.chmod(`${harness.root}/mounts/lib/okf/open.md`, 0);
			const answer = yield* harness.callTool("stale_report", { all: true });
			const { bundles } = answer.structuredContent as unknown as Listed;
			assert.strictEqual(bundles.find((b) => b.name === "lib")?.reason, "it could not be read");
			assert.isUndefined(bundles.find((b) => b.name === "infra")?.reason);
		}).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
	);

	it.effect("a write into it is refused, and a call on a bundle that is not mounted says why", () =>
		Effect.gen(function* () {
			const harness = yield* opened;
			const refused = yield* harness.callTool("apply_migration_fixes", { bundle: "lib", target: "0.3" });
			assert.include(JSON.stringify(refused), "code repository");
			const ghost = yield* harness.callTool("list_concepts", { bundle: "ghost" });
			assert.include(JSON.stringify(ghost.structuredContent), "nothing is at its path");
		}).pipe(Effect.scoped),
	);
});
