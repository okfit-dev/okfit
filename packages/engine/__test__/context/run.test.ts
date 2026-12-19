import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { SourceBoundary } from "@effected/workspaces/testing";
import { Effect, Layer } from "effect";
import { runContext } from "../../src/context/run.js";
import { recordCalls, seedPlatform } from "../utils/bundle.js";

// K-44: no CLI-owned fixture. Profiles' clean bundle is read IN PLACE, by
// absolute path; this suite only stats a file, it never writes. The "no
// index.md" case below cannot reuse a profiles fixture either -- every
// entry under packages/profiles/__test__/fixtures/bad/ ships its own
// bundle-root index.md (confirmed this session by `find`) -- so it builds
// a throwaway temp directory instead.
const PROFILES_FIXTURES = resolve(import.meta.dirname, "..", "..", "..", "profiles", "__test__", "fixtures");
const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);

describe("runContext", () => {
	it.effect("reports indexExists true against a bundle root with an index.md", () =>
		Effect.gen(function* () {
			const bundleRoot = resolve(PROFILES_FIXTURES, "software-project", "okf");
			const result = yield* runContext({ bundleRoot });
			assert.strictEqual(result.indexPath, resolve(bundleRoot, "index.md"));
			assert.isTrue(result.indexExists);
		}).pipe(Effect.provide(platform)),
	);

	it.effect("reports indexExists false against a bundle root that exists but has no index.md", () =>
		Effect.gen(function* () {
			const bundleRoot = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-cli-context-run-")));
			yield* Effect.promise(() => writeFile(join(bundleRoot, "other.md"), "not an index\n", "utf8"));
			const result = yield* runContext({ bundleRoot });
			assert.strictEqual(result.indexPath, resolve(bundleRoot, "index.md"));
			assert.isFalse(result.indexExists);
			yield* Effect.promise(() => rm(bundleRoot, { recursive: true, force: true }));
		}).pipe(Effect.provide(platform)),
	);

	it.effect("reports indexExists false against a bundle root that does not exist at all", () =>
		Effect.gen(function* () {
			const bundleRoot = resolve(PROFILES_FIXTURES, "does-not-exist-at-all");
			const result = yield* runContext({ bundleRoot });
			assert.isFalse(result.indexExists);
		}).pipe(Effect.provide(platform)),
	);

	it.effect("never references Bundle or Validate from @okfit/core (contract §9.5's structural check)", () =>
		Effect.gen(function* () {
			// `src/context/` holds only run.ts, so this root scopes the scan to it.
			const scan = yield* SourceBoundary.scan({
				root: resolve(import.meta.dirname, "..", "..", "src", "context"),
				rules: [{ forbidTokens: ["Bundle", "Validate"] }],
			});
			// Non-vacuity: a typo'd root must not report a spotless boundary.
			assert.deepStrictEqual(
				scan.files.map((file) => file.replaceAll("\\", "/").split("/").pop()),
				["run.ts"],
			);
			assert.deepStrictEqual(scan.violations, []);
		}).pipe(Effect.provide(platform)),
	);
});

describe("runContext and a symlinked index.md (OKF 0.3 section 3.2)", () => {
	const BUNDLE = "/repo/okf";
	const INDEX = `${BUNDLE}/index.md`;
	const seeds = {
		plain: { [INDEX]: "# Index\n" },
		escaping: { "/outside/index.md": "# SECRET\n", [INDEX]: MemoryFileSystem.symlink("/outside/index.md") },
		dangling: { [INDEX]: MemoryFileSystem.symlink("/outside/missing.md") },
		inside: { [`${BUNDLE}/real.md`]: "# Index\n", [INDEX]: MemoryFileSystem.symlink(`${BUNDLE}/real.md`) },
	} as const;
	const run = (kind: keyof typeof seeds) => {
		const calls: Array<string> = [];
		return runContext({ bundleRoot: BUNDLE }).pipe(
			Effect.map((result) => ({ result, calls })),
			Effect.provide(seedPlatform(seeds[kind], recordCalls(calls))),
		);
	};

	it.effect("reports a plain index.md and an in-bundle symlinked index.md present (controls)", () =>
		Effect.gen(function* () {
			for (const kind of ["plain", "inside"] as const) {
				const { result, calls } = yield* run(kind);
				assert.isTrue(result.indexExists, kind);
				// The recorder is armed: the existence check on the index is observed.
				assert.isTrue(
					calls.some((call) => call.startsWith(`exists ${INDEX}`)),
					kind,
				);
			}
		}),
	);

	it.effect("reports an index.md linked outside the bundle, or dangling, absent and never reads the link", () =>
		Effect.gen(function* () {
			for (const kind of ["escaping", "dangling"] as const) {
				const { result, calls } = yield* run(kind);
				assert.strictEqual(result.indexPath, INDEX, kind);
				assert.isFalse(result.indexExists, kind);
				assert.deepStrictEqual(
					calls.filter((call) => /^(exists|stat|readFile|readFileString|open) /.test(call)),
					[],
					kind,
				);
			}
		}),
	);
});

describe("runContext --index-text: the index the hook prints is read confined (#524)", () => {
	const BUNDLE = "/repo/okf";
	const INDEX = `${BUNDLE}/index.md`;
	const text = "---\ntitle: T\n---\n# Index\n\nbody é\n";
	const run = (seed: Parameters<typeof seedPlatform>[0], withIndexText = true) =>
		runContext({ bundleRoot: BUNDLE, withIndexText }).pipe(Effect.provide(seedPlatform(seed)));

	it.effect("returns the text and the byte size of a plain index.md, and nothing unless it is asked for", () =>
		Effect.gen(function* () {
			const asked = yield* run({ [INDEX]: text });
			assert.strictEqual(asked.indexText, text);
			assert.strictEqual(asked.indexBytes, new TextEncoder().encode(text).length);
			const notAsked = yield* run({ [INDEX]: text }, false);
			assert.isUndefined(notAsked.indexText);
			assert.isUndefined(notAsked.indexBytes);
		}),
	);

	it.effect("cuts the text at 2,000,000 bytes and reports the whole size", () =>
		Effect.gen(function* () {
			const big = `# Index\n${"x".repeat(2_100_000)}\n`;
			const result = yield* run({ [INDEX]: big });
			assert.strictEqual(new TextEncoder().encode(result.indexText ?? "").length, 2_000_000);
			assert.strictEqual(result.indexBytes, new TextEncoder().encode(big).length);
		}),
	);

	it.effect("an index.md linked out of the bundle is absent and carries no text", () =>
		Effect.gen(function* () {
			const result = yield* run({
				"/outside/index.md": "# SECRET\n",
				[INDEX]: MemoryFileSystem.symlink("/outside/index.md"),
			});
			assert.isFalse(result.indexExists);
			assert.isUndefined(result.indexText);
			assert.isUndefined(result.indexUnreadable);
		}),
	);

	it.effect("a link swapped in after the existence check is refused by the read: absent, never read", () => {
		const swap = MemoryFileSystem.interleave(
			(fs) =>
				Effect.gen(function* () {
					yield* fs.remove(INDEX);
					yield* fs.symlink("/outside/index.md", INDEX);
				}),
			{ path: INDEX },
		);
		const layer = seedPlatform({ [INDEX]: text, "/outside/index.md": "# SECRET\n" }, { open: swap });
		return Effect.gen(function* () {
			const result = yield* runContext({ bundleRoot: BUNDLE, withIndexText: true });
			assert.strictEqual(swap.ran, 1, "the swap must have run");
			assert.isFalse(result.indexExists);
			assert.isUndefined(result.indexText);
			assert.isUndefined(result.indexUnreadable);
		}).pipe(Effect.provide(layer));
	});

	// A failed read of an index that exists is not "no index": the hook says "could not be read", not "No index.md yet".
	it.effect("an index.md that is a directory exists but has no text", () =>
		Effect.gen(function* () {
			const control = yield* run({ [INDEX]: text });
			assert.isTrue(control.indexExists);
			assert.isDefined(control.indexText);
			const result = yield* run({ [`${INDEX}/child.md`]: "x\n" });
			assert.isTrue(result.indexExists);
			assert.isTrue(result.indexUnreadable);
			assert.isUndefined(result.indexText);
			assert.isUndefined(result.indexBytes);
			assert.isUndefined(control.indexUnreadable);
		}),
	);

	it.effect("an index.md replaced by another file during the read exists but has no text", () => {
		const swap = MemoryFileSystem.interleave(
			(fs) =>
				Effect.gen(function* () {
					yield* fs.remove(INDEX);
					yield* fs.writeFileString(INDEX, "# Another\n");
				}),
			{ path: INDEX, at: "after" },
		);
		const layer = seedPlatform({ [INDEX]: text }, { open: swap });
		return Effect.gen(function* () {
			const result = yield* runContext({ bundleRoot: BUNDLE, withIndexText: true });
			assert.strictEqual(swap.ran, 1, "the swap must have run");
			assert.isTrue(result.indexExists);
			assert.isTrue(result.indexUnreadable);
			assert.isUndefined(result.indexText);
		}).pipe(Effect.provide(layer));
	});

	it.effect("an index.md the process may not read exists but has no text (a real file, mode 000)", () =>
		Effect.gen(function* () {
			if (process.platform === "win32" || process.getuid?.() === 0) return;
			const bundleRoot = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-context-denied-")));
			const index = join(bundleRoot, "index.md");
			yield* Effect.promise(() => writeFile(index, text, "utf8"));
			const control = yield* runContext({ bundleRoot, withIndexText: true });
			assert.strictEqual(control.indexText, text);
			yield* Effect.promise(() => chmod(index, 0o000));
			const result = yield* runContext({ bundleRoot, withIndexText: true });
			yield* Effect.promise(() => rm(bundleRoot, { recursive: true, force: true }));
			assert.isTrue(result.indexExists);
			assert.isTrue(result.indexUnreadable);
			assert.isUndefined(result.indexText);
		}).pipe(Effect.provide(platform)),
	);
});
