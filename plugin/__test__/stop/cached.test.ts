import { chmodSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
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
});
