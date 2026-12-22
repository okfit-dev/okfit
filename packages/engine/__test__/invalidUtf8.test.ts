import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import type { ActorPattern } from "@okfit/core";
import { Bundle, OkfitConfig } from "@okfit/core";
import { DateTime, Effect, Layer } from "effect";
import { planMigrationFixes } from "../src/migrate/fix.js";
import { runMove } from "../src/move/run.js";
import { syncIndex } from "../src/sync/index.js";
import { stampPublication } from "../src/sync/publication.js";
import { runRevoke, runVerify } from "../src/verify/run.js";
import { entryOf, setOf } from "./utils/entry.js";
import { identityConfigGet } from "./utils/gitIdentity.js";
import { TestPlatform } from "./utils/platform.js";

/**
 * A file that is not valid UTF-8 is a user-data problem. The bundle loader decodes leniently (a bad byte becomes
 * U+FFFD), so the loader never fails on it; the strict read of each writer (`AtomicFile.readText`) is what refuses it,
 * with a typed `PlatformError` of reason `InvalidData` that names the file, and nothing is written. Each test here
 * asserts the failure and that every file in the bundle is byte-identical afterwards.
 */

const AT = DateTime.makeUnsafe("2026-09-16T12:00:00Z");
const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, {
	types: { Decision: {}, Module: {}, Publication: {} },
	actors: { humans: ["human:ada" as ActorPattern] },
	extensions: {},
});
const platform = Layer.mergeAll(Git.layerTest({ configGet: identityConfigGet }), TestPlatform);

/** A lone `0xFF` is never valid UTF-8. */
const BAD_BYTES = Uint8Array.from([0xff, 0xfe, 0x20, 0x62, 0x61, 0x64]);
const withBadBytes = (text: string): Uint8Array => Buffer.concat([Buffer.from(text, "utf8"), BAD_BYTES]);
/** UTF-16 little endian with its byte-order mark (`FF FE`). */
const utf16 = (text: string): Uint8Array => Buffer.from(`﻿${text}`, "utf16le");

type Files = Record<string, string | Uint8Array>;

/** Every file under `dir`, bundle-relative, as exact bytes. */
const snapshot = async (dir: string, base = dir): Promise<Record<string, string>> => {
	const out: Record<string, string> = {};
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) Object.assign(out, await snapshot(full, base));
		else out[full.slice(base.length + 1)] = (await readFile(full)).toString("hex");
	}
	return out;
};

const withBundle = <A, E, R>(files: Files, use: (root: string) => Effect.Effect<A, E, R>) =>
	Effect.gen(function* () {
		const root = yield* Effect.promise(async () => realpath(await mkdtemp(join(tmpdir(), "okfit-utf8-"))));
		yield* Effect.addFinalizer(() => Effect.promise(() => rm(root, { recursive: true, force: true })));
		for (const [name, content] of Object.entries(files)) {
			yield* Effect.promise(async () => {
				await mkdir(join(root, name, ".."), { recursive: true });
				await writeFile(join(root, name), content);
			});
		}
		return yield* use(root);
	}).pipe(Effect.scoped);

/** Run `effect`, which must fail with a `PlatformError` `InvalidData` naming `file`; then every byte must be unchanged. */
const assertRefusedUnchanged = <A, R>(root: string, file: string, effect: Effect.Effect<A, unknown, R>) =>
	Effect.gen(function* () {
		const before = yield* Effect.promise(() => snapshot(root));
		const error = (yield* Effect.flip(effect)) as {
			readonly _tag: string;
			readonly message: string;
			readonly reason: { readonly _tag: string };
		};
		assert.strictEqual(error._tag, "PlatformError");
		assert.strictEqual(error.reason._tag, "InvalidData");
		assert.include(error.message, join(root, file));
		assert.include(error.message, "not valid UTF-8");
		assert.deepStrictEqual(yield* Effect.promise(() => snapshot(root)), before);
	});

const decision = (title: string, body: string): string =>
	`---\ntype: Decision\ntitle: ${title}\n---\n\n# ${title}\n\n${body}\n`;

describe("a file that is not valid UTF-8 is refused by name and left byte-identical", () => {
	it.effect("okfit verify", () =>
		withBundle({ "decisions/a.md": withBadBytes(decision("A", "Body.")) }, (root) =>
			assertRefusedUnchanged(
				root,
				"decisions/a.md",
				runVerify({
					id: "decisions/a",
					bundleRoot: root,
					entry: entryOf(root, "read-write"),
					projectRoot: root,
					config,
					at: AT,
					dryRun: false,
				}).pipe(Effect.provide(platform)),
			),
		),
	);

	it.effect("okfit verify --revoke", () =>
		withBundle({ "decisions/a.md": withBadBytes(decision("A", "Body.")) }, (root) =>
			assertRefusedUnchanged(
				root,
				"decisions/a.md",
				runRevoke({
					id: "decisions/a",
					bundleRoot: root,
					entry: entryOf(root, "read-write"),
					projectRoot: root,
					config,
					dryRun: false,
				}).pipe(Effect.provide(platform)),
			),
		),
	);

	it.effect("the publication stamp", () => {
		const module = (name: string) => `---\ntype: Module\ntitle: ${name}\n---\n\n# ${name}\n`;
		const publication =
			"---\ntype: Publication\nresource: page.md\nx-okfit-surface: surfaces/s\nx-okfit-renders:\n  - path: ../modules/a.md\n---\n\nNotes.\n";
		return withBundle(
			{
				"modules/a.md": module("A"),
				"publications/p.md": withBadBytes(publication),
			},
			(root) =>
				assertRefusedUnchanged(
					root,
					"publications/p.md",
					stampPublication({
						bundleRoot: root,
						entry: entryOf(root, "read-write"),
						id: "publications/p",
						dryRun: false,
					}).pipe(Effect.provide(TestPlatform)),
				),
		);
	});

	it.effect("okfit mv, which plans every rewrite before it writes one", () =>
		withBundle(
			{
				"index.md": "# Index\n",
				"decisions/a.md": withBadBytes(decision("A", "See [b](b.md).")),
				"decisions/b.md": decision("B", "Body."),
			},
			(root) =>
				assertRefusedUnchanged(
					root,
					"decisions/a.md",
					runMove({
						from: "decisions/b",
						to: "decisions/beta",
						cwd: root,
						bundleRoot: root,
						entry: entryOf(root, "read-write"),
						set: setOf([entryOf(root, "read-write")]),
						config,
						now: AT,
						dryRun: false,
					}).pipe(Effect.provide(TestPlatform)),
				),
		),
	);

	it.effect("the migration plan", () =>
		withBundle(
			{
				"index.md": '---\nokf_version: "0.2"\n---\n\n# Root\n',
				"x.md": "---\ntype: note\n---\n\nRoot x\n",
				"a/one.md": withBadBytes("---\ntype: note\n---\n\nSee [x](x.md).\n"),
			},
			(root) =>
				assertRefusedUnchanged(
					root,
					"a/one.md",
					Effect.gen(function* () {
						const bundle = yield* Bundle.load({ root });
						return yield* planMigrationFixes({ bundle, config: OkfitConfig.DEFAULTS, target: "0.3", now: AT });
					}).pipe(Effect.provide(TestPlatform)),
				),
		),
	);

	it.effect("sync's reserved-file read: an index.md that is not valid UTF-8 is refused by name", () =>
		withBundle(
			{
				"index.md": withBadBytes("# Index\n\n* [A](a.md)\n"),
				"a.md": "---\ntype: Module\ntitle: A\n---\n\n# A\n",
			},
			(root) =>
				assertRefusedUnchanged(
					root,
					"index.md",
					Effect.gen(function* () {
						const bundle = yield* Bundle.load({ root });
						return yield* syncIndex(bundle, false);
					}).pipe(Effect.provide(TestPlatform)),
				),
		),
	);

	it.effect(
		"a UTF-16 file with a byte-order mark never loads as a concept, so verify names the concept and writes nothing",
		() =>
			withBundle({ "decisions/a.md": utf16(decision("A", "Body.")) }, (root) =>
				Effect.gen(function* () {
					const before = yield* Effect.promise(() => snapshot(root));
					// The loader decodes the file as lenient UTF-8: NUL-separated text has no frontmatter fence, so it is
					// not a concept and the strict read is never reached. What actually happens is a typed not-found.
					const error = yield* Effect.flip(
						runVerify({
							id: "decisions/a",
							bundleRoot: root,
							entry: entryOf(root, "read-write"),
							projectRoot: root,
							config,
							at: AT,
							dryRun: false,
						}).pipe(Effect.provide(platform)),
					);
					assert.strictEqual(error._tag, "VerifyConceptNotFoundError");
					assert.deepStrictEqual(yield* Effect.promise(() => snapshot(root)), before);
				}),
			),
	);
});
