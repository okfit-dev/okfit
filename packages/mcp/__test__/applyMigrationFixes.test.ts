import { appendFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, PlatformError } from "effect";
import { makeHarness } from "./utils/harness.js";
import { MOUNTED_ROOTED, ROOTED, copyMigratableSetProject, copyRootOnlyProject } from "./utils/migrationProject.js";
import { treeDigest } from "./utils/treeDigest.js";

interface Fixes {
	readonly root: string;
	readonly target: string;
	readonly applied: ReadonlyArray<{ readonly path: string; readonly fixes: ReadonlyArray<string> }>;
	readonly refused: ReadonlyArray<{ readonly file: string; readonly code: string; readonly reason: string }>;
	readonly drifts: ReadonlyArray<string>;
	readonly dry_run: boolean;
}

const setup = Effect.gen(function* () {
	const root = yield* copyRootOnlyProject;
	const harness = yield* makeHarness(root);
	yield* harness.initialize;
	return { root, harness };
});

const read = (file: string) => readFileSync(file, "utf8");

describe("apply_migration_fixes", () => {
	it.effect("dry_run plans both fixes and writes nothing (#489)", () =>
		Effect.gen(function* () {
			const { root, harness } = yield* setup;
			const before = [read(`${root}/bundle/${ROOTED}`), read(`${root}/bundle/index.md`)];
			const result = yield* harness.callTool("apply_migration_fixes", { target: "0.3", dry_run: true });
			assert.notOk(result.isError);
			const data = result.structuredContent as Fixes;
			assert.isTrue(data.dry_run);
			assert.deepStrictEqual(data.applied.find((a) => a.path === ROOTED)?.fixes, ["root-relative-path"]);
			assert.deepStrictEqual(data.applied.find((a) => a.path === "index.md")?.fixes, ["okf-version"]);
			assert.deepStrictEqual([read(`${root}/bundle/${ROOTED}`), read(`${root}/bundle/index.md`)], before);
		}).pipe(Effect.scoped),
	);

	it.effect(
		"without dry_run the fixes are written, and validate_bundle with target then reports no fixable finding",
		() =>
			Effect.gen(function* () {
				const { root, harness } = yield* setup;
				const result = yield* harness.callTool("apply_migration_fixes", { target: "0.3" });
				assert.notOk(result.isError);
				assert.isFalse((result.structuredContent as Fixes).dry_run);
				assert.include(read(`${root}/bundle/${ROOTED}`), "](/");
				assert.include(read(`${root}/bundle/index.md`), 'okf_version: "0.3"');
				const after = yield* harness.callTool("validate_bundle", { target: "0.3", now: "2026-10-01T00:00:00Z" });
				const diagnostics = (
					after.structuredContent as { diagnostics: ReadonlyArray<{ source: string; fix?: string }> }
				).diagnostics;
				assert.notOk(diagnostics.some((d) => d.source === "migrate" && d.fix !== undefined));
			}).pipe(Effect.scoped),
	);

	it.effect("a second call plans nothing", () =>
		Effect.gen(function* () {
			const { harness } = yield* setup;
			yield* harness.callTool("apply_migration_fixes", { target: "0.3" });
			const again = yield* harness.callTool("apply_migration_fixes", { target: "0.3" });
			assert.notOk(again.isError);
			assert.deepStrictEqual((again.structuredContent as Fixes).applied, []);
		}).pipe(Effect.scoped),
	);

	it.effect("a refused fix is data, not an error", () =>
		Effect.gen(function* () {
			const { root, harness } = yield* setup;
			const before = read(`${root}/bundle/index.md`);
			const result = yield* harness.callTool("apply_migration_fixes", { target: "0.3", only: ["okf-version"] });
			assert.notOk(result.isError);
			const data = result.structuredContent as Fixes;
			const refusal = data.refused.find((r) => r.file === "index.md");
			assert.isDefined(refusal);
			// An agent calls a tool, not a command line, so the text names none of the command's flags.
			assert.match(
				refusal?.reason ?? "",
				/^\d+ reference\(s\) in the bundle still resolve only from its root, so the version is not declared; fix them first, or apply every safe fix of the bundle at once$/,
			);
			assert.deepStrictEqual(data.applied, []);
			assert.strictEqual(read(`${root}/bundle/index.md`), before);
		}).pipe(Effect.scoped),
	);

	it.effect("files narrows the fixes; an unknown target is refused naming it", () =>
		Effect.gen(function* () {
			const { root, harness } = yield* setup;
			const bad = yield* harness.callTool("apply_migration_fixes", { target: "0.3", files: ["no/such"] });
			assert.ok(bad.isError);
			const text = bad.content[0]?.text ?? "";
			assert.include(text, "no/such");
			assert.include(text, "list_concepts");
			const index = read(`${root}/bundle/index.md`);
			const narrowed = yield* harness.callTool("apply_migration_fixes", {
				target: "0.3",
				files: ["metrics/rooted"],
			});
			assert.notOk(narrowed.isError);
			assert.deepStrictEqual(
				(narrowed.structuredContent as Fixes).applied.map((a) => a.path),
				[ROOTED],
			);
			assert.strictEqual(read(`${root}/bundle/index.md`), index);
		}).pipe(Effect.scoped),
	);

	it.effect("the tool never writes generated.at, verified or the config", () =>
		Effect.gen(function* () {
			const { root, harness } = yield* setup;
			const fs = yield* FileSystem.FileSystem;
			const files = (yield* fs.readDirectory(`${root}/bundle`, { recursive: true }))
				.filter((f) => f.endsWith(".md"))
				.map((f) => `${root}/bundle/${f}`);
			// Only the lines a fix must never touch: a fix legitimately rewrites links and declares the version.
			const trust = (file: string) =>
				read(file)
					.split("\n")
					.filter((line) => /verified|generated|integrity|^\s+(at|by|body)\b/.test(line));
			const config = `${root}/.config/okfit.toml`;
			const before = files.map((f) => [f, trust(f)] as const);
			const configBefore = read(config);
			const result = yield* harness.callTool("apply_migration_fixes", { target: "0.3" });
			assert.notOk(result.isError);
			assert.isAbove((result.structuredContent as Fixes).applied.length, 0);
			for (const [file, lines] of before) assert.deepStrictEqual(trust(file), lines, file);
			assert.strictEqual(read(config), configBefore);
		}).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
	);

	it.effect("a write that fails on the third file is an error naming the files already written", () =>
		Effect.gen(function* () {
			const root = yield* copyRootOnlyProject;
			let renames = 0;
			const harness = yield* makeHarness(root, {
				wrapFileSystem: (fs) => ({
					...fs,
					rename: (from, to) =>
						++renames >= 3
							? Effect.fail(
									PlatformError.systemError({
										_tag: "PermissionDenied",
										module: "FileSystem",
										method: "rename",
										pathOrDescriptor: String(to),
									}),
								)
							: fs.rename(from, to),
				}),
			});
			yield* harness.initialize;
			const preview = yield* harness.callTool("apply_migration_fixes", { target: "0.3", dry_run: true });
			const order = (preview.structuredContent as Fixes).applied
				.map((a) => a.path)
				.filter((path) => path !== "index.md");
			assert.isAtLeast(order.length, 3);
			const index = read(`${root}/bundle/index.md`);
			const result = yield* harness.callTool("apply_migration_fixes", { target: "0.3" });
			assert.ok(result.isError);
			const text = result.content[0]?.text ?? "";
			assert.include(text, `already written: ${order[0]}, ${order[1]}`);
			assert.include(text, `could not write ${order[2]}`);
			assert.notInclude(text, "no file was written");
			assert.match(text, /already written: [^\n]*\. Fix the cause/);
			assert.strictEqual(read(`${root}/bundle/index.md`), index);
		}).pipe(Effect.scoped),
	);

	it.effect("a symlink inside the bundle is refused as data and nothing is written through it", () =>
		Effect.gen(function* () {
			const { root, harness } = yield* setup;
			mkdirSync(`${root}/bundle/alias`, { recursive: true });
			symlinkSync(`../${ROOTED}`, `${root}/bundle/alias/rooted.md`);
			const result = yield* harness.callTool("apply_migration_fixes", { target: "0.3", files: ["alias/rooted"] });
			assert.notOk(result.isError);
			const data = result.structuredContent as Fixes;
			assert.deepStrictEqual(data.applied, []);
			assert.isTrue(
				data.refused.some((r) => r.file === "alias/rooted.md" && r.reason.includes(`is a link to ${ROOTED}`)),
			);
			assert.notInclude(read(`${root}/bundle/${ROOTED}`), "](/");
		}).pipe(Effect.scoped),
	);

	it.effect(
		"a file that is not valid UTF-8 is refused in the tool's failure form, naming the file, and nothing is written",
		() =>
			Effect.gen(function* () {
				const { root, harness } = yield* setup;
				const file = `${root}/bundle/${ROOTED}`;
				appendFileSync(file, Buffer.from([0xff, 0xfe, 0x20, 0x62, 0x61, 0x64]));
				const before = [readFileSync(file), readFileSync(`${root}/bundle/index.md`)];
				const result = yield* harness.callTool("apply_migration_fixes", { target: "0.3" });
				assert.ok(result.isError);
				const text = result.content[0]?.text ?? "";
				assert.include(text, ROOTED);
				assert.include(text, "not valid UTF-8");
				assert.include(text, "no file was written");
				assert.deepStrictEqual([readFileSync(file), readFileSync(`${root}/bundle/index.md`)], before);
			}).pipe(Effect.scoped),
	);

	it.effect("documents is not an input", () =>
		Effect.gen(function* () {
			const { harness } = yield* setup;
			const result = yield* harness.callTool("apply_migration_fixes", { target: "0.3", documents: [] });
			assert.ok(result.isError);
			assert.include(result.content[0]?.text ?? "", "documents");
		}).pipe(Effect.scoped),
	);
});

describe("apply_migration_fixes on a chosen bundle", () => {
	const open = Effect.gen(function* () {
		const root = yield* copyMigratableSetProject;
		const harness = yield* makeHarness(root);
		yield* harness.initialize;
		return { root, harness };
	});

	it.effect("rewrites the file of a read-write bundle and nothing under okf/ or knowledge/", () =>
		Effect.gen(function* () {
			const { root, harness } = yield* open;
			const [okf, knowledge] = [yield* treeDigest(`${root}/okf`), yield* treeDigest(`${root}/mounts/knowledge`)];
			const result = yield* harness.callTool("apply_migration_fixes", { bundle: "api", target: "0.3" });
			assert.notOk(result.isError, result.content[0]?.text);
			const data = result.structuredContent as Fixes & { readonly bundle: string };
			assert.strictEqual(data.bundle, "api");
			assert.isTrue(data.root.endsWith("mounts/notes/api"));
			assert.deepStrictEqual(data.applied.find((a) => a.path === MOUNTED_ROOTED.api)?.fixes, ["root-relative-path"]);
			assert.include(read(`${root}/mounts/notes/api/${MOUNTED_ROOTED.api}`), "](/decisions/shared.md)");
			assert.strictEqual(yield* treeDigest(`${root}/okf`), okf);
			assert.strictEqual(yield* treeDigest(`${root}/mounts/knowledge`), knowledge);
		}).pipe(Effect.scoped),
	);

	it.effect("refuses a read-only bundle as before and leaves its tree unchanged; a dry run returns a plan", () =>
		Effect.gen(function* () {
			const { root, harness } = yield* open;
			const before = yield* treeDigest(`${root}/mounts/knowledge`);
			const write = yield* harness.callTool("apply_migration_fixes", { bundle: "infra", target: "0.3" });
			assert.isTrue(write.isError);
			assert.include(write.content[0]?.text ?? "", "is read-only");
			assert.include(write.content[0]?.text ?? "", "no file was written");
			assert.strictEqual(yield* treeDigest(`${root}/mounts/knowledge`), before);
			const dry = yield* harness.callTool("apply_migration_fixes", { bundle: "infra", target: "0.3", dry_run: true });
			assert.notOk(dry.isError, dry.content[0]?.text);
			const data = dry.structuredContent as Fixes & { readonly bundle: string };
			assert.strictEqual(data.bundle, "infra");
			assert.isTrue(data.dry_run);
			assert.deepStrictEqual(data.applied.find((a) => a.path === MOUNTED_ROOTED.infra)?.fixes, ["root-relative-path"]);
			assert.strictEqual(yield* treeDigest(`${root}/mounts/knowledge`), before);
		}).pipe(Effect.scoped),
	);

	it.effect("refuses a bundle only its own config makes read-only, names that config, and lists it so", () =>
		Effect.gen(function* () {
			const { root, harness } = yield* open;
			const config = `${root}/mounts/notes/api/okfit.toml`;
			writeFileSync(config, read(config).replace("[bundle]\n", '[bundle]\naccess = "read"\n'));
			const before = yield* treeDigest(`${root}/mounts/notes`);
			const write = yield* harness.callTool("apply_migration_fixes", { bundle: "api", target: "0.3" });
			assert.isTrue(write.isError);
			const text = write.content[0]?.text ?? "";
			assert.include(text, 'Its own okfit.toml sets access = "read"');
			assert.include(text, "no file was written");
			assert.include(text, "the repository that holds it");
			assert.strictEqual(yield* treeDigest(`${root}/mounts/notes`), before);
			const listed = (yield* harness.callTool("list_bundles", {})).structuredContent as {
				readonly bundles: ReadonlyArray<{ name: string; access: string; read_only_by?: ReadonlyArray<string> }>;
			};
			const by = (name: string) => {
				const row = listed.bundles.find((bundle) => bundle.name === name);
				return [row?.access, row?.read_only_by];
			};
			assert.deepStrictEqual(by("api"), ["read", ["okfit.toml"]]);
			assert.deepStrictEqual(by("infra"), ["read", ["knowledge"]]);
			assert.deepStrictEqual(by("broken"), ["read", ["okfit.toml"]]);
			assert.deepStrictEqual(by("okf"), ["read-write", undefined]);
		}).pipe(Effect.scoped),
	);

	it.effect("a selection the set cannot answer is data, never isError, and writes nothing", () =>
		Effect.gen(function* () {
			const { root, harness } = yield* open;
			const before = yield* treeDigest(`${root}/mounts`);
			for (const [bundle, tag] of [
				["nope", "UnknownBundle"],
				["ghost", "BundleNotMounted"],
			] as const) {
				const result = yield* harness.callTool("apply_migration_fixes", { bundle, target: "0.3" });
				assert.notOk(result.isError, bundle);
				const out = result.structuredContent as { ok: boolean; error: { _tag: string } };
				assert.isFalse(out.ok);
				assert.strictEqual(out.error._tag, tag);
			}
			assert.strictEqual(yield* treeDigest(`${root}/mounts`), before);
		}).pipe(Effect.scoped),
	);

	it.effect("without a bundle it still acts on the own bundle and names it", () =>
		Effect.gen(function* () {
			const { harness } = yield* open;
			const result = yield* harness.callTool("apply_migration_fixes", { target: "0.3", dry_run: true });
			assert.notOk(result.isError, result.content[0]?.text);
			assert.strictEqual((result.structuredContent as { bundle: string }).bundle, "okf");
		}).pipe(Effect.scoped),
	);
});
