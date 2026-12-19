import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cachedSnapshot, loadSnapshot } from "../../src/guard/cache.js";

const sandbox = () => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "okfit-cached-")));
	const project = join(base, "project");
	const cacheDir = join(base, "cache");
	mkdirSync(project);
	return { project, cacheDir };
};

const context = (project: string, checkouts: ReadonlyArray<Record<string, unknown>>) => ({
	project_root: project,
	cli_version: "1.0.0",
	config_sources: [],
	checkouts,
	bundles: [],
});

const checkout = (over: Record<string, unknown>) => ({
	name: "kb",
	path: "kb",
	access: "read-write",
	managed: true,
	state: "present",
	declared_in: "project",
	...over,
});

describe("cachedSnapshot", () => {
	it("is undefined with no cache, and never runs or writes anything", () => {
		const { project, cacheDir } = sandbox();
		expect(cachedSnapshot(project, cacheDir)).toBeUndefined();
	});
	it("counts the managed, present, read-write checkouts the guard cached", () => {
		const { project, cacheDir } = sandbox();
		loadSnapshot(project, { cacheDir, context: () => context(project, [checkout({})]) });
		expect(cachedSnapshot(project, cacheDir)?.envelope.writableCheckouts).toBe(1);
	});
	it.each([
		["read-only", { access: "read" }],
		["unmanaged", { managed: false }],
		["not present", { state: "missing" }],
	])("does not count a %s checkout", (_name, over) => {
		const { project, cacheDir } = sandbox();
		loadSnapshot(project, { cacheDir, context: () => context(project, [checkout(over)]) });
		expect(cachedSnapshot(project, cacheDir)?.envelope.writableCheckouts).toBe(0);
	});
	it("is undefined once the snapshot has expired (a project with no config files lives 60 s)", () => {
		const { project, cacheDir } = sandbox();
		loadSnapshot(project, { cacheDir, context: () => context(project, []), now: () => 1_000_000 });
		expect(cachedSnapshot(project, cacheDir, 1_000_000 + 30_000)).toBeDefined();
		expect(cachedSnapshot(project, cacheDir, 1_000_000 + 61_000)).toBeUndefined();
	});
	it("ignores a cache directory others can read", () => {
		const { project, cacheDir } = sandbox();
		loadSnapshot(project, { cacheDir, context: () => context(project, [checkout({})]) });
		chmodSync(cacheDir, 0o755);
		expect(cachedSnapshot(project, cacheDir)).toBeUndefined();
	});
	it("names the writable checkouts by name and absolute directory, the others not at all", () => {
		const { project, cacheDir } = sandbox();
		loadSnapshot(project, {
			cacheDir,
			context: () =>
				context(project, [
					checkout({}),
					checkout({ name: "docs", path: "sub/docs" }),
					checkout({ name: "ro", access: "read" }),
					checkout({ name: "gone", state: "missing" }),
					checkout({ name: "loose", managed: false }),
				]),
		});
		expect(cachedSnapshot(project, cacheDir)?.envelope.writableCheckoutRefs).toEqual([
			{ name: "kb", path: join(project, "kb") },
			{ name: "docs", path: join(project, "sub", "docs") },
		]);
	});
	it("names no checkout for a project with none", () => {
		const { project, cacheDir } = sandbox();
		loadSnapshot(project, { cacheDir, context: () => context(project, []) });
		expect(cachedSnapshot(project, cacheDir)?.envelope.writableCheckoutRefs).toEqual([]);
	});

	describe("a snapshot written by hand", () => {
		const rewrite = (cacheDir: string, edit: (envelope: Record<string, unknown>) => void) => {
			const file = join(cacheDir, readdirSync(cacheDir)[0] ?? "");
			const stored = JSON.parse(readFileSync(file, "utf8")) as { envelope: Record<string, unknown> };
			edit(stored.envelope);
			writeFileSync(file, JSON.stringify(stored));
		};
		const seeded = () => {
			const { project, cacheDir } = sandbox();
			loadSnapshot(project, { cacheDir, context: () => context(project, [checkout({})]) });
			return { project, cacheDir };
		};
		it("without the refs (an older snapshot) is read, with no refs known", () => {
			const { project, cacheDir } = seeded();
			rewrite(cacheDir, (envelope) => {
				delete envelope.writableCheckoutRefs;
			});
			const snapshot = cachedSnapshot(project, cacheDir);
			expect(snapshot?.envelope.writableCheckouts).toBe(1);
			expect(snapshot?.envelope.writableCheckoutRefs).toBeUndefined();
		});
		it.each([
			["a ref that is not an object", ["kb"]],
			["a ref with no name", [{ path: "/p/kb" }]],
			["a ref with a name that is not a string", [{ name: 5, path: "/p/kb" }]],
			["a ref with no path", [{ name: "kb" }]],
			["a ref with a path that is not a string", [{ name: "kb", path: ["/p/kb"] }]],
			["a ref with an empty path", [{ name: "kb", path: "" }]],
			["a ref with a NUL in its path", [{ name: "kb", path: "/p/kb\u0000x" }]],
			["refs that are not a list", { name: "kb", path: "/p/kb" }],
			["more refs than a project mounts", Array.from({ length: 201 }, () => ({ name: "kb", path: "/p/kb" }))],
		])("with %s is not a snapshot at all", (_name, refs) => {
			const { project, cacheDir } = seeded();
			rewrite(cacheDir, (envelope) => {
				envelope.writableCheckoutRefs = refs;
			});
			expect(cachedSnapshot(project, cacheDir)).toBeUndefined();
		});
	});
});
